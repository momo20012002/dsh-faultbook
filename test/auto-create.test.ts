import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  bookStatus,
  closeStores,
  createBook,
  databaseFile,
  setAutoCreateForTests,
  storeFor,
} from '../src/book/store.ts'
import { createApi } from '../src/api.ts'

// The other suites hand a session a workspace and expect a book there, so they flip the switch in
// `test/support/auto-create.ts`. This one is about the plugin as it really runs: the switch off, which is also
// the default, set here explicitly because the bootstrap ran before this file did.
const home = mkdtempSync(join(tmpdir(), 'faultbook-nocreate-home-'))
process.env.DSH_HOME = home
setAutoCreateForTests(false)
const dirs: string[] = []
after(() => {
  closeStores()
  for (const dir of [home, ...dirs]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may hold it */
    }
  }
})

function workspace(): { dir: string; exec: () => unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'faultbook-nocreate-'))
  dirs.push(dir)
  closeStores()
  return { dir, exec: () => ({ agent: { session: { header: { cwd: dir } } } }) }
}

test('a workspace does not grow a book by being opened', () => {
  const mine = workspace()
  const file = databaseFile(mine.exec())
  assert.equal(file, join(mine.dir, '.dsh-faultbook', 'faultbook.db'))
  assert.throws(() => storeFor(mine.exec()), /这本故障手册还不存在/, '打开一个空工作区不建库')
  assert.ok(!existsSync(file), '盘上什么都没多出来')
  assert.equal(bookStatus(mine.exec()).exists, false, '面板据此画 未创建')
})

test('only 新建 makes the book, and it starts empty', () => {
  const mine = workspace()
  const made = createBook(mine.exec())
  assert.ok(existsSync(made), '新建之后文件在盘上')
  assert.equal(bookStatus(mine.exec()).exists, true)
  const db = storeFor(mine.exec())
  const rows = db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }
  assert.equal(Number(rows.n), 0, '新库从空开始，不塞示例条目')
  const revision = db.prepare("SELECT value FROM config WHERE name = 'revision'").get()
  assert.equal(revision, undefined, '新库不再放 revision 计数行')
})

test('a query in a workspace with no book answers empty and leaves nothing behind', async () => {
  const mine = workspace()
  const api = createApi()
  const answer = (await api['entries.workspace']({ workspace: mine.dir }, undefined)) as any
  assert.equal(answer.exists, false)
  assert.ok(!existsSync(join(mine.dir, '.dsh-faultbook', 'faultbook.db')), '问一句不建库')
})

test('the panel lists an empty page instead of an error banner when there is no book yet', async () => {
  const mine = workspace()
  const api = createApi()
  const page = (await api['entries.list']({ workspace: mine.dir, pageSize: 10 }, undefined)) as any
  assert.deepEqual(page.entries, [], '没有库就是空列表，不是报错')
  assert.equal(Number(page.total), 0)
  assert.equal(Number(page.pageSize), 10, '分页形状照常，面板不必走第二条路径')
  assert.ok(!existsSync(join(mine.dir, '.dsh-faultbook', 'faultbook.db')), '翻个列表也不建库')
})

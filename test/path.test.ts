import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { closeStores, createBook, databaseFile, readConfig, setDatabasePath, storeFor } from '../src/book/store.ts'
import { createApi } from '../src/api.ts'
import { saveAttribution } from '../src/db/save.ts'
import { listAttributions } from '../src/db/entries.ts'

// The setting file is one per machine, under $DSH_HOME — not inside the workspace. Without its own home the
// suite wrote a `C:\Users\…\AppData\Local\Temp\faultbook-path-*` entry into the real one on every run.
const home = mkdtempSync(join(tmpdir(), 'faultbook-path-home-'))
process.env.DSH_HOME = home
const extra: string[] = []
after(() => {
  closeStores()
  for (const dir of [home, ...extra]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may hold it */
    }
  }
})

/**
 * A workspace of its own for one case.
 *
 * The setting file keeps one record per workspace, and a case that points a workspace at another book leaves
 * that record behind. Sharing one directory made each case start on the previous case's book, so each gets its
 * own; the record is keyed by the workspace's own book, which is what keeps them apart.
 */
function own(): { dir: string; exec: () => unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'faultbook-path-ws-'))
  extra.push(dir)
  closeStores()
  return { dir, exec: () => ({ agent: { session: { header: { cwd: dir } } } }) }
}

/** Point a workspace at a path before that book exists — what 应用 does, minus the refusal it gets. */
function pointAt(session: () => unknown, target: string): void {
  const caller = session() as { agent: { session: { header: { cwd: string } } } }
  const dir = caller.agent.session.header.cwd
  // A folder means the book inside it, exactly as `bookPathOf` reads it; the setting stores a file path.
  const file = existsSync(target) && statSync(target).isDirectory() ? join(target, 'faultbook.db') : target
  mkdirSync(join(home, 'dsh-faultbook'), { recursive: true })
  const path = join(home, 'dsh-faultbook', 'config.json')
  const all = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  all[join(dir, '.dsh-faultbook', 'faultbook.db')] = { dbPath: file }
  writeFileSync(path, JSON.stringify(all, null, 2) + '\n')
  closeStores()
}

test('a workspace starts on the file inside it, and the setting says so', () => {
  const mine = own()
  const file = databaseFile(mine.exec())
  assert.equal(file, join(mine.dir, '.dsh-faultbook', 'faultbook.db'))
  // The setting file is one per machine, so this workspace's record is "nothing there": either the file has
  // no record for it yet, or it holds no path.
  assert.equal(readConfig(mine.exec()).dbPath, undefined, '没有记录时走默认值')
})

test('choosing another file switches the table, and the setting is written beside it', () => {
  const mine = own()
  const db = storeFor(mine.exec())
  saveAttribution(db, { error: 'KEEP-ME', cause: '默认库里的', solution: ['一步'], tags: 'app', state: 1 })

  const other = join(mine.dir, 'shared', 'team.db')
  // Switching to a book that is not there is a question: it is made by 新建, not by being named. The answer
  // comes before the setting is written, so the workspace still reads its own book and the file is not made.
  const asking = setDatabasePath(mine.exec(), other)
  assert.ok('missing' in asking && asking.missing === other, '答的是这份不存在，并给回要建的路径')
  closeStores()
  assert.ok(!existsSync(other), '没有真的建出文件')
  assert.equal(readConfig(mine.exec()).dbPath, undefined, '拒绝时不留记录')

  // Made the way the panel makes it: 应用 answers that the file is not there, 新建 makes that file, 应用 again.
  const asked = setDatabasePath(mine.exec(), other)
  assert.ok('missing' in asked && asked.missing === other, '应用只说这份不存在，并把要建的路径给回来')
  assert.ok(!existsSync(other), '说了不存在并不建库')
  createBook(mine.exec(), other)
  assert.ok(existsSync(other), '新建之后有了这本书')
  const made = setDatabasePath(mine.exec(), other)
  assert.ok('dbPath' in made && made.dbPath === other, '建好之后再应用就切过去了')
  const moved = storeFor(mine.exec())
  assert.equal(
    Number((moved.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n),
    0,
    '新库里还没有条目',
  )

  const config = readConfig(mine.exec())
  assert.equal(config.dbPath, other, '选择写进了设置文件')

  saveAttribution(moved, {
    error: 'IN-SHARED',
    cause: '共享库里的',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  })
  assert.ok(listAttributions(moved, 1).some((row) => row.error === 'IN-SHARED'))
})

test('新建 makes the file the reader was told was missing, not the default one', async () => {
  // 应用 answers "this one is not there" with the exact file it means. 新建 then has to make *that* file: it used
  // to call book.create with no path, so the host fell back on the book the workspace already pointed at and a
  // typed path got a default book built beside it instead.
  const mine = own()
  const api = createApi()
  const wanted = join(mine.dir, 'typed', 'mine.db')

  const asked = (await api['db.path']({ workspace: mine.dir, path: wanted }, undefined)) as any
  assert.equal(asked.exists, false, '说这份不存在')
  assert.equal(asked.dbPath, wanted, '并说清是哪一份')
  assert.ok(!existsSync(wanted), '只问不建')

  const made = (await api['book.create']({ workspace: mine.dir, path: wanted }, undefined)) as any
  assert.equal(made.created, true)
  assert.equal(made.dbPath, wanted, '建的就是那份')
  assert.ok(existsSync(wanted), '文件在读者填的那个路径上')

  // And the workspace now points at it, so the next read answers about the same book.
  const after = (await api['db.path']({ workspace: mine.dir }, undefined)) as any
  assert.equal(after.dbPath, wanted)
  assert.equal(after.exists, true)
})

test('an empty path restores the default without touching either file', () => {
  const mine = own()
  const db = storeFor(mine.exec())
  saveAttribution(db, { error: 'KEEP-ME', cause: '默认库里的', solution: ['一步'], tags: 'app', state: 1 })
  // Switch away and back: the default book was never written to, and its row is still there.
  const other = join(mine.dir, 'elsewhere.db')
  pointAt(mine.exec, other)
  createBook(mine.exec())
  setDatabasePath(mine.exec(), other)

  const restored = setDatabasePath(mine.exec(), '')
  assert.ok('dbPath' in restored)
  assert.equal(restored.dbPath, join(mine.dir, '.dsh-faultbook', 'faultbook.db'))
  const back = storeFor(mine.exec())
  assert.ok(
    listAttributions(back, 1).some((row) => row.error === 'KEEP-ME'),
    '切回后原来那条还在',
  )
  const config = readConfig(mine.exec())
  assert.equal(config.dbPath, undefined, '设置文件里不再有路径')
})

test('the panel is handed the real path, and the relative form stays available for anything that wants it', async () => {
  const mine = own()
  const api = createApi()
  createBook(mine.exec())
  const first = (await api['entries.workspace']({ workspace: mine.dir }, undefined)) as any
  assert.equal(first.dbPath, join(mine.dir, '.dsh-faultbook', 'faultbook.db'), '面板里填绝对路径')
  assert.equal(first.dbPathInWorkspace, '.dsh-faultbook/faultbook.db', '相对形式照旧给出')
  assert.equal(first.exists, true, '这本书在盘上')
  // A path nothing lives at is answered the same way, inside the workspace or outside it: naming is not making.
  const outside = join(mine.dir, '..', `absent-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  const asks = setDatabasePath(mine.exec(), outside)
  assert.ok('missing' in asks, '工作区外不存在的文件也不建，只问')
  assert.ok(!existsSync(outside), '没有真的建出文件')
  assert.ok('missing' in setDatabasePath(mine.exec(), join(mine.dir, 'inside.db')), '工作区内不存在的文件也不建')
  const back = (await api['db.path']({ workspace: mine.dir, path: '.dsh-faultbook/faultbook.db' }, undefined)) as any
  assert.equal(back.dbPath, join(mine.dir, '.dsh-faultbook', 'faultbook.db'), '相对路径填进去，回的是绝对路径')
})

test('the panel is answered from the workspace alone, with no session to look the book up through', async () => {
  const mine = own()
  const api = createApi()
  const other = join(mine.dir, 'other-book.db')
  // A book that is not there yet: the workspace is pointed at it, then made, then answered.
  pointAt(mine.exec, other)
  // Before anyone agrees to make it, the answer says so rather than reading an empty table as lost data.
  const before = (await api['entries.workspace']({ workspace: mine.dir }, undefined)) as any
  assert.equal(before.dbPath, other, '只给工作区也要答出这个工作区选的那本书')
  assert.equal(before.dbPathInWorkspace, 'other-book.db')
  assert.equal(before.exists, false, '还没建，面板据此画 未创建')
  createBook(mine.exec())
  const only = (await api['entries.workspace']({ workspace: mine.dir }, undefined)) as any
  assert.equal(only.exists, true, '新建之后才算在盘上')
})

test('reading the path back says whether the book is there, however the field is shaped', async () => {
  // The panel asks this on every mount and on 刷新. The ask used to carry `{path: ''}` -- present, blank -- which
  // the host read as a switch back to the default and answered `exists: true` for. The panel then drew a path
  // with no file behind it and never offered 新建, which is the state a reader sees as "my book is there but
  // everything is empty".
  const mine = own()
  const api = createApi()
  const other = join(mine.dir, 'not-there.db')
  pointAt(mine.exec, other)

  // No path at all: the workspace's own book, and the truth about whether it is on disk.
  const read = (await api['db.path']({ workspace: mine.dir }, undefined)) as any
  assert.equal(read.dbPath, other)
  assert.equal(read.exists, false, '不在盘上就说不在，面板据此画红字和新建')

  // A blank path means the same thing. It is a caller asking, not a caller switching: an empty field is not a
  // request to go back to the default, and answering it as a write made exists always true.
  const blank = (await api['db.path']({ workspace: mine.dir, path: '   ' }, undefined)) as any
  assert.equal(blank.exists, false, '空路径不是切换，读回照样如实回答')

  // A real path is answered too: it says the file is not there, names it, and writes nothing. That answer is the
  // question the panel asks before 新建, so it comes back as a result rather than as a thrown error.
  const absent = (await api['db.path']({ workspace: mine.dir, path: join(mine.dir, 'missing.db') }, undefined)) as any
  assert.equal(absent.exists, false, '不存在就说不存在')
  assert.equal(absent.dbPath, join(mine.dir, 'missing.db'), '并说清是哪份不存在')
  assert.equal(readConfig(mine.exec()).dbPath, other, '只问不答时设置文件一个字不动')

  // After 新建, the same read says the book is there.
  createBook(mine.exec())
  const made = (await api['db.path']({ workspace: mine.dir }, undefined)) as any
  assert.equal(made.exists, true)
})

test('a folder fills in the default file name on 应用, and the book is made only by 新建', () => {
  const mine = own()
  const dir = join(mine.dir, 'books')
  mkdirSync(dir, { recursive: true })
  const book = join(dir, 'faultbook.db')

  // 应用 on a folder names the book inside it, and nothing more: the file is not there, so it is a question.
  const asks = setDatabasePath(mine.exec(), dir)
  assert.ok('missing' in asks && asks.missing === book, '答的是目录下这份不存在')
  assert.ok(!existsSync(book), '应用不建库')
  assert.equal(readConfig(mine.exec()).dbPath, undefined, '只问不答时不写记录')

  // 新建 makes the book the workspace points at; then the folder is accepted and recorded by name.
  pointAt(mine.exec, dir)
  createBook(mine.exec())
  assert.ok(existsSync(book), '新建之后有了这本书')

  const chosen = setDatabasePath(mine.exec(), dir)
  assert.ok('dbPath' in chosen, '目录里那本书已经在了，直接切')
  assert.equal(chosen.dbPath, book, '目录表示它下面的 faultbook.db')
  assert.equal(chosen.namedFolder, true, '告诉调用方名字是补上的')
  const config = readConfig(mine.exec())
  assert.equal(config.dbPath, book, '设置文件里存的是文件路径')

  // Picking the same folder again is the same book.
  const again = setDatabasePath(mine.exec(), dir)
  assert.ok('dbPath' in again)
  assert.equal(again.dbPath, book, '再选同一个目录还是那本书')
  assert.equal(again.namedFolder, true)

  // A file the reader named comes back as the file that would be made, exactly as typed.
  const named = setDatabasePath(mine.exec(), join(dir, 'mine.db'))
  assert.ok('missing' in named, '这份不存在，不是一个要建就建的命令')
  assert.equal(named.missing, join(dir, 'mine.db'), '给回来的是那条要建的路径')
})

test('the panel is told when its own 应用 filled the name in', async () => {
  const mine = own()
  const api = createApi()
  const dir = join(mine.dir, 'picked')
  mkdirSync(dir, { recursive: true })
  // The folder is answered first — no book inside it — so the panel learns the path and offers 新建.
  const asks = setDatabasePath(mine.exec(), dir)
  assert.ok('missing' in asks, '只问，不建')
  pointAt(mine.exec, dir)
  createBook(mine.exec())
  const folder = (await api['db.path']({ workspace: mine.dir, path: dir }, undefined)) as any
  assert.equal(folder.namedFolder, true, '面板据此说清补成了哪个文件')
  assert.equal(folder.dbPath, join(dir, 'faultbook.db'), '框里填的是补好名字的绝对路径')
  assert.equal(folder.dbPathInWorkspace, 'picked/faultbook.db', '相对形式只留给重新打开面板时的默认值')
  assert.equal(folder.exists, true)
})

test('naming a file that is not there asks first, and 新建 is what makes it', () => {
  const mine = own()
  const fresh = join(mine.dir, 'new', 'book.db')
  // Naming a path never makes a book: 应用 answers that it is not there, and the row asks 新建.
  const asked = setDatabasePath(mine.exec(), fresh)
  assert.ok('missing' in asked && asked.missing === fresh, '答的是这份不存在')
  assert.ok(!existsSync(fresh), '应用不建库')
  assert.equal(readConfig(mine.exec()).dbPath, undefined, '只问不答时不留记录')

  // 新建 makes the book at the path the workspace points at, and it starts empty — no sample entries.
  pointAt(mine.exec, fresh)
  const made = createBook(mine.exec())
  assert.equal(made, fresh)
  const db = storeFor(mine.exec())
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n), 0, '新库从空开始')
})

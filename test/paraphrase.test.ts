import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { queryAttribution } from '../src/db/query.ts'
import { answerLookup } from '../src/app/lookup.ts'
import { createToolDefs } from '../src/tools/index.ts'
import { storeFor, closeStores, setWarmupMinEntries } from '../src/book/store.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// These fixtures are smaller than the cold-start threshold; test the suggestion contract, not warming.

function answerAt(result: any): any {
  return result
}

/**
 * The same fault said in other words.
 *
 * The seed corpus scores the wording as it is stored. What a person actually types is a paraphrase, and that
 * is the case the bigram pass and the synonym list exist for. A paraphrase is a **guess**, not an answer:
 * the query returns it as `fuzzy`, and the tool hands it back as `suggested`, never as `hit`.
 */
const seeded = [
  { error: '键盘弹出来把输入框挡住了', id: 0 },
  { error: '折叠屏展开后布局错乱', id: 0 },
  { error: '应用启动后闪退', id: 0 },
  { error: '安装时签名不一致', id: 0 },
  { error: '清理缓存后页面仍然空白', id: 0 },
]

function load(): { db: ReturnType<typeof openDatabase>; rows: typeof seeded } {
  const db = openDatabase(':memory:')
  const rows = seeded.map((row) => {
    const saved = saveAttribution(db, {
      error: row.error,
      cause: '原因 ' + row.id,
      solution: ['一步'],
      state: 1,
    })
    return { ...row, id: saved.id }
  })
  return { db, rows }
}

const paraphrases: [string, number][] = [
  ['键盘遮挡输入框', 0],
  ['折叠屏展开排版乱了', 1],
  ['应用打开就崩溃', 2],
  ['装的时候签名不对', 3],
  ['清缓存界面还是白屏', 4],
]

test('a paraphrase reaches its row as a guess, not as an answer', () => {
  const { db, rows } = load()
  for (const [asked, index] of paraphrases) {
    const found = queryAttribution(db, { error: asked, countHits: false })
    assert.equal(found.hit, true, asked + ' 没有落到任何一行')
    assert.equal(found.match, 'fuzzy', asked + ' 应当只是接近，不是原文命中')
    assert.equal(found.entries[0].id, rows[index].id, asked + ' 落到了别的行')
  }
})

test('the tool offers a paraphrase as suggested, never as a hit', async () => {
  closeStores()
  const workspace = mkdtempSync(join(tmpdir(), 'fb-para-'))
  const exec = { agent: { session: { header: { cwd: workspace } } } }
  const db = storeFor(exec)
  // Below the cold-start threshold the answer is the warming note, not a suggestion: this case is the suggestion.
  setWarmupMinEntries(db, 0)
  saveAttribution(db, {
    error: '键盘弹出来把输入框挡住了',
    cause: '没有避让',
    solution: ['加 scroll'],
    state: 1,
  })
  const [lookup] = createToolDefs()
  const answer = answerAt(await lookup.execute({ query: '键盘遮挡输入框' }, exec)) as {
    hit: boolean
    suggested?: Array<{ code: string | null; cause: string }>
  }
  assert.equal(answer.hit, false, '接近的行只能建议，不能算答案')
  assert.equal(answer.suggested?.[0]?.cause, '没有避让')

  const byText = answerAt(await lookup.execute({ query: '键盘弹出来把输入框挡住了' }, exec))
  assert.equal(byText.hit, true, '用原文问就是答案')
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
})

test('a question about something else is not answered by the nearest row', () => {
  const { db } = load()
  const unrelated = [
    '网络请求超时',
    '权限被拒绝',
    '真机连不上',
    '构建产物太大',
    '下载很慢',
    '内存占用高',
    '页面滚动卡顿',
    '证书过期了怎么办',
  ]
  for (const asked of unrelated) {
    // The tool contract, not the query layer: a suggestion is allowed, an answer is not (B3).
    const reply = answerLookup(db, asked, { record: false, count: false }) as { hit?: boolean }
    assert.equal(reply.hit, false, asked + ' 不应该被当成答案（可以给 suggested/near）')
  }
})

/**
 * A two- or three-character question is too short to match by bigrams.
 *
 * Every short phrase shares a bigram with something, so letting it into the guess pass answers "网络" with
 * whichever row happens to contain 网络. The LIKE pass still answers it when a row really carries the phrase.
 */
test('a short phrase answers only when a row carries it', () => {
  const { db, rows } = load()
  const exact = queryAttribution(db, { error: '闪退' })
  assert.equal(exact.hit, true, '库里就有「闪退」这两个字')
  assert.equal(exact.entries[0].id, rows[2].id)

  for (const asked of ['网络', '权限']) {
    assert.equal(queryAttribution(db, { error: asked }).hit, false, asked + ' 太短，不该靠字词重叠命中')
  }
})

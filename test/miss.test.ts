import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openDatabase } from '../src/db/schema.ts'
import { clearMisses, listMisses, MISS_LIMIT, recordMiss } from '../src/db/miss.ts'
import { createToolDefs } from '../src/tools/index.ts'
import { answerLookup } from '../src/tools/lookup.ts'
import { createApi } from '../src/api.ts'
import { closeStores, setMissLogEnabled, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { saveAttribution } from '../src/db/save.ts'
import { confirmAttribution, updateAttribution } from '../src/db/approve.ts'

// These fixtures are smaller than the cold-start threshold; test miss bookkeeping, not warming.

function answerAt(result: any): any {
  return result
}

/**
 * The miss list is a shopping list, not a log: one row per wording, counted, capped, and clearable.
 *
 * It is the one place that records what a reader already asked and did not get, which is what tells them
 * what the book is missing.
 */

test('a miss keeps the failure line, and dedupes the same fault at different paths', () => {
  const db = openDatabase(':memory:')
  const info = Array.from({ length: 19 }, (_, i) => `INFO line ${i}`).join('\n')
  answerLookup(db, info + '\nWIDGET_BOOM_XYZ failed to mount', { record: true })
  let rows = listMisses(db)
  assert.ok(rows[0].asked.includes('WIDGET_BOOM_XYZ'), '存的是出错那行，不是日志开头')
  assert.ok(!rows[0].asked.startsWith('INFO line'), '不存前 300 字的日志头')

  answerLookup(db, 'ERROR WIDGET_BOOM at /tmp/a/file.ts', { record: true })
  answerLookup(db, 'ERROR WIDGET_BOOM at /tmp/b/file.ts', { record: true })
  rows = listMisses(db)
  const boom = rows.filter((row) => row.asked.startsWith('ERROR WIDGET_BOOM at'))
  assert.equal(boom.length, 1, '同一故障换路径只留一行')
  assert.equal(boom[0].count, 2)
})

test('a test-summary line does not win over the assertion below it', () => {
  const db = openDatabase(':memory:')
  answerLookup(db, 'Tests: 3 failed, 20 passed\nAssertionError: expected 1 to equal 2', { record: true })
  let rows = listMisses(db)
  assert.ok(rows[0].asked.includes('AssertionError'), '存真正的断言行')
  assert.ok(!rows[0].asked.startsWith('Tests:'), '不存统计行')

  const real = openDatabase(':memory:')
  answerLookup(real, 'error: 2 failed to mount', { record: true })
  rows = listMisses(real)
  assert.ok(rows[0].asked.includes('2 failed to mount'), '只有一个计数的真错误不算统计行')
})

test('confirming an entry retires the miss that asked for it', () => {
  const db = openDatabase(':memory:')
  answerLookup(db, 'MISS-CLEAR-1', { record: true })
  assert.equal(listMisses(db).length, 1)
  // A label comes with it: confirmation now refuses a row that has none.
  const saved = saveAttribution(db, {
    error: 'MISS-CLEAR-1',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 0,
  })
  assert.equal(confirmAttribution(db, saved.id), true)
  assert.equal(listMisses(db).length, 0)
})

test('a draft without a label cannot be confirmed either', () => {
  const db = openDatabase(':memory:')
  // 先收录后补: this draft arrives with solution but no label, and it stays in the waiting list until a person
  // names the most important label -- an unlabeled row would be invisible in every label count and filter.
  const saved = saveAttribution(db, { error: 'DRAFT-NOLABEL', cause: '待补标签', solution: ['一步'], state: 0 })
  assert.equal(confirmAttribution(db, saved.id), false)
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(saved.id) as { state: number }
  assert.equal(Number(row.state), 0, '缺标签的草稿仍是待确认')
  updateAttribution(db, saved.id, { tags: '工具链' })
  assert.equal(confirmAttribution(db, saved.id), true, '补上标签就能确认')
})

test('a draft without solution cannot be confirmed', () => {
  const db = openDatabase(':memory:')
  const saved = saveAttribution(db, { error: 'DRAFT-EMPTY', cause: '待补充', solution: [], state: 0 })
  assert.equal(confirmAttribution(db, saved.id), false)
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(saved.id) as { state: number }
  assert.equal(Number(row.state), 0, '缺步骤的草稿仍是待确认')
})

test('renaming a error retires the miss under the old wording too', () => {
  const db = openDatabase(':memory:')
  recordMiss(db, 'OLD-TRIGGER')
  // This row carries solution, so it answers the question: the miss is gone as soon as the save lands, not only
  // when the wording is renamed later. What this test still pins is the other half -- a rename also clears the
  // miss filed under the wording the row used to have.
  const saved = saveAttribution(db, { error: 'OLD-TRIGGER', cause: '原因', solution: ['一步'], state: 0 })
  assert.equal(listMisses(db).length, 0, '有步骤的提案已经能回答这条问法')
  recordMiss(db, 'OLD-TRIGGER')
  updateAttribution(db, saved.id, { error: 'NEW-TRIGGER' })
  assert.equal(listMisses(db).length, 0, '改名同样清掉旧措辞下的那条问法')
})

test('one wording is one row, with a count and a last-seen instant', () => {
  const db = openDatabase(':memory:')
  recordMiss(db, 'PKG-9001', 1_792_300_000_000)
  recordMiss(db, 'PKG-9001', 1_792_300_060_000)
  recordMiss(db, 'PKG-9002', 1_792_300_120_000)

  const rows = listMisses(db)
  assert.equal(rows.length, 2)
  // The shopping list is ordered by how often a wording failed, not by when it was last seen.
  assert.equal(rows[0].asked, 'PKG-9001', '问得最多的排在前面')
  assert.equal(rows[0].count, 2)
  assert.equal(rows[1].asked, 'PKG-9002')
  const repeated = rows.find((row) => row.asked === 'PKG-9001')
  assert.equal(repeated?.count, 2)
  assert.equal(repeated?.lastAt, 1_792_300_060)
})

test('equal counts fall back to the most recent wording', () => {
  const db = openDatabase(':memory:')
  recordMiss(db, 'SAME-ONE', 1_792_300_000_000)
  recordMiss(db, 'SAME-TWO', 1_792_300_060_000)
  const rows = listMisses(db)
  assert.equal(rows[0].asked, 'SAME-TWO', '次数相同时最近问的在前')
})

test('the list is capped, and can be cleared', () => {
  const db = openDatabase(':memory:')
  for (let i = 0; i < MISS_LIMIT + 5; i += 1) recordMiss(db, 'MISS-' + i, 1_792_300_000_000 + i)
  assert.equal(listMisses(db, 500).length, MISS_LIMIT, '超过上限时最旧的被丢掉')
  assert.equal(clearMisses(db), MISS_LIMIT)
  assert.equal(listMisses(db).length, 0)
})

test('nothing is recorded once the reader turns the list off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-miss-'))
  const previous = process.env.DSH_FAULTBOOK_SHARED_DIR
  process.env.DSH_FAULTBOOK_SHARED_DIR = dir
  try {
    closeStores()
    const workspace = join(dir, 'ws')
    const exec = { agent: { session: { header: { cwd: workspace } } } }
    const db = storeFor(exec)
    const [lookup] = createToolDefs()

    setMissLogEnabled(db, false)
    await lookup.execute({ query: 'OFF-MISS-1' }, exec)
    assert.equal(listMisses(db).length, 0, '关闭后不再记录')

    setMissLogEnabled(db, true)
    await lookup.execute({ query: 'ON-MISS-1' }, exec)
    const rows = listMisses(db)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].asked, 'ON-MISS-1')
  } finally {
    if (previous === undefined) delete process.env.DSH_FAULTBOOK_SHARED_DIR
    else process.env.DSH_FAULTBOOK_SHARED_DIR = previous
    closeStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a question answered from the miss list becomes a confirmed row, not a waiting one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-miss-answer-'))
  const previous = process.env.DSH_FAULTBOOK_SHARED_DIR
  process.env.DSH_FAULTBOOK_SHARED_DIR = dir
  try {
    closeStores()
    const exec = { agent: { session: { header: { cwd: join(dir, 'ws') } } } }
    const db = storeFor(exec)
    recordMiss(db, '未命中问法：录音权限申请被拒')
    const api = createApi()

    // The panel's 编辑 fills the form and saves through entries.add: the answer goes straight into the fault
    // list, and the question leaves the miss list in the same flow.
    const added = (await api['entries.add'](
      {
        workspace: join(dir, 'ws'),
        error: '未命中问法：录音权限申请被拒',
        cause: '权限没声明',
        solution: ['在 module.json5 声明权限'],
      },
      exec,
    )) as { id: number }
    assert.equal(Number.isInteger(added.id), true)

    const row = db.prepare('SELECT state, solution FROM faults WHERE id = ?').get(added.id) as {
      state: number
      solution: string
    }
    assert.equal(row.state, 1, '从 miss 补的答案直接进入故障列表')
    assert.deepEqual(JSON.parse(row.solution), ['在 module.json5 声明权限'])

    const confirmed = (await api['entries.list'](
      { workspace: join(dir, 'ws'), state: 1, page: 0, pageSize: 100 },
      exec,
    )) as {
      entries: Array<{ id: number }>
    }
    assert.ok(
      confirmed.entries.some((entry) => entry.id === added.id),
      '补全后的条目直接出现在已确认列表',
    )

    const waiting = (await api['entries.list']({ workspace: join(dir, 'ws'), state: 0, stage: 'confirm' }, exec)) as {
      entries: Array<{ id: number }>
    }
    assert.ok(!waiting.entries.some((entry) => entry.id === added.id), '补全后的条目不再进待确认')

    // Clearing the question is the panel's own call, made after the save.
    await api['entries.miss.remove']({ workspace: join(dir, 'ws'), key: '未命中问法：录音权限申请被拒' }, exec)
    assert.equal(listMisses(db).length, 0)
  } finally {
    if (previous === undefined) delete process.env.DSH_FAULTBOOK_SHARED_DIR
    else process.env.DSH_FAULTBOOK_SHARED_DIR = previous
    closeStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a question with only a suggestion is still a miss; so is one that got nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-miss-guess-'))
  const previous = process.env.DSH_FAULTBOOK_SHARED_DIR
  process.env.DSH_FAULTBOOK_SHARED_DIR = dir
  try {
    closeStores()
    const exec = { agent: { session: { header: { cwd: join(dir, 'ws') } } } }
    const db = storeFor(exec)
    // The book is smaller than the cold-start threshold; this case is about miss bookkeeping, not warming.
    setWarmupMinEntries(db, 0)
    saveAttribution(db, {
      error: '键盘弹出来把输入框挡住了',
      cause: '没有避让',
      solution: ['给内容加 scroll'],
      state: 1,
    })
    const [lookup] = createToolDefs()

    // A suggestion is not an answer: nothing on record answers this, so the question belongs on the list the
    // reader uses to decide what to add next.
    const guessed = answerAt(await lookup.execute({ query: '键盘遮挡输入框' }, exec))
    assert.equal(guessed.hit, false)
    assert.ok(Array.isArray(guessed.suggested) && guessed.suggested.length > 0, '改写问法应当给建议')
    assert.equal(listMisses(db).length, 1, '零命中就要记账，建议不算答案')
    assert.equal(listMisses(db)[0].asked, '键盘遮挡输入框')

    // Nothing at all does reach the list too, and both are kept.
    const nothing = answerAt(await lookup.execute({ query: '完全没人记录过的问法' }, exec))
    assert.equal(nothing.hit, false)
    assert.equal(listMisses(db).length, 2)
    assert.ok(listMisses(db).some((miss) => miss.asked === '完全没人记录过的问法'))
  } finally {
    if (previous === undefined) delete process.env.DSH_FAULTBOOK_SHARED_DIR
    else process.env.DSH_FAULTBOOK_SHARED_DIR = previous
    closeStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

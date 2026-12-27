/**
 * The word-answering pass refuses a row the question contradicts.
 *
 * Sharing enough words is the entry ticket, not the verdict: `没反应` on one side and a crash on the other can
 * share every remaining word while being different faults. The contract here is the user's own -- a wrong fix
 * is worse than no fix -- so a conflicting row is dropped from the answer and only ever reaches the caller as
 * a suggestion.
 *
 * Two near-identical wordings cannot both live in the table: saving the second one merges it into the first.
 * The tests therefore hold one row at a time and check both directions of the same conflict.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { setWarmupMinEntries } from '../src/book/store.ts'
import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'

import { answerLookup } from '../src/app/lookup.ts'

setWarmupMinEntries(openDatabase(':memory:'), 0)

function add(db: ReturnType<typeof openDatabase>, error: string, cause: string) {
  return saveAttribution(db, { error, cause, solution: ['一步'], tags: 'app', state: 1 })
}

const stalled = '打开设置页改完设置没反应，重启后设置项恢复默认值'
const crashed = '打开设置页改完设置闪退，重启后设置项恢复默认值'

interface Answer {
  hit: boolean
  answers?: { id: number }[]
  suggested?: unknown[]
}

function ask(db: ReturnType<typeof openDatabase>, text: string): Answer {
  return answerLookup(db, text, { record: false, count: false }) as Answer
}

test('a row that describes a crash does not answer a question about nothing happening', () => {
  const db = openDatabase(':memory:')
  add(db, crashed, '签名校验失败导致进程退出')
  // Every word but the symptom is shared: without the conflict check this row is the answer.
  const answer = ask(db, '打开设置页改完设置没反应，杀进程重启后设置项恢复默认值')
  assert.equal(answer.hit, false, 'the crash row must not be handed back as the fix')
  db.close()
})

test('a row about nothing happening does not answer a question about a crash', () => {
  const db = openDatabase(':memory:')
  const stalledId = add(db, stalled, '配置写入被门禁拒绝').id

  // Same wording, no conflict: the row still answers. `杀进程` keeps the question off the stored wording, so
  // the answer comes from words rather than from an exact hit.
  const quiet = ask(db, '打开设置页改完设置没反应，杀进程重启后设置项恢复默认值')
  assert.equal(quiet.hit, true)
  assert.equal(quiet.answers?.[0]?.id, stalledId)

  const loud = ask(db, '打开设置页改完设置闪退，杀进程重启后设置项恢复默认值')
  assert.equal(loud.hit, false, 'the row must not answer a crash it does not describe')
  db.close()
})

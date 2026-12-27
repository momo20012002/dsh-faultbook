/**
 * A merge that brings solution answers the question, so the question leaves the miss list.
 *
 * The new-row branch was fixed first; a merge has the same two shapes and the same reason:
 *   - into a waiting row: solution are written in place, and the row is what a lookup offers as `proposed`;
 *   - onto a confirmed row: the solution hang beside it on a waiting child row, and the row is offered as
 *     an increment, so the fix is on file even though nobody has accepted it yet.
 *
 * A merge that carries only evidence answers nothing, and the question stays exactly where it was.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { closeStores, setMissLogEnabled, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { saveAttribution } from '../src/db/save.ts'
import { listMisses, recordMiss } from '../src/db/miss.ts'
import { maskedText } from '../src/domain/text.ts'

function workspace(): unknown {
  const exec = { agent: { session: { header: { cwd: mkdtempSync(join(tmpdir(), 'faultbook-merge-miss-')) } } } }
  // These fixtures are smaller than the cold-start threshold; test the merge bookkeeping, not warming.
  setWarmupMinEntries(storeFor(exec), 0)
  setMissLogEnabled(storeFor(exec), true)
  return exec
}

/** Filed the way a real lookup files one: masked key, the same wording the cleanup will look for. */
function askFor(exec: unknown, wording: string): void {
  recordMiss(storeFor(exec), wording, Date.now(), maskedText(wording))
}

function asked(exec: unknown): string[] {
  return listMisses(storeFor(exec), 50).map((miss) => String(miss.asked))
}

test('solution merged into a waiting row take its question off the miss list', () => {
  const exec = workspace()
  const db = storeFor(exec)
  saveAttribution(db, { error: 'MERGE-WAITING keeps its question?', cause: '原因', solution: ['原一步'], state: 0 })
  askFor(exec, 'MERGE-WAITING keeps its question?')
  assert.equal(asked(exec).length, 1, '前提：问法先记着')

  const merged = saveAttribution(db, {
    error: 'MERGE-WAITING keeps its question?',
    cause: '原因',
    solution: ['原一步', '新的一步'],
    state: 0,
  })
  assert.equal(merged.merged, true, '这是一次合并')
  assert.equal(asked(exec).length, 0, '合并带进了步骤，问法就该清掉')
  closeStores()
})

test('solution hung on a confirmed row take the question off the miss list too', () => {
  const exec = workspace()
  const db = storeFor(exec)
  saveAttribution(db, { error: 'MERGE-CONFIRMED keeps its question?', cause: '原因', solution: ['一步'], state: 1 })
  askFor(exec, 'MERGE-CONFIRMED keeps its question?')
  assert.equal(asked(exec).length, 1, '前提：问法先记着')

  const increment = saveAttribution(db, {
    error: 'MERGE-CONFIRMED keeps its question?',
    cause: '原因',
    solution: ['挂着的第二步'],
    state: 0,
  })
  assert.equal(increment.proposed, 1, '步骤挂在已确认结论上，等人接受')
  assert.equal(asked(exec).length, 0, '解法已经在文件里了，问法不该再占着未命中列表')
  closeStores()
})

test('a merge that only fills evidence leaves the question alone', () => {
  // Evidence is provenance, not an answer: the row still carries no new solution, so the question is still a
  // question. This is the half that must NOT be cleared, and it is what keeps the rule honest.
  const exec = workspace()
  const db = storeFor(exec)
  saveAttribution(db, { error: 'MERGE-EVIDENCE only', cause: '原因', solution: ['一步'], state: 1 })
  askFor(exec, 'MERGE-EVIDENCE only')

  saveAttribution(db, {
    error: 'MERGE-EVIDENCE only',
    cause: '原因',
    solution: [],
    evidence: '一条证据',
    state: 0,
  })
  assert.equal(asked(exec).length, 1, '只补了证据，没有步骤，问法留着')
  closeStores()
})

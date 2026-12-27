/**
 * Every write path that could produce a draft, and the proof that it no longer can.
 *
 * A draft is a row with `state = 0` and no solution. It is not a third state: it says "this question has no
 * answer yet", which is exactly what the miss list holds, and having both is what made the same fault show up in
 * two lists at once. So each writer either turns such a row into a question or refuses it -- none of them writes
 * the row.
 *
 * The paths, in the order they are tested below:
 *   - propose, new row        -- already refused by `solution 至少一步` (proposal-miss.test.ts)
 *   - update a waiting row    -- emptying the solution is refused (here)
 *   - amend your own proposal -- emptying the solution is refused (here)
 *
 * These run the real chain rather than asserting on source text: this bug lived in which branch ran, and a
 * string assertion would have passed on the broken code.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { closeStores, setMissLogEnabled, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { saveAttribution } from '../src/db/save.ts'
import { updateAttribution } from '../src/db/approve.ts'
import { listAttributions, amendProposal } from '../src/db/entries.ts'

/** Rows with neither a conclusion nor solution: the state this file exists to keep at zero. */
function draftsIn(exec: unknown): string[] {
  return listAttributions(storeFor(exec))
    .filter((row) => Number(row.state) === 0 && row.solution.length === 0)
    .map((row) => String(row.error))
}

function workspace(): unknown {
  const exec = { agent: { session: { header: { cwd: mkdtempSync(join(tmpdir(), 'faultbook-no-draft-')) } } } }
  // These fixtures are smaller than the cold-start threshold; test the import bookkeeping, not warming.
  setWarmupMinEntries(storeFor(exec), 0)
  setMissLogEnabled(storeFor(exec), true)
  return exec
}

test('a waiting row cannot have its solution emptied', () => {
  const exec = workspace()
  const db = storeFor(exec)
  const saved = saveAttribution(db, {
    error: 'NO-DRAFT-UPDATE keeps its solution',
    cause: '原因',
    solution: ['一步', '两步'],
    state: 0,
  })
  const cleared = updateAttribution(db, saved.id, { solution: [] })
  assert.equal(cleared.ok, false, '清空步骤被拒')
  assert.match(String(cleared.error ?? ''), /一步/, '拒绝的话说清楚要留一步')
  const row = listAttributions(db).find((entry) => entry.id === saved.id)
  assert.deepEqual(row?.solution, ['一步', '两步'], '原步骤原样留着')
  assert.deepEqual(draftsIn(exec), [], '没有草稿')
  closeStores()
})

test('your own proposal cannot be amended down to a draft', () => {
  const exec = workspace()
  const db = storeFor(exec)
  const saved = saveAttribution(db, {
    error: 'NO-DRAFT-AMEND keeps its solution',
    cause: '原因',
    solution: ['一步'],
    state: 0,
  })
  const amended = amendProposal(db, saved.id, { solution: [] })
  assert.equal(amended.ok, false, '清空步骤被拒')
  assert.match(String(amended.ok === false ? amended.error : ''), /清空|一步/, '拒绝的话说清楚')
  const row = listAttributions(db).find((entry) => entry.id === saved.id)
  assert.deepEqual(row?.solution, ['一步'], '原步骤原样留着')
  // Replacing the solution with different ones is still allowed: that is a correction, not an emptying.
  const replaced = amendProposal(db, saved.id, { solution: ['换个说法的一步'] })
  assert.equal(replaced.ok, true)
  assert.deepEqual(listAttributions(db).find((entry) => entry.id === saved.id)?.solution, ['换个说法的一步'])
  assert.deepEqual(draftsIn(exec), [], '没有草稿')
  closeStores()
})

test('a confirmed row can never be a draft, and a wait carries its solution with it', () => {
  // The two shapes that are allowed to have no solution of their own: a confirmed row always has them, and a
  // row whose solution merely hang beside it on a waiting child is a proposal, not a draft.
  const exec = workspace()
  const db = storeFor(exec)
  const confirmed = saveAttribution(db, { error: 'NO-DRAFT-CONFIRMED', cause: '原因', solution: ['一步'], state: 1 })
  const increment = saveAttribution(db, { error: 'NO-DRAFT-CONFIRMED', cause: '原因', solution: ['挂着的两步'] })
  assert.equal(increment.proposed, 1, '步骤挂成待确认增量')
  const rows = listAttributions(db)
  const row = rows.find((entry) => entry.id === confirmed.id)
  assert.equal(row?.solution.length, 1, '已确认行的步骤还在')
  assert.deepEqual(draftsIn(exec), [], '两种形状都不是草稿')
  closeStores()
})

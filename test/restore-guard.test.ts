/**
 * The recycle-bin restore guard: a withdrawn row may be restored only when no state=2 or state=4 child hangs
 * on it. Both the SQL statement and the app layer refuse a child-bearing row, and `entries.retired` reports
 * `hasChild` from a real EXISTS query so the panel disables the button.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApi } from '../src/api.ts'
import { restoreRetiredFor, retiredFor } from '../src/app/entries.ts'
import { restoreAttribution, restoreBlocked } from '../src/db/retire.ts'
import { setPendingRemedy } from '../src/db/pending-changes.ts'
import { closeStores, storeFor } from '../src/book/store.ts'
import { retireAttribution } from '../src/db/retire.ts'
import { saveAttribution } from '../src/db/save.ts'

const CHILD_ERROR = '这一条还有待确认的改动，先确认或放弃后才能恢复'
const NOT_RETIRED_ERROR = '这个答案不在回收站里'

const dirs: string[] = []
function workspace(): { dir: string; exec: unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'faultbook-restore-guard-'))
  dirs.push(dir)
  closeStores()
  return { dir, exec: { agent: { session: { header: { cwd: dir } } } } }
}

after(() => {
  closeStores()
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may hold a handle for a moment */
    }
  }
})

function withdrawn(exec: unknown, error = 'RESTORE-GUARD 撤回后可恢复'): number {
  const db = storeFor(exec)
  const id = saveAttribution(db, {
    error,
    cause: '原诊断',
    solution: ['原步骤'],
    tags: 'app',
    state: 1,
  }).id
  assert.equal(retireAttribution(db, id), true, '前提：行已进回收站')
  return id
}

test('a withdrawn row with no children restores to live and clears its withdrawal time', async () => {
  const { dir, exec } = workspace()
  const db = storeFor(exec)
  const id = withdrawn(exec)
  assert.equal(restoreBlocked(db, id), null)
  assert.equal(restoreAttribution(db, id), true)
  const row = db.prepare('SELECT state, retired_at FROM faults WHERE id = ?').get(id) as {
    state: number
    retired_at: number
  }
  assert.equal(Number(row.state), 1, '回到已确认')
  assert.equal(Number(row.retired_at), 0, '撤回时间清零')
  const viaApp = withdrawn(exec, 'RESTORE-GUARD 走应用恢复')
  assert.deepEqual(restoreRetiredFor(exec, viaApp), { ok: true })

  // Through the API as the panel's restore button does.
  const again = withdrawn(exec, 'RESTORE-GUARD 走接口恢复')
  const api = createApi()
  assert.deepEqual(await api['entries.retired.restore']({ workspace: dir, id: again }, undefined), { restored: true })
})

test('a withdrawn row with a pending change child cannot be restored', async () => {
  const { dir, exec } = workspace()
  const db = storeFor(exec)
  const id = withdrawn(exec)
  setPendingRemedy(db, id, ['新步骤'])
  const child = db.prepare('SELECT id, state FROM faults WHERE parent_id = ? AND state = 2').get(id) as
    { id: number; state: number } | undefined
  assert.ok(child, '前提：挂着 state=2 待审子行')

  assert.equal(restoreBlocked(db, id), 'has-child')
  assert.equal(restoreAttribution(db, id), false, 'SQL 守卫拒绝恢复')
  const row = db.prepare('SELECT state, retired_at FROM faults WHERE id = ?').get(id) as {
    state: number
    retired_at: number
  }
  assert.equal(Number(row.state), 3, '父行仍在回收站')
  assert.ok(Number(row.retired_at) > 0, '撤回时间没被清掉')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ? AND state = 2').get(id) as { n: number }).n,
    1,
    '子行原样留着',
  )
  assert.deepEqual(restoreRetiredFor(exec, id), { ok: false, error: CHILD_ERROR })
  await assert.rejects(
    () => createApi()['entries.retired.restore']({ workspace: dir, id }, undefined),
    new RegExp(CHILD_ERROR),
  )
})

test('a withdrawn row with a pending deletion child cannot be restored either', async () => {
  const { dir, exec } = workspace()
  const db = storeFor(exec)
  const id = withdrawn(exec)
  db.prepare(
    "INSERT INTO faults (error, cause, solution, tags, state, parent_id) VALUES ('wording:原问法', '', '[]', '', 4, ?)",
  ).run(id)

  assert.equal(restoreBlocked(db, id), 'has-child')
  assert.equal(restoreAttribution(db, id), false)
  assert.equal(
    (db.prepare('SELECT state FROM faults WHERE id = ?').get(id) as { state: number }).state,
    3,
    '父行仍在回收站',
  )
  assert.deepEqual(restoreRetiredFor(exec, id), { ok: false, error: CHILD_ERROR })
  await assert.rejects(
    () => createApi()['entries.retired.restore']({ workspace: dir, id }, undefined),
    new RegExp(CHILD_ERROR),
  )
})

test('an empty child row still blocks restore and marks hasChild in the retired list', () => {
  const { exec } = workspace()
  const db = storeFor(exec)
  const id = withdrawn(exec)
  // All content columns blank: a hydrate-from-pending-fields check would miss it, EXISTS must not.
  db.prepare("INSERT INTO faults (error, cause, solution, tags, state, parent_id) VALUES ('', '', '[]', '', 2, ?)").run(
    id,
  )

  assert.equal(restoreBlocked(db, id), 'has-child')
  assert.equal(restoreAttribution(db, id), false)
  const page = retiredFor(exec, 20, 0)
  assert.equal(page.rows.length, 1)
  assert.equal(page.rows[0].hasChild, true, '空子行也要让 hasChild 为 true')
})

test('the retired list reports hasChild from real children and false when there are none', () => {
  const { exec } = workspace()
  const db = storeFor(exec)
  const clean = withdrawn(exec, 'RESTORE-GUARD 无子行')
  const held = withdrawn(exec, 'RESTORE-GUARD 有子行')
  setPendingRemedy(db, held, ['待审步骤'])

  const page = retiredFor(exec, 20, 0)
  const byId = new Map(page.rows.map((row) => [row.id, row.hasChild]))
  assert.equal(byId.get(clean), false)
  assert.equal(byId.get(held), true)
})

test('a live or missing id is not retired and keeps the original refusal reason', async () => {
  const { dir, exec } = workspace()
  const db = storeFor(exec)
  const live = saveAttribution(db, {
    error: 'RESTORE-GUARD 活条目',
    cause: '诊断',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  }).id
  assert.equal(restoreBlocked(db, live), 'not-retired')
  assert.equal(restoreAttribution(db, live), false)
  assert.deepEqual(restoreRetiredFor(exec, live), { ok: false, error: NOT_RETIRED_ERROR })
  await assert.rejects(
    () => createApi()['entries.retired.restore']({ workspace: dir, id: live }, undefined),
    new RegExp(NOT_RETIRED_ERROR),
  )

  assert.equal(restoreBlocked(db, 999999), 'missing')
  assert.equal(restoreAttribution(db, 999999), false)
  assert.deepEqual(restoreRetiredFor(exec, 999999), { ok: false, error: NOT_RETIRED_ERROR })
})

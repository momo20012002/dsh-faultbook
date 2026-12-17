import { parseSolution } from './solution.ts'
import { labelLines } from '../domain/tags.ts'
import type { Attribution, AttributionRow, DatabaseSyncLike } from './schema.ts'
import { DELETION, INCREMENT, RETIRED, WAITING } from './schema.ts'
import { markDataWritten } from './write-track.ts'

/** One stored row as the callers read it: the solution parsed out of their JSON column. */
function hydrate(
  row: AttributionRow,
  proposal: string[] = [],
  pendingWording = '',
  pendingTags: string[] = [],
  pendingCause = '',
  pendingDelete = '',
  pendingEvidence = '',
): Attribution {
  return {
    ...row,
    solution: parseSolution(row.solution),
    proposal,
    pendingWording,
    pendingTags,
    pendingCause,
    pendingDelete,
    pendingEvidence,
  }
}

/**
 * What waits beside one row, in one place.
 *
 * Two children can hang on an answer now: one holding proposed changes (state 2) and one holding a deletion
 * (state 4). They are read together so every caller sees both, and neither list can be half-filled.
 */
function waitingFor(
  db: DatabaseSyncLike,
  id: number,
): { solution: string[]; wording: string; tags: string[]; cause: string; deletion: string; evidence: string } {
  const child = db
    .prepare('SELECT error, cause, solution, tags, evidence FROM faults WHERE parent_id = ? AND state = ?')
    .get(id, INCREMENT) as
    { error: string; cause: string; solution: string; tags: string; evidence: string | null } | undefined
  const cut = db.prepare('SELECT error FROM faults WHERE parent_id = ? AND state = ?').get(id, DELETION) as
    { error: string } | undefined
  const change =
    child === undefined
      ? { solution: [], wording: '', tags: [], cause: '', evidence: '' }
      : {
          solution: parseSolution(child.solution),
          wording: String(child.error ?? '').trim(),
          tags: labelLines(child.tags),
          cause: String(child.cause ?? '').trim(),
          evidence: String(child.evidence ?? '').trim(),
        }
  return { ...change, deletion: String(cut?.error ?? '').trim() }
}

/** One row, with whatever waits beside it. Every reader goes through here so no half is ever missed. */
function hydrateWith(db: DatabaseSyncLike, row: AttributionRow | undefined): Attribution | undefined {
  if (row === undefined) return undefined
  const waiting = waitingFor(db, Number(row.id))
  return hydrate(
    row,
    waiting.solution,
    waiting.wording,
    waiting.tags,
    waiting.cause,
    waiting.deletion,
    waiting.evidence,
  )
}
/** The withdrawn answers, newest withdrawal first. */
export function listRetired(
  db: DatabaseSyncLike,
  limit: number,
  offset: number,
): { rows: Attribution[]; total: number } {
  const rows = db
    .prepare('SELECT * FROM faults WHERE state = 3 ORDER BY retired_at DESC, id DESC LIMIT ? OFFSET ?')
    .all(limit, offset) as unknown as AttributionRow[]
  const total = Number((db.prepare('SELECT count(*) AS n FROM faults WHERE state = 3').get() as { n: number }).n)
  return { rows: rows.map((row) => hydrateWith(db, row)!), total }
}

export function listAttributions(db: DatabaseSyncLike, state?: number): Attribution[] {
  // The pending list is what needs a person, and that is two things: rows nobody confirmed yet, and confirmed
  // answers carrying an increment. Both arrive through the same call, and each carries its own proposal --
  // the increment lives on the child row, so it is read here rather than from a column.
  const increment = 'EXISTS (SELECT 1 FROM faults c WHERE c.parent_id = faults.id AND c.state = 2)'
  const where =
    state === undefined
      ? ' WHERE state IN (0, 1)'
      : state === 0
        ? ` WHERE state = 0 OR (state = 1 AND ${increment})`
        : ' WHERE state = ?'
  const sql = 'SELECT * FROM faults' + where + ' ORDER BY hit_count DESC, id DESC'
  const out = (state === 0 || state === undefined
    ? db.prepare(sql).all()
    : db.prepare(sql).all(state)) as unknown as AttributionRow[]
  return out.map((row) => hydrateWith(db, row)!)
}

/**
 * One row with its solution parsed -- the card the panel opens, read by id.
 *
 * Looking it up in `listAttributions` would read and parse the whole table to show one row, which is fine
 * at fifty rows and wasteful at five thousand, so the card is fetched the way a card should be: by its key.
 * @param db - the table to read.
 * @param id - the row to read.
 * @returns the row, or null when it is gone.
 */
export function getAttribution(db: DatabaseSyncLike, id: number): Attribution | null {
  const row = db.prepare('SELECT * FROM faults WHERE id = ?').get(id) as unknown as AttributionRow | undefined
  return row === undefined ? null : (hydrateWith(db, row) ?? null)
}

/**
 * Correct a row that is still a proposal.
 *
 * The caller filed it and has found out better: the cause was misread, the evidence lacked a commit id, the
 * solution were wrong. A person edits their own draft in the panel; this is the same act for a model, and it is
 * limited to the same place — a row nobody has confirmed yet, which stays unconfirmed afterwards. A confirmed
 * answer is not edited this way: its solution may still arrive as an increment (on the child row), but its cause
 * and evidence are somebody's conclusion, and confirming or rejecting stays a person's decision.
 *
 * The wording is deliberately not a parameter: changing it would be a different entry, not a correction.
 * @param db - the open book.
 * @param id - the row to correct, which must be `state = 0` and not withdrawn.
 * @param patch - the fields to replace; anything omitted keeps its value.
 * @returns whether the row changed, and its wording, so the caller can name it back.
 */
export function amendProposal(
  db: DatabaseSyncLike,
  id: number,
  patch: { error?: string; cause?: string; solution?: string[]; evidence?: string | null; tags?: string | null },
): { ok: true; changed: boolean; error: string } | { ok: false; error: string } {
  const row = getAttribution(db, id)
  if (row === null) return { ok: false, error: `id ${id} 不存在` }
  if (Number(row.state) !== WAITING) {
    // A withdrawn row was confirmed once, so it is neither the "confirmed" case the sentence names nor a draft.
    return Number(row.state) === RETIRED
      ? { ok: false, error: '该条目在回收站里；需要先恢复，才能再改' }
      : { ok: false, error: '已确认结论不能改原因或依据，只能追加步骤' }
  }
  const sets: string[] = []
  const values: unknown[] = []
  // The wording is the one column a lookup searches, so a draft whose wording is a conclusion rather than the
  // symptom is a row nobody can find -- and the moment it is written is the moment it is most likely wrong,
  // because the caller has not yet heard the reader's own words. A person has not confirmed this row, so
  // correcting its own wording is the same act as correcting its cause, and it stays a draft afterwards.
  if (patch.error !== undefined && patch.error !== row.error) {
    sets.push('error = ?')
    values.push(patch.error)
  }
  if (patch.cause !== undefined && patch.cause !== row.cause) {
    sets.push('cause = ?')
    values.push(patch.cause)
  }
  if (patch.solution !== undefined && JSON.stringify(patch.solution) !== JSON.stringify(row.solution)) {
    // A row waiting for a person answers nothing until it carries solution; emptying them would turn it back into
    // a draft, which is the same thing as "not answered yet" and belongs in the miss list instead.
    const next = patch.solution.map((step) => String(step).trim()).filter(Boolean)
    if (next.length === 0) return { ok: false, error: '步骤可以被替换，但不能清空' }
    sets.push('solution = ?')
    values.push(JSON.stringify(next))
  }
  // Labels are replaced the same way the panel's editor replaces them: the caller names the whole list. A
  // proposal may arrive without labels (先收录后补) and the caller who filed it is the one who knows them, so
  // adding or fixing them while the row still waits is allowed -- only the confirmation insists on having some.
  if (patch.tags !== undefined && patch.tags !== (row.tags ?? '')) {
    sets.push('tags = ?')
    values.push(patch.tags ?? '')
  }
  const evidence = patch.evidence === undefined ? undefined : patch.evidence
  if (evidence !== undefined && evidence !== (row.evidence ?? null)) {
    sets.push('evidence = ?')
    values.push(evidence)
  }
  if (sets.length === 0) return { ok: true, changed: false, error: row.error }
  sets.push("updated_at = strftime('%s','now')")
  const info = db
    .prepare(`UPDATE faults SET ${sets.join(', ')} WHERE id = ? AND state = 0`)
    .run(...(values as never[]), id)
  // The guard above read the row a moment ago, but the WHERE clause is what actually decides. Between the read
  // and the write the row can be confirmed or retired -- and SQLite reports changes = 0 when nothing matched.
  // Answering `changed: true` from here would tell the caller its correction landed when the table refused it.
  if (Number((info as { changes?: number }).changes ?? 0) === 0) {
    return { ok: false, error: '这条提案刚被确认或撤回，不再是待确认状态，改不动了' }
  }
  // Only `error` is handed back, and it has to be the new text: `row` was read before the write.
  markDataWritten()
  return { ok: true, changed: true, error: patch.error ?? row.error }
}
/**
 * Several cards in one query.
 *
 * A page asks for ten cards at once; ten `getAttribution` calls would be ten statements for one screen. The
 * order of the request is kept, duplicates are dropped, and ids that do not exist simply fall out.
 */
export function getAttributions(db: DatabaseSyncLike, ids: number[]): Attribution[] {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id)))]
  if (unique.length === 0) return []
  const rows = db
    .prepare(`SELECT * FROM faults WHERE id IN (${unique.map(() => '?').join(',')})`)
    .all(...unique) as unknown as AttributionRow[]
  const byId = new Map(rows.map((row) => [Number(row.id), row]))
  return unique
    .map((id) => byId.get(id))
    .filter((row): row is AttributionRow => row !== undefined)
    .map((row) => hydrateWith(db, row)!)
}

import { recordHit } from './hits.ts'
import { bind, RETIRED, type Attribution, type AttributionRow, type DatabaseSyncLike } from './schema.ts'
import { parseSolution } from './solution.ts'

export type MatchKind = 'code' | 'exact' | 'phrase' | 'like' | 'token' | 'fuzzy' | 'none'

export function rows(db: DatabaseSyncLike, sql: string, args: unknown[]): AttributionRow[] {
  return db.prepare(sql).all(...args.map(bind)) as unknown as AttributionRow[]
}

export const roundedScore = (value: number): number => Math.round(value * 1000) / 1000

export interface AttributionQuery {
  hit: boolean
  entries: Attribution[]
  match: MatchKind
  scores?: Map<number, number>
  /**
   * Rows this book met and a person took the conclusion away from, found by the same wording.
   *
   * Never an answer: `hit` is false when this is all that turned up. It exists so a caller learns "seen, and
   * dropped" instead of "never seen" -- the second sends it to re-derive what was already judged wrong, and to
   * file a duplicate row at the end of it.
   */
  withdrawn?: Attribution[]
}

export function hydrateRows(rowsIn: AttributionRow[]): Attribution[] {
  // A query answers with the confirmed solution; solution still waiting for review are not part of it, so the
  // model never reads an increment as if it were the fix. A wording waiting for a person is the same: it is not
  // one of the sentences this row answers from yet, so a lookup never reports it.
  return rowsIn.map((r) => ({
    ...r,
    solution: parseSolution(r.solution),
    proposal: [] as string[],
    pendingWording: '',
    pendingTags: [] as string[],
    pendingCause: '',
    pendingDelete: '',
    pendingEvidence: '',
  }))
}

export const SELECT = `SELECT a.id, a.error, a.cause, a.solution, a.tags, a.hit_count, a.state, a.retired_at,
                       a.updated_at, a.evidence, a.source
                  FROM faults a`

export function finish(
  db: DatabaseSyncLike,
  entries: Attribution[],
  match: MatchKind,
  count = true,
  scores?: Map<number, number>,
): AttributionQuery {
  if (!entries.length) return { hit: false, entries: [], match: 'none' }
  // A withdrawn row is a record of what this book met, not something to answer with: its conclusion is exactly
  // what a person took away. The literal passes can still find it (its wording is its identity), so it is moved
  // out of the answer here, once, rather than every caller remembering to check `state`.
  const live = entries.filter((entry) => Number(entry.state) !== RETIRED)
  if (live.length === 0) return { hit: false, entries: [], match: 'none', withdrawn: entries }
  // A guess is not a use: a row offered as a suggestion did not answer anything, so neither its count nor
  // its first-hit stamp belongs to it. Only an answer a caller could act on is counted.
  if (!count || match === 'fuzzy') {
    return { hit: true, match, entries: live, ...(scores === undefined ? {} : { scores }) }
  }
  return { hit: true, match, entries: countAnswer(db, live), ...(scores === undefined ? {} : { scores }) }
}

export function countAnswer(db: DatabaseSyncLike, entries: Attribution[]): Attribution[] {
  const now = Date.now()
  for (const entry of entries) recordHit(db, entry.id, now)
  return entries.map((e) => ({ ...e, hit_count: e.hit_count + 1 }))
}

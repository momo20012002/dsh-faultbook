import type { DatabaseSyncLike } from './schema.ts'

/** One root row qualifies for confirmation: a proposal with a fix, or any non-denied row with a waiting child. */
function pendingWhere(faultsRef: string): string {
  return `(${faultsRef}.state = 0 AND ${faultsRef}.solution NOT IN ('', '[]')
          OR ${faultsRef}.state IN (1, 3)
             AND EXISTS (SELECT 1 FROM faults w WHERE w.parent_id = ${faultsRef}.id AND w.state IN (2, 4)))`
}

/** The single count behind the panel header, stats.pending and lookup mode:"pending" total. */
export function countPending(db: DatabaseSyncLike): number {
  const row = db.prepare(`SELECT count(*) AS n FROM faults f WHERE ${pendingWhere('f')}`).get() as { n: number }
  return Number(row.n)
}

export interface PendingRow {
  id: number
  /** Root state: 0 waiting proposal, 1 confirmed carrying a child, 3 withdrawn carrying a child. */
  state: number
  error: string
  cause: string
  solution: string
  /** The state=2 child's solution, when an increment is waiting beside this answer. */
  pending_steps: string | null
  /** The state=4 child's removal targets (`kind:line` per line), null when none is waiting. */
  pending_delete: string | null
  /**
   * The cause waiting beside this answer, empty when none is. A second diagnosis is a conclusion, so it waits
   * for a person too; the panel shows both and the person picks one.
   */
  pending_cause: string | null
  source: string | null
  /** Latest of the root row and either waiting child's timestamps. */
  updated_at: number
}

/**
 * Rows waiting for confirmation, newest activity first; one entry per root row even when both a state=2 and a
 * state=4 child hang beside it. Same predicate as countPending, so total and the list never disagree.
 */
export function pendingRows(db: DatabaseSyncLike, limit: number, offset: number): PendingRow[] {
  return db
    .prepare(
      `SELECT f.id, f.state, f.error, f.cause, f.solution,
              c2.solution AS pending_steps, NULLIF(TRIM(c4.error), '') AS pending_delete,
              NULLIF(c2.cause, '') AS pending_cause, f.source,
              max(f.updated_at, COALESCE(c2.updated_at, 0), COALESCE(c4.updated_at, 0)) AS updated_at
         FROM faults f
         LEFT JOIN faults c2 ON c2.parent_id = f.id AND c2.state = 2
         LEFT JOIN faults c4 ON c4.parent_id = f.id AND c4.state = 4
        WHERE ${pendingWhere('f')}
        ORDER BY updated_at DESC, f.id DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as PendingRow[]
}

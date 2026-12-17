import type { DatabaseSyncLike } from './schema.ts'
import { DELETION, LIVE, RETIRED } from './schema.ts'
import { markDataWritten } from './write-track.ts'

export function hasDeletion(db: DatabaseSyncLike, id: number): boolean {
  return db.prepare('SELECT 1 AS one FROM faults WHERE parent_id = ? AND state = ?').get(id, DELETION) !== undefined
}
export function hasChild(db: DatabaseSyncLike, id: number): boolean {
  return db.prepare('SELECT 1 AS one FROM faults WHERE parent_id = ? AND state = 2').get(id) !== undefined
}
export type RetireBlock = 'missing' | 'not-live' | 'has-child'
export function retireBlocked(db: DatabaseSyncLike, id: number): RetireBlock | null {
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(id) as { state: number } | undefined
  if (row === undefined) return 'missing'
  if (row.state !== LIVE) return 'not-live'
  // A waiting deletion blocks it too: withdrawing would leave the request on a row nothing answers from, and the
  // reader could neither accept it nor get the row back without settling it first.
  return hasChild(db, id) || hasDeletion(db, id) ? 'has-child' : null
}
export function retireAttribution(db: DatabaseSyncLike, id: number): boolean {
  // The refusal lives in the statement and not only above it: a waiting child can be written between a caller's
  // check and this write, and the row that leaves then takes the child with it (see `retireBlocked`).
  const info = db
    .prepare(
      `UPDATE faults
          SET state = 3, retired_at = strftime('%s','now'), updated_at = strftime('%s','now')
        WHERE id = ? AND state = 1
          AND NOT EXISTS (SELECT 1 FROM faults c WHERE c.parent_id = ? AND c.state IN (2, 4))`,
    )
    .run(id, id)
  const changed = Number((info as { changes?: number }).changes ?? 0) > 0
  if (changed) markDataWritten()
  return changed
}
export function purgeRetired(db: DatabaseSyncLike, id: number): { purged: boolean; reason?: 'missing' | 'live' } {
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(id) as { state: number } | undefined
  if (row === undefined) return { purged: false, reason: 'missing' }
  if (row.state !== RETIRED) return { purged: false, reason: 'live' }
  db.exec('BEGIN IMMEDIATE')
  try {
    const removed = db.prepare('DELETE FROM faults WHERE id = ? AND state = 3').run(id)
    db.exec('COMMIT')
    const purged = Number((removed as { changes?: number }).changes ?? 0) > 0
    if (purged) markDataWritten()
    return { purged }
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
}
export type RestoreBlock = 'missing' | 'not-retired' | 'has-child'
export function restoreBlocked(db: DatabaseSyncLike, id: number): RestoreBlock | null {
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(id) as { state: number } | undefined
  if (row === undefined) return 'missing'
  if (row.state !== RETIRED) return 'not-retired'
  return hasChild(db, id) || hasDeletion(db, id) ? 'has-child' : null
}
export function restoreAttribution(db: DatabaseSyncLike, id: number): boolean {
  // Same guard as retireAttribution: the SQL itself refuses a row carrying state 2/4 children, so a child
  // written between a caller's check and this write cannot ride along back into the live list.
  const info = db
    .prepare(
      `UPDATE faults
          SET state = 1, retired_at = 0, updated_at = strftime('%s','now')
        WHERE id = ? AND state = 3
          AND NOT EXISTS (SELECT 1 FROM faults c WHERE c.parent_id = ? AND c.state IN (2, 4))`,
    )
    .run(id, id)
  const changed = Number((info as { changes?: number }).changes ?? 0) > 0
  if (changed) markDataWritten()
  return changed
}

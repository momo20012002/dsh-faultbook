import type { DatabaseSyncLike } from './schema.ts'
import { countPending } from './pending.ts'

/** The waiting count the panel header needs; shares its predicate with countPending. */
export function listSummary(db: DatabaseSyncLike): {
  pending: number
} {
  return { pending: countPending(db) }
}

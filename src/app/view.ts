import type { EntryContract, RetiredRowContract } from '../contracts/api.ts'
import type { Attribution } from '../db/schema.ts'
import type { BrowseRow } from '../db/browse.ts'

/**
 * Map a storage row to the public fault words; database columns stop at this boundary.
 *
 * No `domain` and no `apiLevel` is emitted: a row's labels are one text, the first line of it is simply the most
 * important label, and an `API 21` line is a label like any other -- neither is lifted into a field of its own.
 */
export function toEntryView(row: Attribution): EntryContract {
  return {
    id: row.id,
    error: row.error,
    cause: row.cause,
    solution: row.solution,
    evidence: row.evidence,
    tags: row.tags,
    source: row.source,
    state: row.state,
    pendingSolution: row.proposal,
    hitCount: Number(row.hit_count),
    updatedAt: Number(row.updated_at),
    proposal: row.proposal,
    // Both kinds of waiting change share the one child row: a card that carried only `proposal` would draw a
    // pending wording as an empty row.
    pendingWording: row.pendingWording,
    pendingTags: row.pendingTags,
    pendingCause: row.pendingCause,
    pendingEvidence: row.pendingEvidence,
    // A deletion waiting on this row: the panel shows what it would take, and reads the row as locked until
    // it is settled.
    pendingDelete: row.pendingDelete,
  }
}

/** A withdrawn row is shown only in the retired list; its answer stays readable but is not offered again. */
export function toRetiredEntry(row: Attribution, hasChild = false): RetiredRowContract {
  return {
    id: row.id,
    error: row.error,
    cause: row.cause,
    tags: row.tags,
    // SQLite stores this one in seconds; the panel formats a date with `stamp()`, which reads milliseconds.
    // Sending the raw number drew the withdrawal as 1970.
    retiredAt: Number(row.retired_at) * 1000,
    hasChild,
  }
}

/** The collapsed line reads fewer columns than the card; map those without inventing a cause. */
export function toListEntry(row: BrowseRow): EntryContract {
  return {
    id: row.id,
    error: row.error,
    hitCount: Number(row.hit_count),
    tags: row.tags,
    state: row.state,
    updatedAt: Number(row.updated_at),
  }
}

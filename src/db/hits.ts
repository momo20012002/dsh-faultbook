import type { DatabaseSyncLike } from './schema.ts'
import { markDataWritten } from './write-track.ts'

/**
 * Hit counts, written rarely.
 *
 * A lookup is a read, but counting it turns every lookup into a write on the file -- journal, fsync, page
 * rewrite -- and a model that asks twice in a row pays it twice. The counter is not worth that: it is a
 * usage hint, so the first hit of a row is written at once and later hits within the window are summed in
 * memory and written together. The same fault answered five times in a minute touches the file once.
 */
const FLUSH_MS = 30_000

interface Pending {
  /** Hits not yet written, per row. */
  counts: Map<number, number>
  /** When each row was last written, so a burst is folded into one write. */
  written: Map<number, number>
  timer: ReturnType<typeof setTimeout> | null
}

const pending = new Map<DatabaseSyncLike, Pending>()

/**
 * The hit counter batch waiting for this connection, made on first use.
 *
 * Named `pendingOf` rather than `stateOf`: `app/propose.ts` has its own `stateOf`, which turns a save result
 * into the state a caller reads back. Two functions, two subjects, one name was a trap for the next reader.
 */
function pendingOf(db: DatabaseSyncLike): Pending {
  let found = pending.get(db)
  if (found === undefined) {
    found = { counts: new Map(), written: new Map(), timer: null }
    pending.set(db, found)
  }
  return found
}

/** Add to one row's count. The count is the only usage fact the table keeps. */
function write(db: DatabaseSyncLike, id: number, times: number): void {
  db.prepare('UPDATE faults SET hit_count = hit_count + ? WHERE id = ?').run(times, id)
  markDataWritten()
}

/**
 * Count one hit, writing now only when the row was not written in the last window.
 * @param db - the table the hit belongs to.
 * @param id - the row that answered.
 * @param now - the instant of the hit, in milliseconds.
 */
export function recordHit(db: DatabaseSyncLike, id: number, now = Date.now()): void {
  const state = pendingOf(db)
  const lastWrite = state.written.get(id)
  if (lastWrite === undefined || now - lastWrite >= FLUSH_MS) {
    write(db, id, 1)
    state.written.set(id, now)
    return
  }
  state.counts.set(id, (state.counts.get(id) ?? 0) + 1)
  if (state.timer === null) {
    state.timer = setTimeout(() => {
      flushHits(db)
    }, FLUSH_MS)
    // A pending count must never keep the host process alive.
    state.timer.unref?.()
  }
}

/**
 * Write everything held in memory for one table. Call it when the answers have to be exact right now --
 * on close, and in tests.
 * @param db - the table to settle.
 */
export function flushHits(db: DatabaseSyncLike): void {
  const state = pending.get(db)
  if (state === undefined) return
  if (state.timer !== null) {
    clearTimeout(state.timer)
    state.timer = null
  }
  const now = Date.now()
  for (const [id, times] of state.counts) {
    write(db, id, times)
    state.written.set(id, now)
  }
  state.counts.clear()
}

/** Settle every open table, so a shutdown does not lose the counts it still holds. */
export function flushAllHits(): void {
  for (const db of pending.keys()) {
    try {
      flushHits(db)
    } catch {
      /* a closed connection has nothing to settle */
    }
  }
}

/**
 * Stop tracking one table, after flushing it. A closed connection must not stay in this map.
 * @param db - the table leaving the store.
 */
export function forgetHits(db: DatabaseSyncLike): void {
  flushHits(db)
  pending.delete(db)
}

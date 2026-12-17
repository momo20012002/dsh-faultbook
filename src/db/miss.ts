import { maskedText } from '../domain/text.ts'
import type { DatabaseSyncLike } from './schema.ts'
import { markDataWritten } from './write-track.ts'

/**
 * What was asked and not answered.
 *
 * A table that only grows from confirmed work grows where the reader happened to look; this is the other
 * direction -- the questions that came back empty. Kept as a shopping list rather than a log: one row per
 * question with a count, capped, and off by a switch for anyone who does not want their errors kept.
 *
 * The key is the masked wording, so two paths to the same fault are one row; the sample shown in the panel
 * keeps the line the reader actually pasted.
 */
export const MISS_LIMIT = 200

export interface MissRow {
  key: string
  asked: string
  count: number
  lastAt: number
}

/**
 * Count one unanswered question.
 * @param db - the table it belongs to.
 * @param asked - the sample shown in the panel, stored as typed.
 * @param now - the instant, in milliseconds.
 * @param key - the dedupe key; defaults to the sample. The caller passes the masked wording.
 */
export function recordMiss(db: DatabaseSyncLike, asked: string, now = Date.now(), key = asked): void {
  const text = String(asked ?? '')
    .trim()
    .slice(0, 300)
  const dedupe =
    String(key ?? '')
      .trim()
      .slice(0, 300) || text
  if (text === '') return
  const at = Math.floor(now / 1000)
  db.prepare(
    `INSERT INTO misses (key, asked, count, last_at) VALUES (?, ?, 1, ?)
              ON CONFLICT(key) DO UPDATE SET count = count + 1, asked = excluded.asked, last_at = excluded.last_at`,
  ).run(dedupe, text, at)
  // The list is a window, not a history: the oldest question goes when the cap is crossed.
  db.prepare(`DELETE FROM misses WHERE key NOT IN (SELECT key FROM misses ORDER BY last_at DESC LIMIT ?)`).run(
    MISS_LIMIT,
  )
  markDataWritten()
}

/**
 * The unanswered questions, loudest first.
 *
 * Ordering by count rather than by time is deliberate: the list exists to decide which wording is worth
 * writing into the book next, and that is the one that came back empty most often.
 * @param db - the table to read.
 * @param limit - how many to return.
 */
export function listMisses(db: DatabaseSyncLike, limit = 50): MissRow[] {
  const rows = db
    .prepare('SELECT key, asked, count, last_at FROM misses ORDER BY count DESC, last_at DESC, asked ASC LIMIT ?')
    .all(Math.min(MISS_LIMIT, Math.max(1, Math.floor(limit) || 50))) as unknown as {
    key: string
    asked: string
    count: number
    last_at: number
  }[]
  return rows.map((row) => ({ key: row.key, asked: row.asked, count: Number(row.count), lastAt: Number(row.last_at) }))
}

/** How many questions the list holds, independent of the page the panel asked for. */
export function countMisses(db: DatabaseSyncLike): number {
  return Number((db.prepare('SELECT count(*) AS n FROM misses').get() as { n: number }).n)
}

/** Forget the whole list, for a reader who asked for that. */
export function clearMisses(db: DatabaseSyncLike): number {
  const before = Number((db.prepare('SELECT count(*) AS n FROM misses').get() as { n: number }).n)
  db.prepare('DELETE FROM misses').run()
  if (before > 0) markDataWritten()
  return before
}

/** Remove one answered question by its dedupe key. */
export function removeMiss(db: DatabaseSyncLike, key: string): number {
  const info = db.prepare('DELETE FROM misses WHERE key = ?').run(key) as { changes?: number }
  const removed = Number(info.changes ?? 0)
  if (removed > 0) markDataWritten()
  return removed
}

export function forgetMissFor(db: DatabaseSyncLike, error: string): void {
  const keys = new Set<string>([maskedText(error), ...error.split(/\r?\n/).map((line) => maskedText(line))])
  for (const key of keys) {
    if (!key) continue
    const info = db.prepare('DELETE FROM misses WHERE key = ?').run(key) as { changes?: number }
    if (Number(info.changes ?? 0) > 0) markDataWritten()
  }
}

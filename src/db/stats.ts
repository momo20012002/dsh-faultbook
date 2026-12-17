import type { DatabaseSyncLike } from './schema.ts'
import { countMisses } from './miss.ts'
import { countPending } from './pending.ts'

/** What the cold-start meter shows: local confirmed rows and how many rows each label covers. */
export interface WarmupStats {
  have: number
  need: number
  /**
   * One entry per label the book uses, most used first. A row with three labels counts in all three: the
   * question this answers is "does the book cover my kind of problem", and a label on the second line answers
   * it just as well as the first. The counts therefore add up to more than `have` -- that is the point, not a
   * drift, and the panel says so rather than re-summing them.
   */
  labels: { label: string; count: number }[]
}

/**
 * Count only the local book, and only rows a person confirmed and did not retire. A shared answer and a
 * waiting proposal do not make this workspace's book warmer: the reader cannot edit them here.
 */
export function warmupStats(db: DatabaseSyncLike, need: number): WarmupStats {
  // Every label line, not only the first: labels are ranked by importance, not divided into a category and
  // its extras, so the coverage count has to read all of them. The table keeps one label per line, which is
  // what makes this a split rather than a second copy of the data.
  const rows = db.prepare('SELECT tags FROM faults WHERE state = 1').all() as unknown as {
    tags: string
  }[]
  const counts = new Map<string, number>()
  for (const row of rows) {
    for (const line of String(row.tags ?? '').split(/\r?\n/)) {
      const label = line.trim()
      if (label !== '') counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  const labels = [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  return { have: rows.length, need, labels }
}

/** Counts the status answer needs; no table names leak into the app layer. */
export function bookCounts(db: DatabaseSyncLike): {
  /** Confirmed, non-retired answers: the count a reader means by "the book". */
  total: number
  confirmed: number
  pending: number
  retired: number
  misses: number
} {
  const confirmed = Number((db.prepare('SELECT count(*) AS n FROM faults WHERE state = 1').get() as { n: number }).n)
  const retired = Number((db.prepare('SELECT count(*) AS n FROM faults WHERE state = 3').get() as { n: number }).n)
  const pending = countPending(db)
  return { total: confirmed, confirmed, pending, retired, misses: countMisses(db) }
}

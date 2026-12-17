/**
 * The label text, as the database side reads and writes it.
 *
 * `faults.tags` holds one label per line (`平台:dsh` / `版本:API21`), and a line is a label — nothing is
 * parsed back out of it as a separate typed field. One format, one implementation.
 */
import { labelLines, tagsText } from '../domain/tags.ts'
import type { DatabaseSyncLike } from './schema.ts'

export { labelLines, tagsText }

/**
 * SQL predicate: this column carries the bound value as one whole line, case-insensitively — or as one of the
 * words a colon splits off it (`Windows` finds `环境:Windows`, and `环境` finds every `环境:…` line).
 *
 * The key stays in the data because it is what tells `阶段` from `组件`; a caller narrowing by a value should
 * not have to know that key's name. Reading the colon as another line break folds both halves into the same
 * "one word per line" text the whole-line probe already understands, on the stored side and on the bound side,
 * so one bound value covers the whole label, its key, and its value.
 */
export function tagLine(column: string): string {
  const padded = `replace(char(10) || lower(${column}) || char(10), ':', char(10))`
  return `instr(${padded}, char(10) || replace(lower(?), ':', char(10)) || char(10)) > 0`
}

/** SQL: the label text folded onto one line, for a LIKE that has to see `dsh api 21` as one string. */
export function tagFlat(column: string): string {
  return `replace(lower(${column}), char(10), ' ')`
}

/**
 * SQL for narrowing to several labels at once: every one of them must be on the row (`AND`).
 *
 * Narrowing to more labels can only shrink the answer, which is what the caller asked for by naming them.
 * An empty list narrows nothing and adds no clause, so a missing filter stays a missing filter.
 */
export function tagClause(column: string, labels: string[]): string {
  return labels.length === 0 ? '' : ' AND ' + labels.map(() => tagLine(column)).join(' AND ')
}

/**
 * How many confirmed rows carry every one of these labels.
 *
 * Asked on its own because it answers a different question from the search: whether the label range holds any row
 * at all. A row that carries the labels proves they exist and are spelled right -- it says nothing about whether
 * a particular question matches one. Keeping the two apart is what stops "this wording did not match" from being
 * read as "the book has no such row".
 * @param db - the open book.
 * @param labels - every label the row must carry; empty means the question is not about labels.
 * @returns the number of live confirmed rows inside that range.
 */
export function countInTags(db: DatabaseSyncLike, labels: string[]): number {
  if (labels.length === 0) return 0
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM faults a WHERE a.state = 1` + tagClause('a.tags', labels))
    .get(...labels) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/**
 * Every label the live book uses, once each, sorted.
 *
 * The panel offers these while a label is being typed, so it has to be the whole book rather than the page on
 * screen: a label used only on page 9 is exactly the one a reader would otherwise spell a second way. One scan
 * per call, and only when the set can have changed — a page turn reads nothing.
 *
 * The classification and the API level are not recomposed here: both are already lines of this text, and
 * adding `row.domain` / `API n` back would list them twice.
 * @param db - the open book.
 * @returns the labels, `localeCompare`-sorted so the order is stable between calls.
 */
export function allTags(db: DatabaseSyncLike): string[] {
  const rows = db.prepare('SELECT tags FROM faults WHERE state IN (0, 1)').all() as unknown as { tags: string }[]
  const seen = new Set<string>()
  for (const row of rows) {
    for (const line of String(row.tags ?? '').split(/\r?\n/)) {
      const label = line.trim()
      if (label !== '') seen.add(label)
    }
  }
  return [...seen].sort((left, right) => left.localeCompare(right))
}

/** One label and how many live rows carry it. */
export interface TagCount {
  tag: string
  count: number
}

/**
 * The labels the book already uses, most used first.
 *
 * Same scan as {@link allTags}, with the count kept: a spelling four rows agree on is the one a new entry
 * should copy, and one that a single row used once is exactly the kind a writer re-invents. The order is
 * what makes the caller's cut meaningful -- the tail is cut, not the middle.
 *
 * The list never divides the labels: `工具` and `工具:deveco` are two labels here, and folding them is a
 * person's decision in the panel, not a read that silently renames what the book says.
 * @param db - the open book.
 * @returns every label with its count, most used first, ties by name.
 */
export function tagCounts(db: DatabaseSyncLike): TagCount[] {
  const rows = db.prepare('SELECT tags FROM faults WHERE state IN (0, 1)').all() as unknown as { tags: string }[]
  const counts = new Map<string, number>()
  for (const row of rows) {
    for (const line of String(row.tags ?? '').split(/\r?\n/)) {
      const label = line.trim()
      if (label !== '') counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag))
}

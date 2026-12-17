import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { messageOf } from '../domain/error.ts'
import { SCHEMA_VERSION, type DatabaseSyncLike } from './schema.ts'

/**
 * One live row of another book, in the shape the write funnel takes.
 *
 * The merge reads `faults` only: the miss list, the usage counters, the hit log and the review rows are
 * telemetry about the machine the other book lived on, and carrying them here would make this book's own
 * numbers say something that never happened in this workspace.
 */
export interface SourceRow {
  error: string
  cause: string
  solution: string[]
  tags?: string
  state: number
  hitCount: number
  source: string | null
  evidence: string | null
}

/** What another book holds, before anything is written here. */
export interface SourceBook {
  /** Every row the source table has, retired ones included. */
  total: number
  /** The rows a merge would look at: not withdrawn, and complete enough to answer with. */
  live: number
  /** The source's unanswered questions, which stay behind: a merge adds answers, not another book's drafts. */
  drafts: number
  /**
   * Rows the source calls answers that cannot answer anything here: a wording, but no cause, no solution or no
   * label. They stay behind, and the preview says how many and what they lack.
   */
  incomplete: number
  /** What those rows are missing, one sentence per missing field with how many rows had it, e.g. `解决方案 2 条`. */
  lacking: string[]
  rows: SourceRow[]
}

/**
 * The four fields a row has to carry to be worth carrying.
 *
 * A merge adds answers to this book's 故障列表, and an answer is a wording, a cause and the solution that fix it.
 * An export and a manual add already refuse a confirmed row without solution for the same reason, calling it a
 * broken export (`importEntriesFor`); a merge reads a whole file nobody has looked at, so it checks the same
 * four before the row is counted, rather than writing a row that claims a conclusion it cannot deliver.
 *
 * A missing label is included: the book's own search narrows by label, and a row that arrives without any is one
 * nobody finds again. A row that has the other three but no label is the closest call — it could be given a
 * label here, but that would be this book inventing one for another book's answer.
 */
const answerFields = (row: { error: string; cause: string; solution: string[]; tags: string }): string[] =>
  [
    row.error === '' ? '原始错误' : '',
    row.cause === '' ? '故障原因' : '',
    row.solution.length === 0 ? '解决方案' : '',
    row.tags.trim() === '' ? '标签' : '',
  ].filter((name) => name !== '')

/** One name, one count, in the order the editor's fields are read: 「解决方案 2 条、标签 1 条」. */
const lackingText = (rows: string[][]): string[] => {
  const order = ['原始错误', '故障原因', '解决方案', '标签']
  const counts = new Map<string, number>()
  for (const missing of rows) for (const name of missing) counts.set(name, (counts.get(name) ?? 0) + 1)
  return order.filter((name) => counts.has(name)).map((name) => `${name} ${counts.get(name)} 条`)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const stepsOf = (raw: unknown): string[] => {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.map((step) => String(step).trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

/** A version this build cannot read is refused before anything else: its columns may mean something else. */
const versionOf = (db: DatabaseSync): number | null => {
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
    return Number(row?.user_version ?? 0)
  } catch {
    // SQLite opens a file lazily: a file that is not a database fails on the first statement, not on open.
    return null
  }
}

/**
 * Read another fault book, without touching it.
 *
 * The file is opened read-only and only `faults` is read. A path that is not a database, a database
 * without that table, or one written by a newer build is turned into a sentence a reader can act on — the raw
 * SQLite error would say none of that.
 *
 * @param path - the source book's file, already resolved to an absolute path.
 * @returns the table's totals and the live rows a merge would consider.
 */
export function readSourceBook(path: string): SourceBook {
  if (!existsSync(path)) throw new Error(`找不到这份手册文件：${path}`)
  let db: DatabaseSync
  try {
    db = new DatabaseSync(path, { readOnly: true })
  } catch (error) {
    throw new Error(`打不开这份手册文件：${messageOf(error)}`)
  }
  try {
    const version = versionOf(db)
    if (version === null) throw new Error(`这个文件不是 SQLite 数据库：${path}`)
    if (version > SCHEMA_VERSION) {
      throw new Error(`源库是第 ${version} 版，当前只到第 ${SCHEMA_VERSION} 版，不能并入`)
    }
    const table = 'faults'
    const exists =
      Number(
        (
          db
            .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'faults'")
            .get() as unknown as { n?: number } | undefined
        )?.n ?? 0,
      ) > 0
    if (!exists) throw new Error(`源库里没有故障条目表，不是故障手册的库：${path}`)
    const total = Number(
      (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as unknown as { n?: number } | undefined)?.n ?? 0,
    )
    // Only what the 故障列表 holds comes across: a row this book could answer with. The source's waiting rows stay
    // behind, each for its own reason:
    //   - an increment (`state` = 2) is a change waiting beside an answer: it carries no cause at all, so the
    //     `!cause` test below drops it. A merge carries answers only -- it does not carry another book's
    //     waiting rows (increments or deletions) into this book's 待确认 list.
    //   - a draft (`state` = 0) is a question nobody has answered yet. Carrying it here would put another
    //     machine's open questions on this book's 待确认 list, where the person here cannot judge them; a merge
    //     adds answers to the list, it does not start work on someone else's. An older export spells such a row
    //     with its solution and no cause, so `!cause` drops it too.
    //   - a row that says it is confirmed and lacks solution or a label is neither: it is counted under `incomplete`
    //     and the preview says which field it lacked. Those four are checked by `answerFields`.
    const drafts = Number(
      (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE state = 0`).get() as unknown as { n?: number } | undefined)
        ?.n ?? 0,
    )
    const raw = db.prepare(`SELECT * FROM ${table} WHERE state = 1 ORDER BY id`).all() as unknown as Record<
      string,
      unknown
    >[]
    const rows: SourceRow[] = []
    const lacking: string[][] = []
    for (const row of raw) {
      const error = text(row.error).trim()
      const cause = text(row.cause).trim()
      const tags = text(row.tags).trim()
      // A row without a cause is not a broken export, it is one of the source's two kinds of waiting row: an
      // increment carries no wording at all, a draft carries no cause. Those are counted above as drafts and
      // stay where they are. A row that has the cause and lacks the rest says it is an answer but cannot give
      // one here, which is the case the fields below are for.
      if (!cause) continue
      const solution = stepsOf(row.solution)
      const missing = answerFields({ error, cause, solution, tags })
      if (missing.length > 0) {
        lacking.push(missing)
        continue
      }
      rows.push({
        error,
        cause,
        solution,
        tags,
        // Everything the two filters above keep is an answer: a merged row lands in 故障列表, confirmed.
        state: 1,
        // Usage history is telemetry about the machine the other book lived on. A merged row starts its own
        // count here, the same rule the miss list, the hit log and the review rows follow (see the type above).
        hitCount: 0,
        source: typeof row.source === 'string' ? row.source : null,
        evidence: typeof row.evidence === 'string' ? row.evidence : null,
      })
    }
    return { total, live: rows.length, drafts, incomplete: lacking.length, lacking: lackingText(lacking), rows }
  } finally {
    db.close()
  }
}

/** One row as the identity comparison sees it: the fields a copy of the same book would also carry. */
interface FingerprintRow {
  error: string
  cause: string
  solution: string
  tags: string
}

/**
 * A digest of a book's answer rows, order-independent.
 *
 * Used for one question only: did the reader pick this very book? A copied file has the same wordings, causes,
 * solution and labels; hit counts, timestamps and the verdict are left out, so an older copy of the same answers is
 * still the same book rather than one worth merging into itself.
 */
const contentDigestOf = (rows: FingerprintRow[]): string =>
  createHash('sha256')
    .update(
      rows
        .map((row) => [row.error, row.cause, row.solution, row.tags].join('\u0000'))
        .sort()
        .join('\u0001'),
    )
    .digest('hex')

/** The solution of a stored row, in the one textual form both sides can compare. */
const stepsText = (raw: unknown): string => JSON.stringify(stepsOf(raw))

/** The digest of the rows a merge would read, from the source book. */
export function fingerprintOfSource(rows: SourceRow[]): string {
  return contentDigestOf(
    rows.map((row) => ({
      error: row.error,
      cause: row.cause,
      solution: JSON.stringify(row.solution),
      tags: row.tags ?? '',
    })),
  )
}

/**
 * The digest of this book's live rows, so a merge can tell the reader picked the book already open.
 *
 * The filter is the one `readSourceBook` uses, not a wider one: a copy of this book carries no waiting rows past
 * that filter, so comparing anything more would let every real copy through as a different book.
 */
export function fingerprintOfBook(db: DatabaseSyncLike): string {
  const rows = db.prepare('SELECT error, cause, solution, tags FROM faults WHERE state = 1').all() as unknown as {
    error: string
    cause: string
    solution: string
    tags: string
  }[]
  return contentDigestOf(
    rows.map((row) => ({
      error: text(row.error).trim(),
      cause: text(row.cause).trim(),
      solution: stepsText(row.solution),
      tags: text(row.tags).trim(),
    })),
  )
}

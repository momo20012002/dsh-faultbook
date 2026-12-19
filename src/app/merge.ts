import {
  fingerprintOfBook,
  fingerprintOfSource,
  readSourceBook,
  type SourceBook,
  type SourceRow,
} from '../db/book-source.ts'
import { saveAttribution } from '../db/save.ts'
import type { DatabaseSyncLike } from '../db/schema.ts'
import { storeFor } from '../book/store.ts'

/**
 * The most rows one merge may write. A book bigger than this is almost always a wrong file picked, so the
 * preview refuses it with the real number instead of freezing the panel.
 */
export const MERGE_LIMIT = 2000

/** What another book would do to this one: the counts a person decides on. */
export interface MergeCounts {
  /** Every row the source table has, retired ones included. */
  total: number
  /** The rows a merge would look at. */
  live: number
  /** The source's unanswered questions, left where they are: a merge adds answers, not another book's drafts. */
  drafts: number
  /** Rows that would open a new entry here. */
  added: number
  /** Rows that would join an entry already on file. */
  merged: number
  /** Rows left alone because this book has withdrawn the same fault. */
  skipped: number
  /** Rows left alone because the source says they are answers but lacks a field that would make one. */
  incomplete: number
  /** What those rows lacked, one sentence per field with how many rows, e.g. `解决方案 2 条`. */
  lacking: string[]
}

const assertLimit = (live: number): void => {
  if (live > MERGE_LIMIT) throw new Error(`源库有 ${live} 条可并入，单次上限 ${MERGE_LIMIT} 条`)
}

/**
 * Refuse the book that is already open.
 *
 * The panel hands over a real path now, so the obvious check is path equality; this compares what a merge
 * would actually read instead, because the same rows also arrive as a copied file, and merging that copy would
 * only rewrite rows with themselves.
 */
const assertNotSameBook = (db: DatabaseSyncLike, book: { total: number; rows: SourceRow[] }): void => {
  if (book.total === 0) return
  if (fingerprintOfBook(db) === fingerprintOfSource(book.rows)) {
    throw new Error('这就是当前手册，请选另一份手册')
  }
}

interface Outcome {
  added: number
  merged: number
  skipped: number
}

/** The two counts the read side decided before any write: rows left behind for lacking a field. */
const bookStats = (book: SourceBook): { incomplete: number; lacking: string[] } => ({
  incomplete: book.incomplete,
  lacking: book.lacking,
})

/**
 * Walk the source rows into this book, opening a new entry for each one.
 *
 * A merge only ever adds. An entry here is a person's own division of the book: one fault may sit here as two
 * entries while the other book keeps it as one, and no rule can pair those up without either merging away an
 * entry a person drew or splitting one they did not. So a source row whose wording is already on file, or which
 * matches nothing, is not written at all: it is counted as on file, and the person can compare the two books
 * themselves.
 *
 * The case that opened a new entry still goes through `saveAttribution`, the one write funnel the book has, with
 * the similarity and device-number fallbacks turned off (`skipFuzzy`). Those two answer "this is the same
 * question in other words", which is a judgement made over one pair of texts a person can compare; a merge walks
 * a whole book, and a wrong match would put the source row's solution onto an unrelated answer with nobody watching.
 */
function writeRows(db: DatabaseSyncLike, rows: SourceRow[]): Outcome {
  const outcome: Outcome = { added: 0, merged: 0, skipped: 0 }
  for (const row of rows) {
    const saved = saveAttribution(db, {
      error: row.error,
      cause: row.cause,
      solution: row.solution,
      tags: row.tags,
      state: row.state,
      hitCount: row.hitCount,
      source: row.source,
      evidence: row.evidence,
      skipRetired: true,
      skipFuzzy: true,
      skipExisting: true,
    })
    if (saved.skippedRetired) {
      outcome.skipped += 1
      continue
    }
    if (!saved.added) {
      outcome.merged += 1
      continue
    }
    outcome.added += 1
  }
  return outcome
}

/**
 * Answer what a merge would do without leaving a mark: write it, count it, then roll the transaction back.
 *
 * Counting from the write itself is what keeps the preview and the execution honest — the same funnel, the
 * same transaction, so a wording that turns out to join an existing row is counted as joined in both.
 *
 * A rollback only undoes the file, so this path was checked for state it would leave behind and has none:
 * the funnel is SQL end to end (`saveAttribution`, the miss clean-up) and never touches
 * the hit batch, which lives in a module map written only by `recordHit`; it keeps no cache of its own; and
 * the source book's connection is opened separately and closed before any write. The only lasting effect of
 * leaving the transaction open would be the write lock it holds.
 */
function previewRows(db: DatabaseSyncLike, rows: SourceRow[]): Outcome {
  db.exec('BEGIN')
  try {
    return writeRows(db, rows)
  } finally {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
  }
}

function inTransaction<T>(db: DatabaseSyncLike, work: () => T): T {
  db.exec('BEGIN')
  try {
    const value = work()
    db.exec('COMMIT')
    return value
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
}

/**
 * Read another book and say what merging it would do.
 *
 * Nothing is written: the rows go through the funnel inside a transaction that is always rolled back, so the
 * numbers are the real ones. The source is opened read-only and only `faults` is read.
 *
 * @param exec - the workspace whose book receives the rows.
 * @param source - the other book's file, resolved to an absolute path.
 * @returns the source's totals and the outcome counts.
 */
export function mergePreviewFor(exec: unknown, source: string): MergeCounts {
  const db = storeFor(exec)
  // Every way a source book can be refused is one thing to the reader: this file is not a fault book this
  // build can read. The cause stays where the details are — the tool's own answer — not on the row.
  const book = (() => {
    try {
      return readSourceBook(source)
    } catch {
      throw new Error(`文件不符合要求：${source}`)
    }
  })()
  assertLimit(book.live)
  assertNotSameBook(db, book)
  const outcome = previewRows(db, book.rows)
  return { total: book.total, live: book.live, drafts: book.drafts, ...bookStats(book), ...outcome }
}

/**
 * Merge another book into this one.
 *
 * No file copy is taken and nothing is committed here: the version line is the undo key, and the panel saves the
 * book as one version *before* it calls this, so the state before the merge stays reachable as the previous one.
 *
 * The preview's numbers describe the file as it was when it was read. This side re-reads the path, so if the
 * chosen book changed between the two clicks, the file as it is now is what gets merged: the preview was a
 * count, not a promise.
 *
 * @param exec - the workspace whose book receives the rows.
 * @param source - the other book's file, resolved to an absolute path.
 * @returns what the merge did, in the same counts the preview promised.
 */
export function mergeFromFor(exec: unknown, source: string): MergeCounts {
  const db = storeFor(exec)
  const book = readSourceBook(source)
  assertLimit(book.live)
  assertNotSameBook(db, book)
  const outcome = inTransaction(db, () => writeRows(db, book.rows))
  return { total: book.total, live: book.live, drafts: book.drafts, ...bookStats(book), ...outcome }
}

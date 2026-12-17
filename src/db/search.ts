import type { DatabaseSyncLike } from './schema.ts'
import { cjkBigrams, questionTerms } from './query.ts'
import { labelLines } from '../domain/tags.ts'
import { tagClause } from './tags.ts'

export interface SearchHit {
  id: number
  error: string
  cause: string
  solution: string
  /** Every label the row carries, first line first: the classification leads, notes follow. */
  tags: string[]
  state: number
  source: string | null
  /** Seconds since the epoch; the caller turns it into a date when the list has to show one. */
  updated_at: number
}

/**
 * One group of LIKE probes across the three text columns.
 *
 * With `minMatches` above one the group needs several probes to land, not just one: a bare character pair
 * (`怎么`, `页面`) is common enough to meet an unrelated row, so the last pass asks for two.
 *
 * `score` counts how many probes of the group landed. It is returned beside the clause because the list has to
 * lead with the row that carries more of the question: ordering by hit count put a fresh entry -- hit count zero
 * -- under older rows that happened to share one word.
 */
function group(probes: string[], minMatches = 1): { clause: string; score: string; args: string[] } {
  const escape = (probe: string): string => '%' + probe.replace(/[\\%_]/g, (m) => '\\' + m) + '%'
  const one = "(error LIKE ? ESCAPE '\\' OR cause LIKE ? ESCAPE '\\' OR solution LIKE ? ESCAPE '\\')"
  const args = probes.flatMap((probe) => {
    const pattern = escape(probe)
    return [pattern, pattern, pattern]
  })
  const counted = probes.map(() => `(CASE WHEN ${one} THEN 1 ELSE 0 END)`)
  const score = `(${counted.join(' + ')})`
  if (minMatches <= 1) return { clause: '(' + probes.map(() => one).join(' OR ') + ')', score, args }
  return { clause: `(${counted.join(' + ')} >= ${minMatches})`, score, args }
}

/** One AND-clause of the search: a set of probes, and how many of them have to land. */
interface Segment {
  probes: string[]
  min: number
}

/**
 * Word search over confirmed rows; the caller decides which book and how to merge duplicates.
 *
 * A person searching a symptom types a sentence, not a keyword, so the input is widened the same way the
 * answering pass widens it: the words as typed first, then each piece of the sentence on its own (any one of
 * them counts), and -- only when nothing carries a whole piece -- adjacent character pairs, with every piece of
 * the sentence required to meet at least one. What this does not touch is the search's own contract: `total`
 * still counts rows rather than matches, and a hit here is a row in a list, never an answer.
 *
 * The order is the one the answering pass uses: how many pieces of the question the row carries first, then
 * confirmed over waiting, then hit count, then the newest edit. Hit count is a tie-breaker, not a head start --
 * a row written today has no hits and must still be able to lead its own question.
 */
export function searchBook(
  db: DatabaseSyncLike,
  terms: string[],
  limit: number,
  labels: string[] = [],
  since?: number,
): { rows: SearchHit[]; total: number } {
  const filter = tagClause('tags', labels)
  // A date filter is a filter, not an order: the list still leads with the row that carries more of the
  // question. "What changed recently" is read by sorting the dates the rows carry.
  const after = since === undefined ? '' : ' AND updated_at >= ?'
  const extra = [...labels, ...(since === undefined ? [] : [since])]
  const run = (segments: Segment[]): { rows: SearchHit[]; total: number } => {
    const parts = segments.map((segment) => group(segment.probes, segment.min)).filter((part) => part.args.length > 0)
    if (parts.length === 0) return { rows: [], total: 0 }
    const clause = parts.map((part) => part.clause).join(' AND ')
    // The score sits in the SELECT list, so its placeholders bind before the clause's: same probes, twice.
    const scoreArgs = parts.flatMap((part) => part.args)
    const clauseArgs = parts.flatMap((part) => part.args)
    const score = parts.map((part) => part.score).join(' + ')
    const total = Number(
      (
        db
          .prepare(`SELECT count(*) AS n FROM faults WHERE state = 1 AND ${clause}${filter}${after}`)
          .get(...clauseArgs, ...extra) as { n: number }
      ).n,
    )
    const rows = db
      .prepare(
        `SELECT id, error, cause, solution, tags, state, source, updated_at, ${score} AS matched FROM faults
        WHERE state = 1 AND ${clause}${filter}${after}
        ORDER BY matched DESC, state DESC, hit_count DESC, updated_at DESC, id DESC LIMIT ? OFFSET 0`,
      )
      .all(...scoreArgs, ...clauseArgs, ...extra, limit) as unknown as Array<Omit<SearchHit, 'tags'> & { tags: string }>
    return { rows: rows.map((row) => ({ ...row, tags: labelLines(row.tags) })), total }
  }

  // 1. The words as typed, then the pieces of a sentence: any one of them is one word-search hit.
  const words = [...new Set(terms.flatMap((term) => [term, ...questionTerms(term)])).values()].filter(
    (probe) => probe.length > 0,
  )
  const found = run([{ probes: words, min: 1 }])
  if (found.total > 0) return found

  // 2. No row carries a whole piece: adjacent character pairs, two of them in the whole question. Two is what
  //    separates the sentence's subject (`底部`, `标题`, `页面`) from a pair almost any sentence shares (`怎么`).
  //    Every piece is allowed to contribute -- `底部浮层` and `底部…面板` agree on one word, not on a phrase.
  const pairsOf = (piece: string): string[] => {
    const grams = cjkBigrams(piece)
    return grams.length > 0 ? grams : [piece]
  }
  const probes = terms.flatMap((term) => questionTerms(term).flatMap(pairsOf))
  return run([{ probes, min: Math.min(2, probes.length) }])
}

/**
 * Every confirmed row under these labels, for a caller that wants a field rather than a wording.
 *
 * `browse` needs a word because a list without one is the whole book, and the whole book is not a question.
 * A label gives the read a field to walk: "what is filed under this classification" is the one list a caller
 * can act on without already knowing a word from the row. The order is hit count first -- the rows the book
 * has actually handed out lead -- then id, so two rows written in the same second cannot swap between pages.
 */
export function listBook(
  db: DatabaseSyncLike,
  labels: string[],
  limit: number,
  since?: number,
): { rows: SearchHit[]; total: number } {
  const filter = tagClause('tags', labels)
  const after = since === undefined ? '' : ' AND updated_at >= ?'
  const extra = [...labels, ...(since === undefined ? [] : [since])]
  const total = Number(
    (db.prepare(`SELECT count(*) AS n FROM faults WHERE state = 1${filter}${after}`).get(...extra) as { n: number }).n,
  )
  const rows = db
    .prepare(
      `SELECT id, error, cause, solution, tags, state, source, updated_at FROM faults
        WHERE state = 1${filter}${after}
        ORDER BY hit_count DESC, id DESC LIMIT ? OFFSET 0`,
    )
    .all(...extra, limit) as unknown as Array<Omit<SearchHit, 'tags'> & { tags: string }>
  return { rows: rows.map((row) => ({ ...row, tags: labelLines(row.tags) })), total }
}

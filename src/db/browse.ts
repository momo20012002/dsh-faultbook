import { bind, type DatabaseSyncLike } from './schema.ts'
import { cjkBigrams, questionTerms } from './query.ts'
import { tagClause, tagFlat, tagLine } from './tags.ts'
import type { FilterScope } from '../domain/filter.ts'

/**
 * Browsing a table that is meant to grow: the panel asks for one page, the database answers with one page.
 *
 * At fifty rows a whole list is a fine answer. At five thousand it is not -- the rows, their solution and the
 * browser's parse of both would be paid for on every refresh, for the ten rows actually on screen. So the
 * narrowing, the ordering and the window all happen in SQL, and the panel never holds more than a page.
 */

/** One row as the list shows it: enough for the line, nothing of the card behind it. */
export interface BrowseRow {
  id: number
  error: string
  /** The whole label text, one label per line; the first line is the most important label. */
  tags: string
  hit_count: number
  state: number
  updated_at: number
  /** Whether the row carries solution a model proposed and nobody answered yet. */
  proposal: boolean
}

/** Which rows the caller wants: the scope, the narrowing, the order and the window. */
export interface BrowseRequest {
  /** 1 for confirmed, 0 for the waiting list, other for both. */
  state?: number
  /** Lower-cased text, matched inside the field the scope names, or inside all of them for `all`. */
  text: string
  /** Label names, typed as `分类:build` tokens; every one of them has to be on the row. */
  tags: string[]
  /**
   * The waiting list is two different things, and the panel shows them apart: a proposal with an answer a
   * person confirms, and a draft that is only the question, waiting for someone to fill it in. Both stay
   * `state = 0` in the table; `stage` picks which kind this read wants. Omitted keeps the old mixed read.
   */
  /** `confirm` reads the waiting rows that carry an answer; omitted keeps the old mixed read. */
  stage?: 'confirm'
  scope: FilterScope
  /**
   * The order the reader picked. Omitted is the default the list has always had: the newest entry first.
   * `updated` puts what was last corrected on top; `hits` puts the rows the book leans on most on top.
   */
  sort?: 'newest' | 'updated' | 'hits'
  /** 0-based, clamped to the last page. */
  page: number
  pageSize: number
}

export interface BrowseResult {
  rows: BrowseRow[]
  /** Rows the narrowing kept, which is what the pager counts. */
  total: number
  /** Rows in the scope before the narrowing, which is what the heading counts. */
  all: number
  page: number
  pageSize: number
  pages: number
  /**
   * True when the rows came from the word fallback rather than from the whole-string filter. The panel says
   * so on the heading: a reader who typed one string must not read a word match as an exact one.
   */
  loose?: boolean
}

/** LIKE's own wildcards are literals in a filter box, so they are escaped before they reach the pattern. */
function likeTerm(text: string): string {
  return '%' + text.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
}

/** The columns one list row is made of, in both passes. */
const ROW_COLUMNS = `id, error, tags, hit_count, state, updated_at,
                     CASE WHEN EXISTS (SELECT 1 FROM faults c WHERE c.parent_id = faults.id AND c.state = 2)
                          THEN 1 ELSE 0 END AS has_proposal`

interface RawRow {
  id: number
  error: string
  tags: string
  hit_count: number
  state: number
  updated_at: number
  has_proposal: number
}

function shapeRow(row: RawRow): BrowseRow {
  return {
    id: Number(row.id),
    error: row.error,
    // The whole label text: the first line is just the most important label, so there is no separate field
    // to slice it into. A row with no labels carries an empty string.
    tags: String(row.tags ?? ''),
    hit_count: Number(row.hit_count),
    state: Number(row.state),
    updated_at: Number(row.updated_at),
    proposal: Number(row.has_proposal) === 1,
  }
}

/** The column (or joined text) the filter box looks in when it is narrowed to one field. */
function fieldOf(scope: FilterScope): string {
  if (scope === 'error') return 'lower(error)'
  if (scope === 'cause') return 'lower(cause)'
  if (scope === 'solution') return 'lower(solution)'
  if (scope === 'tags') return tagFlat('tags')
  return `lower(error || ' ' || cause || ' ' || solution || ' ' || ${tagFlat('tags')})`
}

/** The pieces a sentence is searched by: whole ASCII words, or adjacent CJK character pairs. */
function looseProbes(text: string): string[] {
  const out: string[] = []
  for (const term of questionTerms(text)) {
    const grams = cjkBigrams(term)
    if (grams.length >= 2) out.push(...grams)
    else out.push(term)
  }
  return [...new Set(out)]
}

/**
 * The word fallback a filter box needs, and only for a sentence.
 *
 * The whole-string filter has no way to find `底部弹出来的面板，标题和页面上的数字叠在一起了`: that sentence is
 * not a substring of any row. So the same cut the answering pass uses is tried here -- but with the answering
 * pass's floor, not the tool search's: a row has to carry at least two of the sentence's pieces, and a single
 * piece is not enough to open the fallback at all, because `文字` would otherwise drag in half the book.
 */
function looseNarrowing(request: BrowseRequest): { score: string; args: unknown[]; min: number } | null {
  const probes = looseProbes(request.text.toLowerCase())
  if (probes.length < 2) return null
  const field = fieldOf(request.scope)
  const one = `(CASE WHEN ${field} LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END)`
  return { score: probes.map(() => one).join(' + '), args: probes.map((probe) => likeTerm(probe)), min: 2 }
}

/** Page size used by both the empty page and the database page: positive integers up to 100, else 10. */
export function pageSizeOf(requested: number): number {
  const n = Math.floor(requested)
  return n > 0 ? Math.min(100, n) : 10
}

export function browseAttributions(db: DatabaseSyncLike, request: BrowseRequest): BrowseResult {
  // The waiting list is two kinds of row at once: rows with an answer (a proposal, or a step increment on a
  // confirmed row) and drafts that are only a question. `stage` lets the panel ask for the first kind; a
  // draft is a question, and the unanswered list already owns that. The mixed read stays for old callers.
  // A waiting answer can be an increment (state = 2) or a removal request (state = 4). Both are changes a
  // person still has to decide about; leaving the removal out hid it from the very list where it is settled.
  const hasWaitingChild = 'EXISTS (SELECT 1 FROM faults c WHERE c.parent_id = faults.id AND c.state IN (2, 4))'
  // The waiting list is the rows a person still has to decide about. A withdrawn row carrying a new fix is one
  // of them: a model met the wording again, proposed solution, and the row comes back only if 保存 is pressed. It
  // is why this branch names `state = 3` -- without it that proposal waits where nobody can reach it.
  const waiting =
    request.stage === 'confirm'
      ? `((state = 0 AND solution NOT IN ('', '[]')) OR ((state = 1 OR state = 3) AND ${hasWaitingChild}))`
      : null
  const scope =
    request.state === undefined
      ? // An increment is not a row of the book: it is shown beside its answer, never on its own.
        'state IN (0, 1)'
      : request.state === 0
        ? (waiting ?? `(state = 0 OR (state = 1 AND ${hasWaitingChild}))`)
        : 'state = 1'

  const clauses: string[] = []
  const params: unknown[] = []
  // A pack token typed in the box and the text narrow together: picking 分类:build and then typing 签名 asks
  // for that word inside that pack. One of them alone is the same query it always was.
  for (const label of request.tags) {
    clauses.push(tagLine('tags'))
    params.push(label)
  }
  if (request.text) {
    const term = likeTerm(request.text.toLowerCase())
    if (request.scope === 'error') {
      clauses.push("lower(error) LIKE ? ESCAPE '\\'")
      params.push(term)
    } else if (request.scope === 'cause') {
      clauses.push("lower(cause) LIKE ? ESCAPE '\\'")
      params.push(term)
    } else if (request.scope === 'solution') {
      clauses.push("lower(solution) LIKE ? ESCAPE '\\'")
      params.push(term)
    } else if (request.scope === 'tags') {
      // Narrowed to labels, the box is a name, not a fragment: it matches one label whole, or one word a colon
      // splits off it -- the same reading `tags: [...]` uses. `dsh` therefore finds the label `dsh` and the
      // word `dsh` of `工具:dsh`, but not `dsh-faultbook`, which is a piece of a longer name. 全部 keeps the
      // loose reading; only this scope is exact.
      clauses.push(tagLine('tags'))
      params.push(request.text.toLowerCase())
    } else {
      // The same haystack the panel's own matcher builds, assembled in SQL so a narrowed search never reads
      // rows it is about to discard. The labels stay in the haystack as plain text: a wide search should find
      // a fragment of a label too.
      clauses.push(`lower(error || ' ' || cause || ' ' || solution
                          || ' ' || ${tagFlat('tags')}) LIKE ? ESCAPE '\\'`)
      params.push(term)
    }
  }

  const where = [scope, ...clauses].filter(Boolean).join(' AND ') || '1 = 1'
  const counted = db.prepare(`SELECT count(*) AS n FROM faults WHERE ${where}`).get(...params.map(bind)) as {
    n: number
  }
  const total = Number(counted.n)
  // With nothing narrowed away the two counts describe the same rows, so the second scan is skipped.
  const all =
    clauses.length === 0
      ? total
      : Number(
          (
            db.prepare(`SELECT count(*) AS n FROM faults WHERE ${scope || 'state IN (0, 1)'}`).get() as {
              n: number
            }
          ).n,
        )

  const pageSize = pageSizeOf(request.pageSize)
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(Math.max(0, Math.floor(request.page) || 0), pages - 1)

  // The word fallback runs only after the whole-string filter found nothing, and inside the same pack. A
  // whole-string hit is never replaced by a looser one: exact is what the reader typed.
  if (total === 0 && request.text) {
    const loose = looseNarrowing(request)
    if (loose !== null) {
      const looseWhere = `${scope}${tagClause('tags', request.tags)}`
      const inner = `SELECT ${ROW_COLUMNS}, ${loose.score} AS score FROM faults WHERE ${looseWhere}`
      // Parameter order follows the SQL text: the score's probes sit in the SELECT list, the pack in WHERE.
      const innerArgs = [...loose.args, ...request.tags]
      const countedLoose = db
        .prepare(`SELECT count(*) AS n FROM (${inner}) WHERE score >= ?`)
        .get(...innerArgs.map(bind), loose.min) as { n: number }
      const looseTotal = Number(countedLoose.n)
      if (looseTotal > 0) {
        const loosePages = Math.max(1, Math.ceil(looseTotal / pageSize))
        const loosePage = Math.min(Math.max(0, Math.floor(request.page) || 0), loosePages - 1)
        const looseRows = db
          .prepare(
            `SELECT * FROM (${inner}) WHERE score >= ?
             ORDER BY score DESC, state DESC, hit_count DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?`,
          )
          .all(...innerArgs.map(bind), loose.min, pageSize, loosePage * pageSize) as unknown as RawRow[]
        return {
          rows: looseRows.map(shapeRow),
          // The fallback counts its own rows: the pager has to describe what the list shows, while `all`
          // still says how many rows the scope holds before any narrowing.
          total: looseTotal,
          all,
          page: loosePage,
          pageSize,
          pages: loosePages,
          loose: true,
        }
      }
    }
  }

  // The order the reader picked, and every one of them ends in `id DESC`: two rows written in the same second
  // would otherwise swap places between two reads of the same page, and a pager over a list that reorders
  // itself shows one row twice and loses another.
  //
  // Newest-first is the default and the one the list was reduced to for a while: ordering by last change put a
  // row on top whenever it was edited, which moved the page out from under the pointer. It is a choice here,
  // not a replacement.
  const order =
    request.sort === 'updated'
      ? 'ORDER BY updated_at DESC, id DESC'
      : request.sort === 'hits'
        ? 'ORDER BY hit_count DESC, id DESC'
        : 'ORDER BY id DESC'

  const rows = db
    .prepare(
      `SELECT ${ROW_COLUMNS}
                             FROM faults
                            WHERE ${where}
                            ${order}
                            LIMIT ? OFFSET ?`,
    )
    .all(...params.map(bind), pageSize, page * pageSize) as unknown as RawRow[]

  return {
    rows: rows.map(shapeRow),
    total,
    all,
    page,
    pageSize,
    pages,
  }
}

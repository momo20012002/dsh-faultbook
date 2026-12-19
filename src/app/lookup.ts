import { maskedText } from '../domain/text.ts'
import { tokensOf } from '../db/similar.ts'
import { queryAttribution } from '../db/query.ts'
import { queryContained } from '../db/contained.ts'
import { searchBook } from '../db/search.ts'
import { countAnswer } from '../db/query-shared.ts'
import { countInTags } from '../db/tags.ts'
import type { Attribution, DatabaseSyncLike } from '../db/schema.ts'
import { RETIRED } from '../db/schema.ts'
import {
  missLogEnabled,
  noteMissLogFailure,
  clearMissLogFailure,
  longEntryChars,
  warmupMinEntries,
} from '../book/store.ts'
import { messageOf } from '../domain/error.ts'
import { warmupStats } from '../db/stats.ts'
import { recordMiss, forgetMissFor } from '../db/miss.ts'
import { parseSolution } from '../db/solution.ts'
import { labelLines } from '../domain/tags.ts'
import {
  MAX_FULL_CAUSE,
  MAX_SUGGESTED,
  MAX_SUGGESTED_CAUSE,
  MAX_SUGGESTED_LIMIT,
  entryChars,
} from '../domain/limits.ts'
import {
  forModel,
  clip,
  clipPointer,
  scoreOf,
  MISS_NOTE,
  longFixNote,
  MUST_CONTAIN_MISS_NOTE,
  matchedWords,
  PROPOSED_NOTE,
  SOLVED_ELSEWHERE_NOTE,
  PENDING_NOTE,
  TAGS_IGNORED_NOTE,
  TAGS_KEPT_NOTE,
  warmingNote,
  stillWarmingNote,
  logCandidates,
  missLine,
} from './answers.ts'

/**
 * A few rows this book met and a person took the conclusion away from.
 *
 * A pointer, not an answer: `hit` is false and no solution travel. What it says is the one fact the caller cannot
 * get anywhere else -- this exact wording is on record here, and the fix that used to sit on it was withdrawn.
 * Without it the same fault arrives as a blank page and gets diagnosed again.
 */
function withdrawnPointers(db: DatabaseSyncLike, rows: Attribution[]): Record<string, unknown>[] {
  void db
  return rows.slice(0, 3).map((row) => ({
    id: Number(row.id),
    error: String(row.error ?? ''),
    retired: true as const,
    note: 'this wording is on record here, but the conclusion was withdrawn; it is not an answer',
  }))
}

/**
 * How much of a near miss's cause travels beside the pointer. A near row is there to be recognised, not read:
 * the caller either takes its id or moves on, so the cause only carries enough to say "yes, that is it".
 */
const NEAR_CAUSE = 200

/**
 * A few rows that share wording with a miss, never presented as answers.
 *
 * This is the difference between "nothing on record" and "nothing on record, but these three are close":
 * the caller can inspect one, instead of paying for a second `search` call or proposing a duplicate. The order
 * is the token overlap used to rank them; the rows carry the words they share, not a percentage.
 */
function nearMisses(db: DatabaseSyncLike, text: string, labels: string[], full = false): Record<string, unknown>[] {
  const terms = [...new Set(tokensOf(text))].slice(0, 6)
  if (terms.length === 0) return []
  const found = searchBook(db, terms, 40, labels)
  const seen = new Set<number>()
  return found.rows
    .map((row) => {
      const solution = parseSolution(row.solution)
      const entry = { ...row, solution } as unknown as Attribution
      return { row, entry, score: scoreOf(text, entry) }
    })
    .filter(({ row, score }) => score >= 0.25 && !seen.has(row.id) && Boolean(seen.add(row.id)))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ row, entry }) => {
      const cause = clipPointer(row.cause, full ? MAX_FULL_CAUSE : NEAR_CAUSE)
      return {
        id: row.id,
        error: row.error,
        cause: cause.text,
        ...(cause.dropped > 0 ? { causeDropped: cause.dropped } : {}),
        // Each row says which words of the question it holds: one row explaining itself and two silent ones
        // reads as "the first is the answer, the rest are near variants of it".
        matched: matchedWords(text, entry),
      }
    })
}

/** One warming miss per session + normalized question; the value is the count at that time. */
const warmingSeen = new Map<string, number>()

const WARMING_SEEN_LIMIT = 2000

function normalizedWarmQuery(text: string): string {
  // Full-width and punctuation do not change the question: "冷启动？" and "“冷启动”。" are one cooldown key.
  return maskedText(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim()
}

/**
 * One lookup, reduced to the fields that answer it.
 *
 * The text may be raw toolchain output or a device error number; masking inside the query normalises the
 * run-specific parts, so the caller never has to name the form. A row reached by overlapping words is not an answer: it
 * is offered as `suggested` with `hit` false, because a near-miss cause relayed as fact is worse than
 * finding nothing. A waiting proposal is offered the same way, as `proposed`: real words, no confirmation.
 * @param db - the workspace's table.
 * @param text - one raw error wording or a pasted log line.
 * @returns what to hand back to the model.
 */
export function answerLookup(
  db: DatabaseSyncLike,
  text: string,
  options: {
    record?: boolean
    count?: boolean
    explain?: boolean
    limit?: number
    compact?: boolean
    /** Offer near misses; a batch turns this off so a page of logs does not pay for three hints each. */
    near?: boolean
    /** Narrow the rows to these labels; every one of them has to be on the row, empty narrows nothing. */
    tags?: string[]
    /**
     * Words that must all appear in a row before it answers. Copy them from the raw error, not from a
     * paraphrase: the check is a plain substring, so a synonym is a miss.
     */
    mustContain?: string[]
    /** The session the call belongs to; without one warming still applies, but without a cooldown key. */
    session?: string
  } = {},
) {
  const asked = String(text ?? '').trim()
  const labels = (options.tags ?? []).map((label) => String(label).trim()).filter((label) => label !== '')
  if (!asked) return { hit: false, note: 'nothing asked: send `errors` with one or more strings' }
  // The cold-start gate is deliberately outside the retrieval order: a hit returns exactly what it did
  // before, and only a miss is replaced by the warming note. Without a session key the warning still
  // applies; it just has no cooldown, so every cold miss gets the full note.
  const need = warmupMinEntries(db)
  const session = String(options.session ?? '').trim()
  const warmKey =
    session !== '' && options.record !== false
      ? session + '\u0000' + labels.join('\u0001') + '\u0000' + normalizedWarmQuery(asked)
      : ''
  let warmHave = -1
  if (need > 0) {
    const stats = warmupStats(db, need)
    if (stats.have < need) {
      warmHave = stats.have
      if (warmKey !== '' && warmingSeen.get(warmKey) === warmHave) {
        return {
          hit: false,
          warming: { have: warmHave, need, doNotRetry: true },
          note: stillWarmingNote(warmHave, need),
        }
      }
    }
  }
  const warmingMiss = () => {
    if (options.record !== false) noteMiss(db, asked)
    if (warmKey !== '') {
      warmingSeen.set(warmKey, warmHave)
      if (warmingSeen.size > WARMING_SEEN_LIMIT) {
        const first = warmingSeen.keys().next().value
        if (first !== undefined) warmingSeen.delete(first)
      }
    }
    return {
      hit: false,
      warming: { have: warmHave, need, doNotRetry: true },
      note: warmingNote(warmHave, need),
    }
  }
  // A tag is a preference, not a gate — except for a bare error number. A caller can name a classification
  // the book no longer uses, or spell it differently, and that must not turn a wording the book can identify
  // into a miss: the narrowed pass runs first, and only when it comes back weaker than a plain answer does
  // the same question run once against the whole book. Neither pass writes anything — the miss list and the
  // counters see one decision.
  //
  // A number alone is the exception: it carries no words to identify the fault with, so the labels it was
  // filed under are half of the identity. The same digits can mean an install failure under `app` and
  // something else in a code toolchain, so when the caller names a classification the number is looked for
  // there only; falling back would answer with a row from the wrong world.
  const bareNumber = /^[\d\s()[\]（）【】,，.。:：;；-]*\d[\d\s()[\]（）【】,，.。:：;；-]*$/.test(asked)
  const runBook = (width: string[]) => {
    const ask = (error: string, extra: Record<string, unknown> = {}) =>
      queryAttribution(db, { error, countHits: false, tags: width, ...extra })
    let found = ask(asked)
    // A guess is kept aside while better evidence is tried; it is only offered as `suggested` at the end.
    const solid = (): boolean => found.hit && found.match !== 'fuzzy'
    // A line pasted with a UDID, a path or a `报错：` wrapper is the same fault as the bare sentence. Asking
    // again with the run-specific parts removed is one query, and only on a miss.
    // Masking a path can leave a single generic word (`failure (D:/x)` -> `failure`); that is not a wording
    // the table can identify, so the retry needs at least two content tokens.
    const retryable = (value: string): boolean => tokensOf(value).length >= 2
    const masked = maskedText(asked)
    if (!solid() && masked && masked !== asked && retryable(masked)) {
      const retried = ask(masked)
      if (retried.hit && retried.match !== 'fuzzy') found = retried
    }
    // A log arrives as a block, not a sentence: the prompt marker, the level and the timestamp are not part
    // of the fault, and the answer may be on any one line. Try the useful lines as their own questions.
    if (!solid()) {
      for (const candidate of logCandidates(asked)) {
        const line = ask(candidate)
        if (line.hit && line.match !== 'fuzzy') {
          found = line
          break
        }
        const bare = maskedText(candidate)
        if (bare && bare !== candidate && retryable(bare)) {
          const retried = ask(bare)
          if (retried.hit && retried.match !== 'fuzzy') {
            found = retried
            break
          }
        }
      }
    }
    // The stored wording may be only a part of the pasted line: the table knows the sentence, the toolchain
    // wrapped it in a path, a bracket or a status prefix.
    if (!solid()) {
      const contained = queryContained(db, asked, width)
      if (contained.hit) {
        // A guess already found is better than a generic word or a short marker inside the question; only a
        // long or contextual contained line may replace it. A miss has nothing better to keep.
        const guessed = found.hit && found.match === 'fuzzy'
        if (!guessed || contained.specific === true) found = contained
      }
    }
    // A waiting row already on record is a better answer than a guess from the confirmed table: offer it as
    // `proposed`, never hide it behind a fuzzy suggestion. This is also the only place a proposed body is built.
    const waitingRows = () => {
      const plain = ask(asked, { unconfirmed: true })
      const waiting = plain.hit || !masked || masked === asked ? plain : ask(masked, { unconfirmed: true })
      if (!waiting.hit || waiting.match === 'fuzzy') return []
      // A draft waiting row (from the miss list) has the question but no solution: it is a form to fill in, not
      // something to hand back as a conclusion.
      // A row a person retired carries `state = 3`; nothing on the 待确认 list shows it either, so it is not
      // a candidate here. The SQL scope already excludes it -- this is the second layer, at the exit.
      return waiting.entries.filter(
        (entry: Attribution) =>
          Number(entry.state) !== RETIRED && Array.isArray(entry.solution) && entry.solution.length > 0,
      )
    }
    const pendingAnswer = () => {
      const heard = waitingRows()
      if (heard.length > 0) {
        const proposed = heard.slice(0, 2).map((entry: Attribution) => ({
          id: entry.id,
          tags: labelLines(entry.tags),
          error: entry.error,
          cause: entry.cause,
          solution: options.compact === false ? entry.solution : entry.solution.slice(0, 3),
          solutionTotal: entry.solution.length,
          state: 0 as const,
          evidence:
            entry.evidence === null || entry.evidence === undefined
              ? null
              : options.compact === false
                ? entry.evidence
                : clip(entry.evidence, 200),
        }))
        return { hit: false, proposed, note: PROPOSED_NOTE }
      }
      // No draft branch: a waiting row without solution is an unanswered question, and those live in the miss
      // list. Nothing writes such a row any more (import, amend, update and propose all refuse one), so any row
      // waitingRows() returns carries solution and the branch above has already offered it.
      return null
    }
    // The same waiting rows, shaped for a confirmed answer that wants to show its pending neighbours.
    const pendingRows = () =>
      waitingRows()
        .slice(0, 2)
        .map((entry: Attribution) => ({
          id: entry.id,
          tags: labelLines(entry.tags),
          error: entry.error,
          cause: entry.cause,
          solution: options.compact === false ? entry.solution : entry.solution.slice(0, 3),
          solutionTotal: entry.solution.length,
          state: 0 as const,
        }))
    return { found, pendingAnswer, pendingRows }
  }

  // 3 is an answer, 2 a waiting row, 1 a guess, 0 nothing.
  const rankOf = (book: ReturnType<typeof runBook>): number => {
    if (book.found.hit && book.found.match !== 'fuzzy') return 3
    if (book.found.hit) return 1
    return book.pendingAnswer() !== null ? 2 : 0
  }

  const narrowed = runBook(labels)
  let book = narrowed
  let droppedLabels: string[] = []

  // An exact wording is an identity: the row that spells it out word for word answers, and a label that disagrees
  // is the caller's typo rather than evidence against the row. So exact is allowed to widen over the labels --
  // but only when the widened search really does land on a different, better answer. When the narrowed search
  // already returned that same row, nothing was gained and the labels stay.
  //
  // Everything below exact is word overlap, a hint rather than proof, and that is exactly where an unrelated row
  // wins on a common word. Giving the labels up there would let the weakest match decide that the strongest
  // constraint was useless, and answer from outside the range the caller drew. So below exact the labels go only
  // when the narrowed search has nothing at all to answer from.
  if (labels.length > 0 && !bareNumber) {
    // Two different things are decided separately here, and saying them as one sentence was wrong:
    // Two different questions, decided separately:
    //
    // - Does the label range hold any row at all? A row that merely carries the labels proves they are real and
    //   spelled right. It says nothing about whether this question matches it.
    // - Did this question match anything inside that range?
    //
    // When the range holds rows and the question matched none of them, the labels stay: widening would answer
    // from outside the range the caller drew, picked by word overlap. Only an empty range leaves nothing to
    // answer from, so only an empty range may widen.
    //
    // The exact wording is the exception: a sentence that matches a row word for word is that row, and a label
    // that disagrees with it is the caller's typo rather than evidence against the row. So exact is allowed to
    // win even over a range that does hold other rows.
    const answeredInside = narrowed.found.hit && narrowed.found.match !== 'fuzzy'
    const rangeHasRows = countInTags(db, labels) > 0
    if (!answeredInside && narrowed.pendingAnswer() === null) {
      const wide = runBook([])
      const exactInBook = wide.found.hit && wide.found.match === 'exact'
      if (rankOf(wide) > 0 && (!rangeHasRows || exactInBook)) {
        book = wide
        droppedLabels = labels
      }
    }
  }
  const { found, pendingAnswer } = book
  // The labels were named and then not used, so the answer says which ones: a silent widening reads as if
  // the narrowing had happened. Only an answer gets the sentence -- a miss has no row to warn about.
  const dropped = droppedLabels.length === 0 ? {} : { tagsIgnored: droppedLabels }
  const droppedAnswer = droppedLabels.length === 0 ? {} : { ...dropped, tagsIgnoredNote: TAGS_IGNORED_NOTE }
  // The labels were kept and the question still matched nothing: say which of the two failed, because they mean
  // different things to whoever reads the answer. Rows carrying those labels do exist -- the labels are real and
  // spelled right -- and the wording is what did not match. Reporting that as "the labels found nothing" reads
  // as "the book has no such row", which is how a caller talks itself into filing a duplicate.
  const insideOnly =
    labels.length > 0 && droppedLabels.length === 0 && !found.hit && countInTags(db, labels) > 0
      ? { tagsNote: TAGS_KEPT_NOTE, tagsRange: countInTags(db, labels) }
      : {}

  // A required word is a promise, and it holds on every reply this function can give: the answer path, the
  // wide list, and the near rows. It used to be read only after the `suggested` branch had already returned,
  // which is the one place a caller needs it most -- a fuzzy question is exactly where a row that shares three
  // common words gets offered, and `mustContain:["zzzznotexist"]` came back with that same row, the word
  // silently ignored. The promise is only worth making if it is kept everywhere.
  //
  // It is checked against the error wording alone, lower-cased: the caller copies the words out of the raw
  // error, so a word that turns up in a step is about the repair, not about which fault this is.
  const required = (options.mustContain ?? []).map((word) => word.trim().toLowerCase()).filter(Boolean)
  // Rows the literal passes found and then set aside because a person withdrew the conclusion. They are not an
  // answer and never become one; they are the record that this wording is known here.
  const withdrawn = found.withdrawn ?? []

  if (!found.hit) {
    const pending = pendingAnswer()
    if (pending !== null) return { ...pending, ...dropped }
    // A cold book replaces the miss page (near rows, suggestions) with one short meter and a do-not-retry
    // instruction. The question still goes into the miss list, so the reader knows what to add.
    if (warmHave >= 0) return warmingMiss()
    // Nothing answered it, and nothing is waiting for the user: this is the question the book cannot answer,
    // which is exactly what the list of misses is for.
    // A trial run from the panel reads the same answer but must not teach the miss list: the reader is
    // checking the book, not hitting a fault.
    if (options.record !== false) noteMiss(db, asked)
    const near =
      options.near === false
        ? []
        : nearMisses(db, asked, droppedLabels.length === 0 ? labels : [], options.compact === false)
    // A near row is a pointer too, so it owes the same promise: with a required word asked for, only the rows
    // that carry it may be pointed at, and "nothing carries that word" is said in the same words the answer path
    // uses. The unfiltered near list is never handed over alongside a required word.
    if (required.length > 0) {
      const bearing = near.filter((row) =>
        required.every((word) =>
          String((row as { error?: unknown }).error ?? '')
            .toLowerCase()
            .includes(word),
        ),
      )
      if (bearing.length === 0)
        return {
          ...mustContainMiss(found.entries, required, options.compact === false),
          ...(withdrawn.length > 0 ? { withdrawn: withdrawnPointers(db, withdrawn) } : {}),
          ...dropped,
          ...insideOnly,
        }
      return {
        hit: false,
        note: MISS_NOTE,
        near: bearing,
        ...(withdrawn.length > 0 ? { withdrawn: withdrawnPointers(db, withdrawn) } : {}),
        ...dropped,
        ...insideOnly,
      }
    }
    return {
      hit: false,
      note: MISS_NOTE,
      ...(near.length > 0 ? { near } : {}),
      // The book met this wording and the conclusion was taken away. Saying so is the difference between
      // "nothing here" and "nothing here that still counts" -- the first invites the whole diagnosis again.
      ...(withdrawn.length > 0 ? { withdrawn: withdrawnPointers(db, withdrawn) } : {}),
      ...dropped,
      ...insideOnly,
    }
  }
  if (found.match === 'fuzzy') {
    // A waiting proposal with the exact wording outranks a guess from other rows.
    const pending = pendingAnswer()
    if (pending !== null) return { ...pending, ...dropped }
    // A cold book has nothing trustworthy to suggest; the caller gets the meter, not a wide list.
    if (warmHave >= 0) return warmingMiss()
    // A guess by overlapping words: name the rows it leaned on, but do not present one as the answer. It is
    // not a miss either -- something came back, and the list of misses is for questions that got nothing.
    // A suggestion is a pointer, not an answer: solution are fetched with mode "entry" by id. Keeping them out is
    // what lets three candidates fit in the same budget one answer used to take -- three is the default, and a
    // caller that says "this one is hard" raises it with `limit`, up to MAX_SUGGESTED_LIMIT. The ranking uses
    // the same adjusted coverage the query used to clear its threshold; the rows carry the shared words, not
    // that number, because a percentage reads as a probability and would be relayed as one.
    // With a required word asked for, the wide list keeps only the rows that carry every one of them: a list
    // that ignored the constraint would be read as "these are what you asked for", which is the misreading this
    // gate exists to stop. When none is left the reply says which word nothing carries, instead of handing over
    // the list the caller just asked to be narrowed.
    const pool = required.length === 0 ? found.entries : found.entries.filter((entry) => carriesAll(entry, required))
    if (required.length > 0 && pool.length === 0) {
      if (options.record !== false) noteMiss(db, asked)
      return { ...mustContainMiss(found.entries, required, options.compact === false), ...dropped }
    }
    const suggested = pool
      .slice(0, Math.min(MAX_SUGGESTED_LIMIT, Math.max(1, Number(options.limit) || MAX_SUGGESTED)))
      .map((entry: Attribution) => {
        // A pointer cuts its cause so a list stays a list, but `compact: false` means the caller asked for the
        // text: then only a cause too long to be useful is cut, at `MAX_FULL_CAUSE`. The count travels either way.
        const cause = clipPointer(entry.cause, options.compact === false ? MAX_FULL_CAUSE : MAX_SUGGESTED_CAUSE)
        return {
          id: entry.id,
          error: entry.error,
          cause: cause.text,
          // A shortlist candidate that lost part of its cause says how much: the caller is choosing one row to
          // read in full, and "there is more here" is the reason to pick it.
          ...(cause.dropped > 0 ? { causeDropped: cause.dropped } : {}),
          // Every candidate says which words of the question it holds, not just the first: a list where only
          // one row explains itself reads as "that one was the answer and the others are alternatives", and
          // the shared words are what tells a caller how far each row is from what was asked.
          matched: matchedWords(asked, entry),
        }
      })
    // A suggestion answers nothing, so it belongs in the miss list like any other empty result: the list is
    // how a reader learns which questions the book cannot answer yet.
    if (options.record !== false) noteMiss(db, asked)
    return {
      hit: false,
      suggested,
      // Three is a recall ceiling, not a promise that every row is relevant: a wide list has to be checked
      // entry by entry against the actual failure. Solutions are read with mode "entry" and the id.
      note: 'no exact record; this is a wide list -- every row says which of your words it holds (matched), and none of them is a hit: check each against the actual failure before using it. The list is a recall ceiling, not a promise that all are relevant. To read a candidate\'s solution, call this tool again with mode "entry" and its id. Do not attach this wording on a miss: faultbook_propose {id,error} is for a row that has just solved the problem.',
      ...dropped,
    }
  }
  // The answer path keeps the promise it always kept: every row handed back as an answer carries all of the
  // required words in its error wording. The check runs on the answer set, before anything is counted, so a row
  // that only shares half the words cannot be counted as having answered.
  // Unlike a tag (which is a preference), this is a hard gate on the raw wording.
  const carrying = required.length === 0 ? found.entries : found.entries.filter((entry) => carriesAll(entry, required))
  if (required.length > 0 && carrying.length === 0)
    return { ...mustContainMiss(found.entries, required, options.compact === false), ...dropped }
  // A trial run reads the answer without counting a hit: the reader is checking the book, not asking it.
  const entries = options.count === false ? carrying : countAnswer(db, carrying)
  if (options.record !== false) forgetMissFor(db, asked)
  // The confirmed answer may be one of several rows on this fault: the ones still waiting for a person are
  // shown beside it as `pending`, marked `state: 0`, so the caller can read the candidate without a second
  // lookup.
  const pending = book.pendingRows()
  // The size of the fix being handed over, measured the way a reader pays for it: the wording, the cause and
  // every step, by the same rule the write side uses (`entryChars`). A long one says so instead of quietly
  // costing twice.
  const answerChars = entries.reduce((sum, entry) => sum + entryChars(entry), 0)
  // The reader's own threshold, 0 for off: a book of long procedures and a book of one-line fixes disagree about
  // what "long" means, so the number is a setting rather than a constant.
  const longLimit = longEntryChars(db)
  return {
    hit: true,
    match: found.match,
    answers: entries.map((entry) => {
      // A verbatim hit already proves itself; every other channel says what it leaned on, and a required
      // answer says exactly which words it promised.
      const matched = required.length > 0 ? required : found.match === 'exact' ? [] : matchedWords(asked, entry)
      return forModel(entry, options.compact !== false, matched)
    }),
    ...(longLimit > 0 && answerChars >= longLimit ? { note: longFixNote(answerChars) } : {}),
    ...(pending.length > 0 ? { pending, pendingNote: PENDING_NOTE } : {}),
    ...droppedAnswer,
    // Last, and always on a hit: a caller that used this answer and still had to work it out itself is the one
    // reader this note is for, and it can only decide that after reading the answer above.
    solvedElsewhere: SOLVED_ELSEWHERE_NOTE,
  }
}

/** What a `mustContain` reply looks like when nothing on file carries every word; see `mustContainMiss`. */
interface MustContainMissAnswer {
  hit: false
  mustContain: string[]
  unmet: string[]
  partial?: Array<{
    id: number
    error: string
    cause: string
    causeDropped?: number
    solution: string[]
    solutionTotal: number
    state: number
    matched: string[]
  }>
  note: string
}

/**
 * The reply when `mustContain` was asked for and nothing on file carries every word.
 *
 * The words are named twice, because the two failures are different: `unmet` lists the words no row has at
 * all (a spelling the book never uses), while a row that carries every word on its own but never all at once
 * leaves `unmet` empty -- then the `partial` rows show how the words are spread, and the caller can drop one.
 * Nothing is written to the miss list: the book has rows, the wording does not agree with them.
 */
function mustContainMiss(candidates: Attribution[], required: string[], full: boolean): MustContainMissAnswer {
  const partial = candidates
    .map((entry) => ({ entry, matched: required.filter((word) => errorTextOf(entry).includes(word)) }))
    .filter((candidate) => candidate.matched.length > 0)
    .sort(
      (a, b) =>
        b.matched.length - a.matched.length ||
        Number(b.entry.state) - Number(a.entry.state) ||
        Number(b.entry.hit_count) - Number(a.entry.hit_count),
    )
    .slice(0, 2)
    .map(({ entry, matched }) => {
      const cause = clipPointer(entry.cause, full ? MAX_FULL_CAUSE : MAX_SUGGESTED_CAUSE)
      return {
        id: entry.id,
        error: entry.error,
        cause: cause.text,
        ...(cause.dropped > 0 ? { causeDropped: cause.dropped } : {}),
        solution: entry.solution.slice(0, 3),
        solutionTotal: entry.solution.length,
        state: entry.state,
        matched,
      }
    })
  const unmet = required.filter((word) => !candidates.some((entry) => errorTextOf(entry).includes(word)))
  return {
    hit: false,
    mustContain: required,
    unmet,
    ...(partial.length > 0 ? { partial } : {}),
    note: MUST_CONTAIN_MISS_NOTE,
  }
}

/** The error wording alone, lower-cased: the one column a `mustContain` word can be checked against. */
function errorTextOf(entry: Attribution): string {
  return entry.error.toLowerCase()
}

/** Whether a row carries every required word in its error wording, the way the caller spelled it. */
function carriesAll(entry: Attribution, required: string[]): boolean {
  const text = errorTextOf(entry)
  return required.every((word) => text.includes(word))
}

/**
 * Keep one unanswered question, when the reader wants the list.
 *
 * Only a miss reaches this: a `proposed` answer is content the book already has, so it never reads as a
 * question the book could not answer. The failure line is kept as typed; a masked copy is only the dedupe
 * key. A failure here must never break the lookup itself.
 */

/**
 * Keep one unanswered question, and never fail the lookup over it.
 *
 * A full disk or a closed table is not the caller's problem, so the write is fenced off -- but a silent fence
 * leaves "the log is off" and "the log is broken" looking identical from outside, both an empty list and a zero
 * count. So a throw is remembered (`noteMissLogFailure`), and the next reply that reports on the log says so.
 * The other direction is just as important: a successful write forgets the failure, or the book would carry a
 * warning about something that already fixed itself.
 */
function noteMiss(db: DatabaseSyncLike, text: string): void {
  try {
    if (!missLogEnabled(db)) return
    const sample = missLine(text)
    recordMiss(db, sample, Date.now(), maskedText(sample))
    clearMissLogFailure()
  } catch (error) {
    noteMissLogFailure(messageOf(error))
  }
}

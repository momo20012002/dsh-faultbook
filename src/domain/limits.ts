/**
 * The numbers both tools share.
 *
 * A batch is one round trip and one transaction: past a page of findings the caller should chunk, not send
 * the whole build fallout. The lengths are ceilings, not targets -- a raw log line can be long, a cause and
 * an evidence line should not be a document.
 */
export const MAX_BATCH = 100
export const MAX_TEXT = 2000
/** A pasted block is not a sentence: the lookup takes a whole log, while a cause stays a sentence. */
export const MAX_LOOKUP_TEXT = 8000
export const MAX_EVIDENCE = 1000
/** A label is a word or a `键:值` pair, not a sentence; a handful is a label, a page is a document. */
export const MAX_TAG_LINES = 10
export const MAX_TAG_LINE = 64
/** The whole label text as the edit form holds it: a handful of short lines, never a document. */
export const MAX_TAGS = 500
/** A guess is a shortlist, not an answer: the caller checks one against the real failure. */
export const MAX_SUGGESTED = 3
/**
 * The most a caller may ask for. Three stays the default -- a guess is still a shortlist -- but `limit` is how
 * a caller says "this one is hard, I will pay for more". Ten is where checking them one by one stops being
 * cheaper than reading the classification.
 */
export const MAX_SUGGESTED_LIMIT = 10
/** Solutions are fetched by id, so a suggestion carries only a cause; keep that cause short. */
export const MAX_SUGGESTED_CAUSE = 150
/**
 * A caller who asks for the full text gets the full text -- a diagnosis is the answer, and cutting it turns a
 * read into a walk through ids. This is only the ceiling that keeps one row from being a document: past 3000
 * characters the cause is cut and `causeDropped` says by how much.
 */
export const MAX_FULL_CAUSE = 3000
/**
 * How many words a caller may demand. A fault is identified by a handful of words; past eight the caller is
 * pasting the log back in, and a stricter list only makes a miss more likely.
 */
export const MAX_REQUIRED_WORDS = 8
/** One required word is a word, not a sentence: the error line already travels as `lines`. */
export const MAX_REQUIRED_WORD = 60
/**
 * How many labels a caller may narrow by at once. Narrowing is a filter on a list, not a description of the
 * fault: a row rarely carries more than a few labels, so past eight the intersection is empty by construction.
 * Named apart from `MAX_TAGS`, which is the whole label text a write may carry.
 */
export const MAX_TAG_FILTERS = 8

/**
 * Where an entry stops being a fix and starts being a document.
 *
 * Measured on the real book (2026-11-14, 130 rows): the total of `error` + `cause` + `solution` runs p50 283,
 * p90 488, p95 627, max 1281 -- four rows sit above 800 and they are the ones that push a hit answer past the
 * token gate. This is not a limit the tools refuse: it is the point where an answer says out loud that it is
 * long, so a caller can shorten what it repeats and a person can trim the row.
 */
export const LONG_ENTRY_CHARS = 800

/**
 * What an entry costs a reader, by the one rule both tools use.
 *
 * Characters (`String.length`), not bytes: this book is mostly Chinese, where one character is three bytes,
 * and a byte count would have called 267 characters "long". The wording, the cause and every step are what a
 * hit hands over, so all three are counted; the evidence and the source are provenance and are not.
 */
export function entryChars(entry: { error: string; cause: string; solution: readonly string[] }): number {
  return entry.solution.reduce((chars, step) => chars + String(step).length, entry.error.length + entry.cause.length)
}

/**
 * A deliberately conservative token estimate, not a tokenizer: ASCII (including the JSON escapes for
 * control characters) is charged at 3.5 characters per token, every non-ASCII UTF-16 unit at one token.
 * That overestimates ordinary English and stays safe for CJK and paths, so a response that fits here does
 * not hide a larger model bill. Repeated spaces are counted rather than collapsed for the same reason.
 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let nonAscii = 0
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) < 0x80) ascii += 1
    else nonAscii += char.length
  }
  return Math.ceil(ascii / 3.5) + nonAscii
}

import { RETIRED, type Attribution } from '../db/schema.ts'
import { tokensOf } from '../db/similar.ts'
import { toFault } from '../domain/mapper.ts'
import { labelLines } from '../domain/tags.ts'
import { MAX_LOOKUP_TEXT } from '../domain/limits.ts'

/**
 * The smallest thing the caller can act on: what the fault is called, why it happens, how it was fixed.
 *
 * The panel's bookkeeping -- how often the row was hit, which pack it came from, the proposal columns -- rides
 * in every answer and changes nothing about the fix, so it is not sent. Two things do ride along because a
 * caller acts on them: the id (one more read with `mode:"entry"` needs it) and the last edit date (an old
 * conclusion is worth doubting). The words are the caller's, not the table's: `cause` and `solution`.
 */
export function forModel(entry: Attribution, compact = true, matched: string[] = []): Record<string, unknown> {
  // A hit is the fix, so it carries every step, whole: 25% of this book's rows have more than three solution, and a
  // caller that gets only the first three has to come back for the rest -- the second round this tool exists to
  // remove. A round costs more than the characters it saves here, so nothing is cut: not the count and not the
  // length. That is also why `solutionTotal` and `state` are not sent with an answer: the solution arrive whole, so
  // the count is `solution.length`, and an answer is confirmed by definition -- both fields only repeated what the
  // reader could already see. Solutions that merely point at a row (suggestions, near rows, the pending list) still
  // stop at three and do carry `solutionTotal`: those were never a promise of completeness. A pointer's cause is
  // cut too, and carries `causeDropped`, the characters it left behind: `…` alone does not say whether a word or
  // half the diagnosis is missing, and the whole field is one `mode:"entry"` away by id.
  //
  // `updatedAt` is the one bookkeeping field an answer keeps: a conclusion written before a version bump and one
  // written yesterday read the same, and only the date lets a caller suspect the older one. It is a date, not a
  // counter, so it is sent as UTC seconds -- a caller that cannot use it simply ignores it.
  const fault = toFault(entry)
  return {
    id: fault.id,
    // A withdrawn row still answers with its wording, never with its fix: a caller that meets the same raw error
    // again has to be able to see that this book already met it and dropped the conclusion, or it re-derives
    // what was already found wanting. `retired` is what says "this is a record, not an answer", and the panel and
    // the tool both read it rather than guessing from an empty cause.
    ...(Number(entry.state) === RETIRED ? { retired: true as const } : {}),
    // Every label the row carries, one per line in the order it stores them: the first is the classification,
    // an `API 21` line may follow, and anything else is a note a person wrote. One field, no second copy of a
    // number that is already a line here.
    tags: labelLines(entry.tags),
    error: fault.error,
    cause: fault.cause,
    solution: fault.solution,
    // A row imported without a timestamp keeps none rather than claiming 1970; every row this build writes
    // carries one.
    ...(entry.updated_at > 0 ? { updatedAt: isoSeconds(entry.updated_at) } : {}),
    // The row says which of the caller's words it holds. A verbatim hit already proves it, so it carries none;
    // every other channel says what it leaned on, and `mustContain` answers carry exactly the words they promised.
    ...(matched.length > 0 ? { matched } : {}),
    ...(compact
      ? {}
      : {
          source: fault.source ?? null,
          evidence: fault.evidence,
          proposal: fault.pendingSolution,
        }),
  }
}

/**
 * A stored second-count as the date a caller can compare: UTC, second precision, no locale.
 *
 * The table keeps seconds; a model asked "is this still true" has no use for a bare number, and an ISO date is
 * the form it already reads in logs.
 */
export function isoSeconds(seconds: number): string {
  return new Date(Number(seconds) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/**
 * A field cut for an answer, with the cut made visible.
 *
 * The compact answers stop a long cause at a fixed length, and a sentence that ends without a mark looks
 * complete: a caller acts on half a conclusion and never learns there was more. One character says so.
 */
export function clip(text: string, max: number): string {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * A field cut for a pointer -- a near row or a suggestion -- that says how much it left out.
 *
 * `…` alone marks a cut but not its size, and the two rows beside an answer are read as alternatives to it:
 * a caller that cannot tell whether a shortened cause lost a word or half the diagnosis has to fetch the row
 * to find out, which is the round trip a pointer is meant to save. So the number of characters that stayed
 * behind rides along, and only when there are some. The whole field is always one `mode:"entry"` away by id.
 */
export function clipPointer(text: string, max: number): { text: string; dropped: number } {
  const value = String(text ?? '')
  if (value.length <= max) return { text: value, dropped: 0 }
  return { text: `${value.slice(0, max)}…`, dropped: value.length - max }
}

/**
 * How much of the question a suggested row covers, from 0 to 1.
 *
 * This is the same token vocabulary the query used, not a second similarity model: it only tells a caller
 * which of several guesses shared more of the words it actually asked with.
 */
export function scoreOf(text: string, entry: Attribution): number {
  const terms = tokensOf(text)
  if (terms.length === 0) return 0
  const haystack = (entry.error + ' ' + entry.cause + ' ' + entry.solution.join(' ')).toLowerCase()
  return Math.round((terms.filter((term) => haystack.includes(term)).length / terms.length) * 100) / 100
}

/**
 * A miss tells the caller how to make the next run cheaper, and nothing more.
 *
 * It says the same four fields the cold-start note names: a proposal without labels cannot be confirmed, so a
 * filing that leaves them out is lost work the caller could have avoided with one sentence more.
 */
export const MISS_NOTE =
  'nothing on record; a miss is not a reason to attach this wording (see faultbook_propose {id,error}); if you fix it, propose it with this same sentence as the error, plus cause, solution and tags -- a row without labels cannot be confirmed'

/**
 * What a hit says when the fix it hands over is long.
 *
 * The length is paid on every hit, not once, so a caller that repeats the whole procedure pays it again in its
 * own answer. The note states the cost and gives both ends a move: the caller can restate it in a few lines,
 * and a person can trim the row in the panel (the tool cannot: a confirmed row refuses cause edits by design).
 */
export function longFixNote(chars: number): string {
  return `long fix (${chars} chars): this length is paid on every hit -- restate it in a few lines, and a person can trim the row in the panel`
}

/**
 * Everything one row offers a wording match, lower-cased once: wording, cause and solution together.
 *
 * This is for the pointer kinds only -- a suggestion says which words of the question the whole row shares.
 * `mustContain` does not use it: a caller asks for words it saw in the raw error, so only the error wording
 * can keep that promise (see `carriesAll`).
 */
function rowTextOf(entry: Attribution): string {
  return (entry.error + ' ' + entry.cause + ' ' + entry.solution.join(' ')).toLowerCase()
}

/**
 * What the answer says when `mustContain` was asked for and no row carries every word.
 *
 * It is not a miss: the book has rows, the words just do not agree with how they are written here. So nothing
 * is recorded in the miss list, and the reply carries what the caller needs to decide in the same round --
 * which words nothing on file has, and the closest rows with the words they do share.
 */
export const MUST_CONTAIN_MISS_NOTE =
  'no row carries every required word in its error wording; the rows below share only some of them and are not answers -- copy the words the way the raw error spells them, or ask again without mustContain'

/**
 * The question's own words that the row also contains, at most three, in the order the tokenizer found them.
 *
 * This is what a guess may say about itself: which words it leans on. It is checkable against the two texts,
 * unlike a number — the caller can see that `构建` and `失败` matched and decide for itself. Callers must not
 * read it as a probability: a single shared word says nothing, and a rare shared word says a lot.
 */
export function matchedWords(text: string, entry: Attribution, limit = 3): string[] {
  const haystack = rowTextOf(entry)
  const out: string[] = []
  for (const token of tokensOf(text)) {
    if (!haystack.includes(token) || out.includes(token)) continue
    out.push(token)
    if (out.length >= limit) break
  }
  return out
}

/**
 * A miss for a fault that is already proposed: show what the proposal says, and say it is unconfirmed.
 *
 * The content is the point. With only a count, a caller that never saw the earlier run re-derives the same
 * conclusion and writes it again; with the entries it can judge, reuse, or wait -- and the note tells it not
 * to propose the same thing twice.
 */
export const PROPOSED_NOTE =
  'unconfirmed: proposed and waiting for the user -- check before using, and do not propose it again'

/**
 * What a hit says when it did not solve the problem and the caller found the answer itself.
 *
 * Attaching the wording to this row (`{id,error}`) would make the wrong answer easier to hit and would keep no
 * trace of the new one: that call only adds a wording, and a wording cannot carry a cause or solution. A new row
 * can, and a wording that fits two rows answers with both -- so the caller sees two fixes and which one applies.
 *
 * "Solved" is spelled out as three checkable things because the older wording left it to feel: a caller read
 * "this looks right" as solved, attached a sentence to a row that never worked, and made the wrong answer easier
 * to hit next time. Every hit pays for these words, and the gate allows this note ~30 tokens, so the three
 * clauses are terse: solution run, the error is gone, it was seen here rather than inferred.
 */
export const SOLVED_ELSEWHERE_NOTE =
  'not solved? add a row, not {id,error} (loses solution). Solved = solution run, error gone, seen'

/**
 * A confirmed answer that also has company on the 待确认 list.
 *
 * The confirmed rows are the answer; the pending rows beside them are what a person has not accepted yet. They
 * are returned together so the caller can see the candidate without a second lookup, and the note says which
 * is which. Every pending row carries `state: 0`, which no answer needs to say, so the split survives a
 * reader that drops the note.
 */
export const PENDING_NOTE =
  'answers are confirmed solutions. pending rows are in 待审核建议: unconfirmed, proposed by a model and waiting for the user -- read them as candidates, not as answers'

/**
 * Why a hit has to be read with its labels in mind.
 *
 * A label that is dropped to answer is a preference the caller stated and did not get; the array alone reads
 * like bookkeeping, so the answer says it in words. Only a real answer carries this: a miss has no row to warn
 * about, and it already says what it could not find.
 */
export const TAGS_IGNORED_NOTE =
  'no row carries all these labels, so this answer comes from the whole book and sits outside them -- check its tags before relying on it'

/**
 * The labels were kept and still nothing answered.
 *
 * The rows are there; the wording is what did not match. That is a different fact from "the labels are wrong",
 * and it is the fact a caller needs: the labels are real, so this is a question the book cannot answer yet --
 * not proof that no such row exists.
 */
export const TAGS_KEPT_NOTE =
  'the labels were kept: rows carrying all of them do exist, but none matches this wording -- say it the way the failure reads and ask again'

/**
 * The useful lines of a pasted log.
 *
 * A block from a build or a device carries prompt markers, levels, timestamps and stack frames around the
 * sentence that names the fault. Those wrappers are removed, stack frames are skipped, and only lines long
 * enough to be a sentence are tried.
 */
export function logCandidates(text: string, max = 20): string[] {
  const seen = new Set<string>()
  const add = (value: string): void => {
    const line = value.trim()
    if (line.length >= 8 && !/^at\s+/i.test(line)) seen.add(line)
  }
  const lines = text.split(/\r?\n/)
  // A build or device log usually ends with the line that failed; only reading its head is how a real
  // failure becomes a miss. Read both ends when the block is longer than the window, and try a line that
  // names a failure before an ordinary line from the beginning of the log.
  const picked = lines.length <= max * 2 ? lines : [...lines.slice(0, max), ...lines.slice(-max)]
  for (const raw of picked) {
    let line = raw.trim()
    line = line.replace(/^[>\s]+/, '')
    line = line.replace(/^\[(?:ERROR|WARN|INFO|DEBUG|FATAL|E|W|I|D)\]\s*/i, '')
    line = line.replace(/^[A-Z]\/[^:]+:\s*/, '')
    line = line.replace(/^\d{4}-\d{2}-\d{2}[T ][0-9:.+-]+\s+/, '')
    add(line)
  }
  const failure = /\b(?:assert\w*|error|exception|panic|fatal|failed|failure)\b|错误|异常|失败/i
  return [...seen].sort((a, b) => Number(failure.test(b)) - Number(failure.test(a)))
}

/**
 * The line a miss should keep: the failure line when the log names one, otherwise the longest useful line.
 *
 * A miss becomes a draft entry, so its sample must be the sentence that has to be filled in, not the first
 * line of the log.
 */
export function missLine(text: string): string {
  const lines = logCandidates(text, 200)
  // A summary line names counts, not a fault: skip "Tests:" and lines carrying both failed and passed counts.
  const summary = (line: string): boolean =>
    /^Tests?:\s/i.test(line) || (/\b\d+\s+failed\b/i.test(line) && /\b\d+\s+passed\b/i.test(line))
  const strong = /\b(?:assert\w*|error|exception|panic|fatal)\b|错误|异常/i
  const weak = /\b(?:failed|failure)\b|失败/i
  const usable = lines.filter((line) => !summary(line))
  return (
    usable.find((line) => strong.test(line)) ??
    usable.find((line) => weak.test(line)) ??
    usable.sort((a, b) => b.length - a.length)[0] ??
    lines[0] ??
    text
  )
}

/** Keep an oversized pasted block inside the transport limit, preferring the line that names the failure. */
export function clipForLookup(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_LOOKUP_TEXT) return { text, truncated: false }
  const line = missLine(text)
  if (line.length <= MAX_LOOKUP_TEXT) return { text: line, truncated: true }
  return { text: text.slice(-MAX_LOOKUP_TEXT), truncated: true }
}

/**
 * The cold-start reply. Its job is to get the next entry written, not to keep being asked: the book has too
 * few confirmed fixes for a guess to be worth anything, and every cold question costs a round either way.
 *
 * So it says three things and stops: the count as `have`/`need` (a number the caller can act on), what a
 * filing has to carry — `error`, `cause`, `solution`, `tags`, because a proposed row without labels cannot be
 * confirmed later — and that a filing waits for the user, so the number will not move on its own. It does not
 * repeat "do not ask again": `doNotRetry` says that as a field, and the note is paid on every cold miss.
 * @param have - confirmed fixes the book holds now.
 * @param need - how many it takes for guesses to be useful.
 */
export function warmingNote(have: number, need: number): string {
  return (
    `book is warming up: ${have}/${need} confirmed. file fixes with faultbook_propose (error, cause, solution, tags); ` +
    'a row without labels cannot be confirmed. a filing waits for the user before it counts.'
  )
}

/** The repeat of a cold question in the same session: one line, and the number still moves. */
export function stillWarmingNote(have: number, need: number): string {
  const short = Math.max(0, need - have)
  return `still warming: ${have}/${need}, ${short} more needed; file a fix instead of asking again`
}

/** The session id a tool call runs in, if the host exposes one. */
export function sessionIdOf(exec: unknown): string {
  const session = (exec as { agent?: { session?: { header?: { id?: unknown }; id?: unknown } } } | null)?.agent?.session
  const id = session?.header?.id ?? session?.id
  return typeof id === 'string' ? id.trim() : ''
}

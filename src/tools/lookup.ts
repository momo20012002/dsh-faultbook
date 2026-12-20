import { basename } from 'node:path'
import type { Attribution } from '../db/schema.ts'
import type { SearchHit } from '../db/search.ts'
import { parseSolution } from '../db/solution.ts'
import { MAX_REQUIRED_WORDS, MAX_REQUIRED_WORD } from '../domain/limits.ts'
import type { DatabaseSyncLike } from '../db/schema.ts'
import { storeFor, missLogEnabled, missLogFailureOf, databaseFile } from '../book/store.ts'

import { countMisses, listMisses } from '../db/miss.ts'
import { bookCounts } from '../db/stats.ts'
import { countPending, pendingRows } from '../db/pending.ts'
import { searchBook, listBook } from '../db/search.ts'
import { getAttribution } from '../db/entries.ts'
import { tagCounts } from '../db/tags.ts'
import type { ToolDef } from '../contracts/ctx.ts'
import { jsonOutput } from '../contracts/output.ts'
import { MAX_TAG_FILTERS, MAX_LOOKUP_TEXT } from '../domain/limits.ts'
import { answerLookup } from '../app/lookup.ts'
import { forModel, scoreOf, sessionIdOf, isoSeconds, clip, clipForLookup } from '../app/answers.ts'
import { withErrorCode } from './envelope.ts'

export { answerLookup } from '../app/lookup.ts'
export { forModel, scoreOf, PROPOSED_NOTE, MISS_NOTE } from '../app/answers.ts'

export const MISS_LOG_BROKEN_NOTE =
  'keeping the miss log failed just now, so this list is missing questions that were asked and could not be answered: the book is not recording misses until a write succeeds'

export const MISS_LOG_OFF_NOTE =
  'the miss log is off, so this empty list is not "nothing is missing": nothing has been recorded. Turn it on in the panel (记录查询) to start keeping the questions the book cannot answer'

function readStatus(input: Record<string, unknown>, db: DatabaseSyncLike, exec: unknown) {
  const extra = ['lines', 'query', 'id', 'ids', 'limit', 'offset', 'compact', 'tags', 'mustContain'].filter(
    (key) => input[key] !== undefined,
  )
  if (extra.length > 0) return { ok: false, error: `stats 不接受 ${extra.join('/')}` }
  const counts = bookCounts(db)
  // No sentence here, on purpose: `misses: 0` in a block of counts is glanced at, not acted on. The moment that
  // needs a sentence is when someone reads the list itself and finds it empty.
  return {
    ok: true,
    status: { db: basename(databaseFile(exec)), ...counts },
  }
}

function readTagVocabulary(input: Record<string, unknown>, db: DatabaseSyncLike) {
  const extra = ['lines', 'query', 'id', 'ids', 'offset', 'compact', 'tags', 'mustContain'].filter(
    (key) => input[key] !== undefined,
  )
  if (extra.length > 0) return { ok: false, error: `tags 不接受 ${extra.join('/')}` }
  // The whole vocabulary by default, because a vocabulary that is half-visible is worse than none: the caller's
  // only reason to read this list is to reuse a spelling, and seventy-eight labels it cannot see send it back to
  // guessing -- which is how `语言:ArkTS` and `ArkTS` came to sit in the same book. A page of twenty was the wrong
  // shape for this read: labels are a bounded vocabulary (98 here), not a list that grows with the book, and
  // `more: 78` says something is hidden without saying what, which costs a round and answers nothing.
  //
  // A cap still exists for a book that grows one label per row, and it has to sit far above any real vocabulary:
  // the ceiling answers "everything" rather than silently cutting. Two hundred was chosen when the book held
  // fifty-five labels and a cap of fifty made `more` never reach zero; it is not a page size, it is a guard.
  const rows = tagCounts(db)
  const asked = input?.limit === undefined ? rows.length : Number(input.limit) || rows.length
  const size = Math.min(200, Math.max(1, asked))
  return {
    ok: true,
    tags: rows.slice(0, size),
    distinct: rows.length,
    more: Math.max(0, rows.length - size),
  }
}

function readEntry(input: Record<string, unknown>, db: DatabaseSyncLike) {
  if (input?.offset !== undefined || input?.limit !== undefined)
    return { ok: false, error: 'entry 不接受 offset/limit' }
  if (
    input?.lines !== undefined ||
    input?.query !== undefined ||
    input?.tags !== undefined ||
    input?.mustContain !== undefined
  )
    return { ok: false, error: 'entry 不接受 lines/query/tags/mustContain' }
  if (input?.id !== undefined && input?.ids !== undefined) return { ok: false, error: 'entry 的 id 和 ids 只能给一个' }
  const many = input?.ids !== undefined
  const ids = many ? (Array.isArray(input.ids) ? input.ids.map((value) => Number(value)) : []) : [Number(input?.id)]
  if (ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id <= 0))
    return { ok: false, error: 'entry 需要整数 id 或 ids' }
  if (ids.length > 10) return { ok: false, error: 'entry 一次最多 10 个 id' }
  const conn = db
  // `entry` is the read that exists to show the working: what proves the fix, where it came from, what
  // is still waiting on it. So it is full by default -- the opposite of a lookup hit, which is narrow
  // unless asked. Reading it narrow has to be asked for by name, and then it drops exactly the three
  // fields `forModel` drops, so one switch means one thing in both places.
  //
  // Until this change `entry` spread `forModel(entry, compact)` and then re-added `source`/`evidence`/
  // `proposal`/`state`/`kind` unconditionally: `compact: false` was accepted, silently ignored, and
  // the same row came back byte for byte (809 = 809 on the real book). A switch that does nothing is
  // worse than no switch -- the caller believes it asked for something.
  const full = input?.compact !== true
  // No `kind` here: the four states it spelled out are already derivable from what the answer carries --
  // `state: 0` with solution is a proposal, without solution a draft, and `state: 1` with a non-empty
  // `proposal` is a row taking in solution. A word for what two fields already say is one more thing to keep
  // in step. The waiting list keeps its own `kind` because `filled` (a draft written out of the miss
  // list) cannot be inferred from `state` and `solution` alone.
  const view = (entry: Attribution): Record<string, unknown> => {
    return {
      ...forModel(entry, !full),
      state: entry.state,
      ...(full
        ? {
            source: entry.source,
            evidence: entry.evidence,
            proposal: entry.proposal,
            // Every kind of change waits on a child row; a reader that saw only `proposal` would believe a row
            // had nothing waiting when a wording, a cause, a source or a removal was. All of them are emitted,
            // because a caller that filed one has to be able to read back what it filed.
            pendingWording: entry.pendingWording,
            pendingTags: entry.pendingTags,
            pendingCause: entry.pendingCause,
            pendingEvidence: entry.pendingEvidence,
            pendingDelete: entry.pendingDelete,
          }
        : {}),
    }
  }
  const rows = ids.map((id) => ({ id, entry: getAttribution(conn, id) }))
  const missing = rows.find(({ entry }) => entry === null)
  if (missing) return { ok: false, error: `id ${missing.id} 不在本工作区的手册里` }
  if (!many) return { ok: true, answer: view(rows[0].entry as Attribution) }
  return { ok: true, answers: rows.map(({ entry }) => view(entry as Attribution)) }
}

function readMisses(input: Record<string, unknown>, db: DatabaseSyncLike, limit: number, offset: number) {
  if (input?.id !== undefined || input?.ids !== undefined) return { ok: false, error: 'id/ids 只用于 entry' }
  if (
    input?.lines !== undefined ||
    input?.query !== undefined ||
    input?.tags !== undefined ||
    input?.mustContain !== undefined
  )
    return { ok: false, error: 'missed 不接受 lines/query/tags/mustContain' }
  const rows = listMisses(db, limit + offset).slice(offset, offset + limit)
  // The list answering "what is missing" can be empty for three different reasons, and only one of them means
  // nothing was missed. A broken writer is said first and whatever the list holds: the rows on screen may predate
  // the break, so "empty" is not the only shape a broken log takes. Then the switch, which is why an empty list is
  // not a clean bill either -- and only while it is empty, because rows in it say it is recording.
  const broken = missLogFailureOf() !== null
  const off = !broken && rows.length === 0 && !missLogEnabled(db)
  return {
    ok: true,
    misses: rows.map((row) => ({
      key: row.key,
      asked: row.asked,
      count: row.count,
      // The table keeps the time; the tool dropped it, so a gap from today and one from a month ago read
      // the same. A caller deciding what to fill in needs to know which is new.
      ...(row.lastAt > 0 ? { lastAt: isoSeconds(row.lastAt) } : {}),
    })),
    ...(broken ? { note: MISS_LOG_BROKEN_NOTE } : off ? { note: MISS_LOG_OFF_NOTE } : {}),
    total: countMisses(db),
  }
}

function readPending(
  input: Record<string, unknown>,
  db: DatabaseSyncLike,
  limit: number,
  offset: number,
  compact: boolean,
) {
  if (input?.id !== undefined || input?.ids !== undefined) return { ok: false, error: 'id/ids 只用于 entry' }
  if (
    input?.lines !== undefined ||
    input?.query !== undefined ||
    input?.tags !== undefined ||
    input?.mustContain !== undefined
  )
    return { ok: false, error: 'pending 不接受 lines/query/tags/mustContain' }
  const total = countPending(db)
  const rows = pendingRows(db, limit, offset)
  return {
    ok: true,
    total,
    pending: rows.map((row) => {
      const increment = row.pending_steps !== null
      const hasDeletion = row.pending_delete !== null && row.pending_delete !== undefined
      // A pure deletion is not a proposal to add steps: `solution` stays empty and the parent's own steps
      // travel in `base`/`baseSteps`/`baseTotal` only. Proposals (and filled drafts) keep their own solution.
      const solution = increment ? parseSolution(row.pending_steps) : hasDeletion ? [] : parseSolution(row.solution)
      const baseSteps = parseSolution(row.solution)
      const filledDraft = !increment && !hasDeletion && row.source === '未命中清单' && baseSteps.length > 0
      const kind = increment ? 'increment' : hasDeletion ? 'deletion' : filledDraft ? 'filled' : 'proposal'
      return {
        id: row.id,
        state: row.state,
        kind,
        error: row.error,
        cause: compact ? clip(row.cause, 200) : row.cause,
        // A second cause waiting for a person: the row still answers from the confirmed one, and this says what
        // else has been proposed, so a caller is not told the fix is settled when it is under review.
        ...(row.pending_cause !== null && row.pending_cause !== undefined
          ? { pendingCause: compact ? clip(row.pending_cause, 200) : row.pending_cause }
          : {}),
        ...(hasDeletion ? { pendingDelete: row.pending_delete } : {}),
        solution: compact ? solution.slice(0, 3) : solution,
        solutionTotal: solution.length,
        baseSteps: baseSteps.length,
        base: compact ? baseSteps.slice(0, 3) : baseSteps,
        baseTotal: baseSteps.length,
        adds: increment ? solution.length : 0,
        source: row.source,
        // How long this has waited is the reader's first question ("was this filed today?"), and the panel
        // shows it; the tool dropped it, so a proposal from today and one from a month ago read alike.
        ...(row.updated_at > 0 ? { updatedAt: isoSeconds(row.updated_at) } : {}),
      }
    }),
  }
}

function lookupDefinition(): ToolDef {
  return {
    name: 'faultbook_lookup',
    // A device number and a pasted log line take the same field; the query decides. One string is one answer,
    // several are one round trip. The raw wording is the identity: there is no canonical code to send.
    description:
      'Confirmed fixes. One question per call: send query with the pasted error or a sentence describing it. A whole pasted block is fine too -- it is split into candidate lines here, so there is no array to assemble. browse lists rows by words (max 10) or by tags alone; pending|missed|entry|stats|tags read records -- tags lists every label in use, to reuse when writing one. A hit carries the whole solution, the whole cause and its updatedAt; compact=false adds source/evidence. near|suggested are pointers: cause cut, causeDropped says how much, read the rest by id. note marks a long fix; pending[] unconfirmed. tags (a row must carry all; AND; only narrows) -- not evidence, so match still tells how the row was found; dropped only when they turn up nothing, and that answer says tagsIgnored. A bare code stays in them too. miss->propose. state: 0 waits, 1 answers, 2 is a change waiting beside its answer, 3 withdrawn (also in pending with a waiting child), 4 is a deletion waiting for approval.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: MAX_LOOKUP_TEXT,
          description: 'the pasted error, or one sentence describing it; a whole log block is fine',
        },
        limit: {
          type: 'integer',
          description:
            'browse/pending/missed: rows per page; tags: all unless set; a plain lookup: suggestions to keep (default 3, max 10)',
        },
        offset: { type: 'integer', description: 'rows to skip (browse/pending/missed)' },
        compact: {
          type: 'boolean',
          description: 'hit: source/evidence dropped unless false; entry: full unless true',
        },
        dryRun: {
          type: 'boolean',
          description: 'dry run: no miss logged, no hit counted',
        },
        since: {
          type: 'string',
          description: 'browse: rows edited at or after this UTC instant',
        },
        tags: {
          type: 'array',
          maxItems: MAX_TAG_FILTERS,
          items: { type: 'string', maxLength: 40 },
          description:
            'labels the row must carry; lookup falls back to whole book, browse stays strict and lists by tags',
        },
        id: { type: 'integer', description: 'row id for entry' },
        ids: {
          type: 'array',
          maxItems: 10,
          items: { type: 'integer' },
          description: 'ids for entry (max 10)',
        },
        mustContain: {
          type: 'array',
          maxItems: MAX_REQUIRED_WORDS,
          items: { type: 'string', maxLength: MAX_REQUIRED_WORD },
          description:
            "words that must all appear in a row's error wording; copy them from the raw error, not from a paraphrase. A reply that satisfies none names what is unmet instead of answering",
        },
        mode: {
          type: 'string',
          enum: ['browse', 'pending', 'entry', 'missed', 'stats', 'tags'],
          description: 'optional; omit => query answers; rest: browse, pending, missed, entry, stats, tags',
        },
      },
      required: [],
      additionalProperties: false,
    },
    output: jsonOutput(),
    async execute(
      input: {
        lines?: unknown
        query?: unknown
        limit?: unknown
        offset?: unknown
        compact?: unknown
        dryRun?: unknown
        since?: unknown
        tags?: unknown
        mode?: unknown
        id?: unknown
        ids?: unknown
        mustContain?: unknown
      } = {},
      exec: unknown,
    ) {
      // The mode is optional: an omitted one answers from `lines` or a single `query`, because both forms mean
      // "what is wrong". `browse` is a list and has to be asked for by name -- a lookup that guessed it for a
      // one-sentence question was how a working feature read as broken. There is no `lookup` mode: leaving it
      // out is what answers.
      const mode = String(input?.mode ?? '').trim()
      const db = storeFor(exec)
      const compact = input?.compact !== false
      // A question tried while looking for the right wording is not a gap in the book: the panel's own trial
      // read already had this switch, the tool did not, so every paraphrase a caller tried was filed as a
      // question nobody could answer. `dryRun` turns the write off; it means nothing for a read that writes
      // nothing, so it is refused there instead of being silently ignored.
      const dryRun = input?.dryRun === true
      if (dryRun && mode !== '') return { ok: false, error: 'dryRun 只用于 lookup' }
      // `since` filters a list, not a question: an older row is still the answer to a wording. Browse is where
      // "what changed after this release" belongs, and it is refused elsewhere instead of ignored.
      const sinceRaw = input?.since
      let since: number | undefined
      if (sinceRaw !== undefined) {
        const at = typeof sinceRaw === 'string' ? Date.parse(sinceRaw) : Number.NaN
        if (!Number.isFinite(at)) return { ok: false, error: 'since 需要可解析的时间，例如 2026-11-01T00:00:00Z' }
        if (mode !== 'browse') return { ok: false, error: 'since 只用于 browse' }
        since = Math.floor(at / 1000)
      }
      if (input?.tags !== undefined && !Array.isArray(input.tags)) return { ok: false, error: 'tags 必须是字符串数组' }
      const labels = (Array.isArray(input?.tags) ? input.tags : [])
        .map((label) =>
          String(label ?? '')
            .trim()
            .slice(0, 40),
        )
        .filter(Boolean)
      if (labels.length > MAX_TAG_FILTERS) return { ok: false, error: `tags 最多 ${MAX_TAG_FILTERS} 个标签` }
      const limit = Math.min(20, Math.max(1, Number(input?.limit) || 10))
      const offset = Math.max(0, Number(input?.offset) || 0)
      // A required word is checked as typed: the test is a plain substring, so a paraphrase is a miss by
      // design -- the caller copies the words out of the raw error. Two characters is the floor; one character
      // is a word nobody means (`的`, `了`), and it would match almost every row.
      if (input?.mustContain !== undefined && !Array.isArray(input.mustContain))
        return { ok: false, error: 'mustContain 必须是字符串数组' }
      const required = (Array.isArray(input?.mustContain) ? input.mustContain : [])
        .map((word) => String(word ?? '').trim())
        .filter(Boolean)
      if (required.length > MAX_REQUIRED_WORDS)
        return { ok: false, error: `mustContain 最多 ${MAX_REQUIRED_WORDS} 个词` }
      const tooShort = required.find((word) => [...word].length < 2)
      if (tooShort !== undefined) return { ok: false, error: `mustContain 里的词至少两个字：${tooShort}` }
      // Every named read is one entry in this table; an unknown name falls through to the browse branch below,
      // which names the accepted values. (browse and lookup are handled by the branches that follow.)
      const readers: Record<string, () => unknown> = {
        stats: () => readStatus(input, db, exec),
        tags: () => readTagVocabulary(input, db),
        entry: () => readEntry(input, db),
        missed: () => readMisses(input, db, limit, offset),
        pending: () => readPending(input, db, limit, offset, compact),
      }
      const reader = readers[mode]
      if (reader !== undefined) return reader()
      if (mode !== '') {
        if (mode !== 'browse')
          return {
            ok: false,
            error: `未知 mode: ${mode}。可用：browse、pending、missed、entry、stats、tags；问一句就用 query 或 lines，省略 mode`,
          }
        if (input?.id !== undefined || input?.ids !== undefined) return { ok: false, error: 'id/ids 只用于 entry' }
        // A list is not an answer: mustContain is the promise a hit makes, so it has nothing to check here.
        if (input?.mustContain !== undefined) return { ok: false, error: 'mustContain 只用于 lookup' }
        const terms = Array.isArray(input?.lines)
          ? input.lines.map((value) => String(value ?? '').trim()).filter(Boolean)
          : typeof input?.query === 'string' && input.query.trim()
            ? [input.query.trim()]
            : []
        // A list without a word is the whole book, which is not a question -- but a label turns it into a field
        // to read: "what is filed under this classification". That is the one list a caller can act on without
        // already carrying a word from the row, so `tags` alone is enough here (and stays strict, unlike lookup).
        if (terms.length === 0 && labels.length === 0)
          return {
            ok: false,
            // Two ways in, said as two sentences. The old one packed both into a single line with a parenthetical
            // in the middle and 或者 twice, so a caller had to read it twice to learn that `tags` alone works --
            // and this text exists to save the round it costs to be refused, not to spend another one.
            error: 'browse 至少给一样：关键词（lines 数组，或 query 一句），或者只给 tags 按标签列出该分类下的条目',
          }
        if (terms.length > 10) return { ok: false, error: 'browse 最多 10 个词' }
        // Read enough rows to count and order, not just this page: a per-page `LIMIT limit+offset`
        // makes `total` depend on the page size and leaves later pages unreachable. The book is small
        // (hundreds of rows); the reply still slices to the requested page below.
        const found =
          terms.length === 0 ? listBook(db, labels, 10000, since) : searchBook(db, terms, 10000, labels, since)
        // Rank by how many of the asked words a row carries, and keep that number inside: a list of rows is
        // ordered, and a percentage beside each row reads as a relevance score the caller can quote.
        const results = found.rows
          .map((row: SearchHit) => {
            const solution = parseSolution(row.solution)
            const entry = { error: row.error, cause: row.cause, solution: solution } as Attribution
            const shared = terms.filter((term) => scoreOf(term, entry) > 0).length
            return {
              row: {
                id: row.id,
                tags: row.tags,
                error: row.error,
                cause: compact ? clip(row.cause, 200) : row.cause,
                solution: compact ? solution.slice(0, 3) : solution,
                solutionTotal: solution.length,
                state: row.state,
                source: row.source ?? null,
                ...(row.updated_at > 0 ? { updatedAt: isoSeconds(row.updated_at) } : {}),
              },
              shared,
            }
          })
          .sort((a, b) => b.shared - a.shared)
          .slice(offset, offset + limit)
          .map(({ row }) => row)
        return {
          ok: true,
          match: 'browse',
          total: found.total,
          results,
        }
      }
      if (input?.offset !== undefined && Number(input.offset) > 0) {
        return { ok: false, error: 'offset 只用于 mode 查询' }
      }
      // `id`/`ids` read single rows, which is `entry`'s job. Ignoring them here answered "nothing asked"
      // to a call that had in fact named a row, sending the caller to look for a question it never lost.
      if (input?.id !== undefined || input?.ids !== undefined) {
        return { ok: false, error: 'id/ids 只用于 entry' }
      }
      // One question per call. A batch looked helpful and was not: the next thing to ask depends on what the
      // last answer said, so a caller never holds several unrelated failures at once. A pasted block still works
      // -- the chain splits it into candidate lines itself.
      const asked = typeof input?.query === 'string' ? input.query.trim() : ''
      if (asked === '') {
        return {
          ok: false,
          error: 'nothing asked: send query with the pasted error, or mode: browse|pending|missed|entry|stats|tags.',
        }
      }
      const clipped = clipForLookup(asked)
      const droppedChars = Math.max(0, asked.length - clipped.text.length)
      const truncated = droppedChars > 0
      const answered = answerLookup(db, clipped.text, {
        limit: Number(input?.limit) || undefined,
        compact: input?.compact !== false,
        near: true,
        // The narrowing the caller asked for goes with the question: labels and required words are part of
        // what was asked, not of how it is answered.
        ...(labels.length > 0 ? { tags: labels } : {}),
        ...(required.length > 0 ? { mustContain: required } : {}),
        // A dry run reads: it neither logs the question nor counts the answer.
        record: !dryRun,
        ...(dryRun ? { count: false } : {}),
        session: sessionIdOf(exec),
      })
      return {
        ok: true,
        ...answered,
        ...(truncated ? { truncated: true, truncatedChars: droppedChars } : {}),
      }
    },
  }
}

export function makeFaultbookLookup() {
  const tool = lookupDefinition()
  return {
    ...tool,
    async execute(input: Parameters<typeof tool.execute>[0], exec: unknown) {
      return withErrorCode(await tool.execute(input, exec))
    },
  }
}

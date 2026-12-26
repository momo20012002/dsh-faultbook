/**
 * 检索验收的尺子：所有数字都在 **tool 层** 读取。
 *
 * query 层的 `hit` 意思是"回来了一组候选"（fuzzy 也算）；tool 层的 `hit` 才是"调用方可以把它当答案"。
 * 产品承诺的是后者，所以这里只调用 `answerLookup`，从不拿 `queryAttribution` 的 hit 当误报。
 *
 * 测试专用：供 test/retrieval-*.test.ts 使用；不进打包产物。
 */
import { answerLookup } from '../src/app/lookup.ts'
import type { DatabaseSyncLike } from '../src/db/schema.ts'
import { estimateTokens } from '../src/domain/limits.ts'

export type How = 'answer' | 'guess' | 'miss'

/** Holdout / eval 使用的问题类型。 */
export interface Case {
  readonly q: string
  readonly want: string
  readonly how: How
  readonly note?: string
}

/** One case, measured the way the product is judged: by what the tool hands back. */
export interface Measured {
  readonly q: string
  readonly want: string
  readonly expected: string
  readonly how: How
  readonly hit: boolean
  readonly match: string | undefined
  readonly answers: string[]
  readonly suggested: string[]
  readonly near: number
  readonly tokens: number
  readonly top1: boolean
  readonly top3: boolean
  /** A guess case came back as an answer: the one thing the product never allows. */
  readonly semanticViolation: boolean
}

export interface TokenStats {
  readonly p50: number
  readonly p95: number
  readonly min: number
  readonly max: number
}

export interface Metrics {
  readonly total: number
  readonly misses: number
  readonly answerCases: number
  readonly guessCases: number
  readonly top1: number
  readonly top3: number
  readonly answerTop1: number
  readonly answerTop3: number
  readonly guessTop1: number
  readonly guessTop3: number
  /** Guess cases that came back with at least one candidate, first or not. */
  readonly guessWithSuggestion: number
  /** A miss case that the tool answered. Suggestions on a miss are counted separately, never here. */
  readonly falseHit: number
  /** A miss case that came back with candidates instead of an answer. Not a false hit. */
  readonly suggestedOnMiss: number
  /** A miss case that came back with nearby rows. Allowed by the miss contract. */
  readonly nearOnMiss: number
  /** Guess cases answered as hit:true, plus any hit whose match is fuzzy. Must stay 0. */
  readonly semanticViolations: number
  /** A tool hit whose match is fuzzy: query-layer fuzzy must never be relayed as an answer. Must stay 0. */
  readonly fuzzyHit: number
  readonly failures: {
    readonly top1: string[]
    readonly top3: string[]
    readonly falseHits: string[]
  }
  readonly tokens: TokenStats
  readonly answerTokens: { readonly p95: number; readonly max: number }
  readonly guessTokens: { readonly p95: number; readonly max: number }
  readonly cases: Measured[]
}

/** The same percentile the frozen holdout used: ceil(p * n) - 1, clamped to the last value. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]
}

function stats(values: readonly number[]): TokenStats {
  const sorted = values.slice().sort((a, b) => a - b)
  return { p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), min: sorted[0], max: sorted[sorted.length - 1] }
}

type Reply = {
  hit?: boolean
  match?: string
  answers?: Array<{ error?: unknown }>
  suggested?: Array<{ error?: unknown }>
  near?: unknown[]
}

/**
 * Measure one case set.
 *
 * @param dbFactory - a fresh, seeded table per case: one case's hits must not reorder the next one's
 *   candidates (the holdout has always worked this way).
 * @param cases - the fixture's cases.
 * @param byCode - fixture code → wording, because the packs still carry codes while the product answers
 *   with wording.
 */
export function measureHoldout(
  dbFactory: () => DatabaseSyncLike,
  cases: readonly Case[],
  byCode: ReadonlyMap<string, string>,
): Metrics {
  const measured: Measured[] = []
  const tokens: number[] = []
  const answerTokens: number[] = []
  const guessTokens: number[] = []

  for (const c of cases) {
    const db = dbFactory()
    const reply = answerLookup(db, c.q, { record: false, count: false }) as unknown as Reply
    const answers = Array.isArray(reply.answers) ? reply.answers.map((entry) => String(entry?.error ?? '')) : []
    const suggested = Array.isArray(reply.suggested) ? reply.suggested.map((entry) => String(entry?.error ?? '')) : []
    const expected = byCode.get(c.want) ?? c.want
    const hit = reply.hit === true
    const near = Array.isArray(reply.near) ? reply.near.length : 0
    const match = typeof reply.match === 'string' ? reply.match : undefined

    let top1 = false
    let top3 = false
    if (c.how === 'answer') {
      top1 = hit && answers[0] === expected
      top3 = hit && answers.slice(0, 3).includes(expected)
    } else if (c.how === 'guess') {
      top1 = !hit && suggested[0] === expected
      top3 = !hit && suggested.slice(0, 3).includes(expected)
    }

    const value = estimateTokens(JSON.stringify(reply))
    tokens.push(value)
    if (c.how === 'answer') answerTokens.push(value)
    if (c.how === 'guess') guessTokens.push(value)

    measured.push({
      q: c.q,
      want: c.want,
      expected,
      how: c.how,
      hit,
      match,
      answers,
      suggested,
      near,
      tokens: value,
      top1,
      top3,
      // The invariant B3 asks for: a guess is never an answer, and a fuzzy match is never a hit.
      semanticViolation: hit && (c.how === 'guess' || match === 'fuzzy'),
    })
  }

  const at = (how: How): Measured[] => measured.filter((c) => c.how === how)
  const answerCases = at('answer')
  const guessCases = at('guess')
  const missCases = at('miss')
  // Miss cases never enter top-1/top-3: a miss has no wanted row, only a false-hit question.
  const scored = measured.filter((c) => c.how !== 'miss')

  return {
    total: measured.length,
    misses: missCases.length,
    answerCases: answerCases.length,
    guessCases: guessCases.length,
    top1: answerCases.filter((c) => c.top1).length + guessCases.filter((c) => c.top1).length,
    top3: answerCases.filter((c) => c.top3).length + guessCases.filter((c) => c.top3).length,
    answerTop1: answerCases.filter((c) => c.top1).length,
    answerTop3: answerCases.filter((c) => c.top3).length,
    guessTop1: guessCases.filter((c) => c.top1).length,
    guessTop3: guessCases.filter((c) => c.top3).length,
    guessWithSuggestion: guessCases.filter((c) => c.suggested.length > 0).length,
    falseHit: missCases.filter((c) => c.hit).length,
    suggestedOnMiss: missCases.filter((c) => !c.hit && c.suggested.length > 0).length,
    nearOnMiss: missCases.filter((c) => !c.hit && c.near > 0).length,
    semanticViolations: measured.filter((c) => c.semanticViolation).length,
    fuzzyHit: measured.filter((c) => c.hit && c.match === 'fuzzy').length,
    failures: {
      top1: scored.filter((c) => !c.top1).map((c) => c.q),
      top3: scored.filter((c) => !c.top3).map((c) => c.q),
      falseHits: missCases.filter((c) => c.hit).map((c) => c.q),
    },
    tokens: stats(tokens),
    answerTokens: {
      p95: percentile(
        answerTokens.slice().sort((a, b) => a - b),
        0.95,
      ),
      max: answerTokens.length > 0 ? Math.max(...answerTokens) : 0,
    },
    guessTokens: {
      p95: percentile(
        guessTokens.slice().sort((a, b) => a - b),
        0.95,
      ),
      max: guessTokens.length > 0 ? Math.max(...guessTokens) : 0,
    },
    cases: measured,
  }
}

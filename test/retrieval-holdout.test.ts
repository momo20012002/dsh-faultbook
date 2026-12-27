/**
 * 检索 holdout：与 retrieval-eval 分开的一组验收问法。
 *
 * dev 集（retrieval-eval）用来调检索；这里用来验收。两边查询不重复，holdout 只跑一次并冻结
 * top-1 / top-3 / false-hit / token p50-p95，避免把调参结果当成真实命中率。这组只作回归集，新标注
 * 的验收集独立只跑一次，不拿它当调参集。
 *
 * 这组问法覆盖真实故障形态与症状改写：含原文命中、词面改写候选与库外无关问题。
 *
 * 门禁分两层，故意不合成一个 deepEqual：
 *
 *   quality gate      硬地板与上限，写死在测试里。任何一项跌破/超出即失败，并打印实际值。
 *   baseline snapshot 单调快照。只允许变好：旧失败修好可过，新失败红；改进只提示 "baseline stale"，
 *                     baseline 由单独的 fixture-only 提交更新。
 *
 * 数字口径一律是 tool 层 reply.hit：query 层的 fuzzy 只是候选，不是答案（见 scripts/retrieval-metrics.ts）。
 * 失败样例不许删：planned 0.2 用独立的 retrieval-failures fixture 把它们锁住（TODO）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openDatabase } from '../src/db/schema.ts'
import { loadSeed, type SeedPack } from './support/seed-loader.ts'
import { measureHoldout } from '../scripts/retrieval-metrics.ts'

// Keep the holdout hermetic: an enabled shared book in the real workspace must not change its numbers.
process.env.DSH_FAULTBOOK_SHARED_DIR = join(tmpdir(), `dsh-faultbook-holdout-shared-${process.pid}`)

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = ['seed'].map(
  (name) => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8')) as SeedPack,
)

interface Case {
  /** What a person or a device would actually paste. */
  readonly q: string
  /** The code of the row that should answer it; empty for a miss. */
  readonly want: string
  /** answer = the row is the answer; guess = a candidate; miss = nothing. */
  readonly how: 'answer' | 'guess' | 'miss'
}

interface Holdout {
  readonly version: number
  readonly revision: number
  readonly baseline: {
    readonly total: number
    readonly top1: number
    readonly top3: number
    readonly answerTop1: number
    readonly answerTop3: number
    readonly guessTop1: number
    readonly guessTop3: number
    readonly falseHit: number
    readonly tokens: { readonly p50: number; readonly p95: number; readonly min: number; readonly max: number }
  }
  readonly failures: {
    readonly top1: string[]
    readonly top3: string[]
    readonly falseHits: string[]
  }
  readonly cases: Case[]
}

const holdout = JSON.parse(readFileSync(join(here, 'fixtures', 'holdout.json'), 'utf8')) as Holdout

/** A table of its own per case: one case's hits must not reorder the next case's candidates. */
function table() {
  const db = openDatabase(':memory:')
  for (const pack of fixtures) loadSeed(db, pack)
  return db
}

/** The fixture carries codes; the product answers with wording. */
const byCode = new Map<string, string>()
for (const pack of fixtures) {
  for (const entry of pack.entries) {
    if (typeof entry.code === 'string' && entry.code) byCode.set(entry.code, entry.error)
  }
}

/**
 * The hard floor. These are product promises, not observations: they do not move when the pull request
 * changes. Raising them is a deliberate decision; lowering them is a regression.
 */
const GATE = {
  cases: 40,
  misses: 6,
  top1: 24,
  top3: 26,
  answerTop1: 20,
  answerTop3: 20,
  guessTop1: 4,
  guessTop3: 6,
  /** At least this many guess cases must come back with a candidate, first or not. */
  guessWithSuggestion: 6,
  falseHit: 0,
  /** A guess answered as hit:true, or any hit whose match is fuzzy. */
  semanticViolations: 0,
  /** A hit whose match is fuzzy: query-layer fuzzy must never be relayed as an answer. */
  fuzzyHit: 0,
  /**
   * Frozen at 0 (measured 0): a miss may carry `near`, but not `suggested`. Relaxing this needs its own
   * commit with its own reason, never a side effect of a retrieval change.
   */
  suggestedOnMiss: 0,
  /**
   * Regression ceiling, raised on purpose: a hit now returns every step whole (25% of the book has more than
   * three), and a second round costs more than the characters it saves. Measured after the change: p95 383,
   * max 699, p50 199. The number exists so a later change cannot quietly grow answers further, not to make
   * answers cheap.
   *
   * Raised 400 -> 450 with the distribution measured, not guessed (2026-11-21, user approved). The holdout has
   * 40 cases, so `p95` is the 38th by size, and the sizes there are not a smooth curve: 351 (p90), 400, then
   * 675 and 728. The ceiling was therefore one step away from a 275-token gap -- it fired on a note that added
   * ~30 tokens to one ordinary answer while p50 (209) and max (728) had not moved at all, and the fix was to
   * keep shaving wording until the number cleared. That is the wrong thing to optimise: 450 still sits inside
   * the gap, so an answer that really grew is caught exactly as before, while a sentence worth saying on a hit
   * no longer has to be paid for by deleting another one. `tokenMax` and `p50` stay where they are: those two
   * are what says "answers got bigger", and neither moved.
   */
  tokenP95: 450,
  /**
   * Same decision as tokenP95: the measured maximum plus a margin. Raised once more (720 -> 760) when a long
   * fix started saying so in its own answer: the note adds ~39 tokens to exactly the answer that was already
   * the largest, measured max 738. p95 stayed at 383.
   *
   * Raised again (760 -> 780) for `matched`: a hit that is not verbatim now names up to three of the words it
   * shares, which lands on the widest such answer, measured max 762. p95 moves 383 -> 395 against its own 400
   * ceiling — the words are the caller's own, so they are the cheapest verification the reply can offer.
   */
  tokenMax: 780,
  /** The frozen baseline this gate was calibrated on, used in failure messages only. */
  baselineP95: 288,
  baselineMax: 416,
} as const

test('retrieval holdout: the quality gate holds', (t) => {
  assert.equal(holdout.version, 1, 'bump the version when the holdout changes, never edit a frozen one in place')
  assert.equal(holdout.revision, 3, 'revision 3 records the word-splitting upgrade: symptom paraphrases answer')
  assert.ok(
    holdout.cases.length >= 30 && holdout.cases.length <= 50,
    'the holdout should stay 30-50 cases: enough to measure, small enough to label by hand',
  )

  const m = measureHoldout(table, holdout.cases, byCode)
  const scored = m.total - m.misses

  // Counts the gate is calibrated on.
  assert.equal(m.total, GATE.cases, `holdout cases ${m.total} != ${GATE.cases}`)
  assert.equal(m.misses, GATE.misses, `miss cases ${m.misses} != ${GATE.misses}`)

  // Quality floors: any number below the floor is a regression.
  assert.ok(m.top1 >= GATE.top1, `top-1 ${m.top1}/${scored} < ${GATE.top1}`)
  assert.ok(m.top3 >= GATE.top3, `top-3 ${m.top3}/${scored} < ${GATE.top3}`)
  assert.ok(m.answerTop1 >= GATE.answerTop1, `answer top-1 ${m.answerTop1}/${m.answerCases} < ${GATE.answerTop1}`)
  assert.ok(m.answerTop3 >= GATE.answerTop3, `answer top-3 ${m.answerTop3}/${m.answerCases} < ${GATE.answerTop3}`)
  assert.ok(m.guessTop1 >= GATE.guessTop1, `guess top-1 ${m.guessTop1}/${m.guessCases} < ${GATE.guessTop1}`)
  assert.ok(m.guessTop3 >= GATE.guessTop3, `guess top-3 ${m.guessTop3}/${m.guessCases} < ${GATE.guessTop3}`)
  assert.ok(
    m.guessWithSuggestion >= GATE.guessWithSuggestion,
    `guess-with-candidate ${m.guessWithSuggestion}/${m.guessCases} < ${GATE.guessWithSuggestion}`,
  )

  // A false hit is an answer to a question the book cannot answer; a suggestion is not one.
  assert.equal(m.falseHit, GATE.falseHit, `false-hit ${m.falseHit}/${m.misses} != ${GATE.falseHit}`)
  assert.equal(
    m.semanticViolations,
    GATE.semanticViolations,
    `a guess (or a fuzzy row) came back as an answer: ${m.cases
      .filter((c) => c.semanticViolation)
      .map((c) => c.q)
      .join(' / ')}`,
  )
  assert.equal(m.fuzzyHit, GATE.fuzzyHit, `fuzzy result relayed as a hit: ${m.fuzzyHit} != ${GATE.fuzzyHit}`)
  assert.equal(
    m.suggestedOnMiss,
    GATE.suggestedOnMiss,
    `suggested on ${m.suggestedOnMiss}/${m.misses} miss cases != ${GATE.suggestedOnMiss}`,
  )

  // Candidate expansion must not make a lookup cost what a batch costs.
  assert.ok(
    m.tokens.p95 <= GATE.tokenP95,
    `token p95 ${m.tokens.p95} > ${GATE.tokenP95} (baseline ${GATE.baselineP95}; p50 ${m.tokens.p50}, max ${m.tokens.max})`,
  )
  assert.ok(
    m.tokens.max <= GATE.tokenMax,
    `token max ${m.tokens.max} > ${GATE.tokenMax} (baseline ${GATE.baselineMax}; p50 ${m.tokens.p50}, p95 ${m.tokens.p95})`,
  )

  t.diagnostic(
    `holdout v${holdout.version} · top-1 ${m.top1}/${scored} · top-3 ${m.top3}/${scored}` +
      ` · answer ${m.answerTop1}/${m.answerCases} · guess ${m.guessTop1}/${m.guessCases}` +
      ` · guess-with-candidate ${m.guessWithSuggestion}/${m.guessCases}` +
      ` · false-hit ${m.falseHit}/${m.misses} · fuzzy-hit ${m.fuzzyHit} · suggested-on-miss ${m.suggestedOnMiss}` +
      ` · tokens p50 ${m.tokens.p50} / p95 ${m.tokens.p95} / max ${m.tokens.max}` +
      ` · answer p95 ${m.answerTokens.p95} · guess max ${m.guessTokens.max}`,
  )
  for (const q of m.failures.top1) t.diagnostic(`top-1 miss: ${q}`)
  for (const q of m.failures.falseHits) t.diagnostic(`false-hit: ${q}`)
})

test('retrieval holdout: the baseline only moves forward', (t) => {
  const m = measureHoldout(table, holdout.cases, byCode)
  const b = holdout.baseline

  // Counts and every quality dimension: a regression is anything that went down.
  const drops: string[] = []
  const compare = (name: string, now: number, frozen: number): void => {
    if (now < frozen) drops.push(`${name} ${frozen} -> ${now}`)
  }
  compare('top-1', m.top1, b.top1)
  compare('top-3', m.top3, b.top3)
  compare('answer top-1', m.answerTop1, b.answerTop1)
  compare('answer top-3', m.answerTop3, b.answerTop3)
  compare('guess top-1', m.guessTop1, b.guessTop1)
  compare('guess top-3', m.guessTop3, b.guessTop3)
  assert.deepEqual(drops, [], 'the holdout regressed: ' + drops.join(' / '))

  // The baseline itself must be a clean 0: the gate never accepts a false hit, not even as history.
  assert.equal(b.falseHit, 0, 'the frozen baseline records false hits; that is not a baseline to keep')
  assert.equal(m.falseHit, 0, `false-hit ${m.falseHit}/${m.misses} != 0`)

  // A case that used to lead must still lead. Counts can hide a swap (one fixed, one broken), the
  // per-case failure sets cannot: they may only shrink.
  const newTop1 = m.failures.top1.filter((q) => !holdout.failures.top1.includes(q))
  const newTop3 = m.failures.top3.filter((q) => !holdout.failures.top3.includes(q))
  assert.deepEqual(newTop1, [], 'a case that used to be top-1 is no longer: ' + newTop1.join(' / '))
  assert.deepEqual(newTop3, [], 'a case that used to be top-3 is no longer: ' + newTop3.join(' / '))
  assert.deepEqual(m.failures.falseHits, [], 'the frozen baseline must stay free of false hits')

  const stale =
    m.top1 !== b.top1 ||
    m.top3 !== b.top3 ||
    m.answerTop1 !== b.answerTop1 ||
    m.answerTop3 !== b.answerTop3 ||
    m.guessTop1 !== b.guessTop1 ||
    m.guessTop3 !== b.guessTop3 ||
    m.failures.top1.length !== holdout.failures.top1.length ||
    m.failures.top3.length !== holdout.failures.top3.length ||
    m.tokens.p50 !== b.tokens.p50 ||
    m.tokens.p95 !== b.tokens.p95 ||
    m.tokens.max !== b.tokens.max
  if (stale) {
    t.diagnostic(
      'baseline stale (the holdout improved): refresh it in its own fixture-only commit (planned 0.5 adds the update script)',
    )
  }
})

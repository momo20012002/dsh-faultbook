/**
 * 检索评测：把真实用过的查询与期望结果固化成一张版本化的表。
 *
 * 这个文件不是又一个功能测试，而是尺子。过去每一层检索（规则表、FTS、LIKE、四字窗、bigram、同义词）
 * 都是为一次真实 miss 打的补丁，但从没有一处能回答「现在到底准不准」。这里按三种问法各记一份：
 *
 *   answer  该被当成结论回的（code / exact / phrase / like），必须由 tool 以 hit:true 回；
 *   guess   只该给候选的（fuzzy），必须仍被工具降级成 hit:false + suggested；
 *   miss    不该命中的，tool 必须仍然 hit:false。
 *
 * 口径一律是 **tool 层** `reply.hit`（不是 `queryAttribution` 的 hit）：query 层的 fuzzy 只是候选，
 * 把它记成误报会逼着检索不敢给建议。miss 上出现的 suggested 单独记
 * `suggestedOnMiss`，不是误报。
 *
 * 评估集在 test/fixtures/dev.json，带着版本号与基线计数。
 * 改检索之前先跑 `npm run eval`，改完再看同一组数字，而不是凭手感。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openDatabase } from '../src/db/schema.ts'
import { loadSeed, type SeedPack } from './support/seed-loader.ts'
import { answerLookup } from '../src/app/lookup.ts'

// Hermetic like the holdout: a shared book enabled in the real workspace must not change these numbers.
process.env.DSH_FAULTBOOK_SHARED_DIR = join(tmpdir(), `dsh-faultbook-eval-shared-${process.pid}`)

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = ['seed'].map(
  (name) => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8')) as SeedPack,
)

interface Case {
  /** What a person or a device would actually paste. */
  readonly q: string
  /** The code that should come back. */
  readonly want: string
  /** answer = the expected row is the answer; guess = a candidate; miss = nothing. */
  readonly how: 'answer' | 'guess' | 'miss'
  /** Whether the wanted code must be first, or merely among the suggestions. */
  readonly first?: boolean
  /** A gap we know about: reported in the diagnostic, not failed. Remove the mark once fixed. */
  readonly known?: boolean
}

interface EvalSet {
  readonly version: number
  readonly baseline: {
    readonly answer: number
    readonly guess: number
    readonly guessFirst: number
    readonly miss: number
    readonly falsePositives: number
    /** Optional: a fixture written before the tool-layer switch may not carry it. */
    readonly suggestedOnMiss?: number
  }
  readonly cases: Case[]
}

const evalSet = JSON.parse(readFileSync(join(here, 'fixtures', 'dev.json'), 'utf8')) as EvalSet

/** A table of its own per case: one case's hits must not reorder the next case's candidates. */
function table() {
  const db = openDatabase(':memory:')
  for (const pack of fixtures) loadSeed(db, pack)
  return db
}

/** The fixture still carries codes; the product no longer does, so a case is scored by its wording. */
const byCode = new Map<string, string>()
for (const pack of fixtures) {
  for (const entry of pack.entries) {
    if (typeof entry.code === 'string' && entry.code) byCode.set(entry.code, entry.error)
  }
}

interface Reply {
  hit?: boolean
  match?: string
  answers?: Array<{ error?: string }>
  suggested?: Array<{ error?: string }>
}

test('retrieval eval: answers, guesses and misses stay on their side of the line', (t) => {
  assert.equal(evalSet.version, 1, 'update the fixture and its baseline together when bumping the version')
  assert.ok(evalSet.cases.length >= 50, 'the eval set should not quietly shrink')

  const failures: string[] = []
  let answers = 0
  let guesses = 0
  let guessFirst = 0
  let misses = 0
  let falsePositives = 0
  let suggestedOnMiss = 0
  let semanticViolations = 0
  const open: string[] = []

  for (const c of evalSet.cases) {
    const db = table()
    const asked = byCode.get(c.q) ?? c.q
    const want = byCode.get(c.want) ?? c.want
    // One query per case, judged only by what the tool hands the caller.
    const reply = answerLookup(db, asked, { record: false, count: false }) as unknown as Reply
    const got = (reply.answers ?? []).map((entry) => String(entry?.error ?? ''))
    const suggested = (reply.suggested ?? []).map((entry) => String(entry?.error ?? ''))
    const label = `${c.how} ${JSON.stringify(asked)}`

    if (c.how === 'miss') {
      // The product promise: a miss is not an answer. A suggestion is allowed and counted beside it.
      if (reply.hit === true) {
        falsePositives += 1
        failures.push(`${label}: expected a miss, got ${reply.match ?? 'hit'} → ${got.join(',')}`)
      } else {
        misses += 1
        if (suggested.length > 0) suggestedOnMiss += 1
      }
      continue
    }

    if (c.how === 'answer') {
      if (reply.hit !== true) {
        failures.push(`${label}: expected ${want}, got nothing`)
        continue
      }
      if (!got.includes(want)) {
        failures.push(`${label}: expected ${want}, got ${reply.match ?? 'hit'} → ${got.join(',')}`)
        continue
      }
      if (c.first !== false && got[0] !== want) {
        failures.push(`${label}: the wanted row must lead, got ${got[0]}`)
        continue
      }
      answers += 1
      continue
    }

    // guess: the row may be found, but the tool must offer it, never answer with it.
    if (reply.hit !== false) {
      semanticViolations += 1
      failures.push(`${label}: a candidate must come back as hit:false + suggested`)
      continue
    }
    if (suggested.length === 0) {
      failures.push(`${label}: expected ${want}, got nothing`)
      continue
    }
    guesses += 1
    if (suggested[0] === want) guessFirst += 1
    else if (c.known === true) open.push(`${JSON.stringify(asked)} → ${suggested[0] ?? '-'}`)
  }

  const result = { answer: answers, guess: guesses, guessFirst, miss: misses, falsePositives }
  t.diagnostic(
    `v${evalSet.version} · answer ${answers}/${evalSet.cases.filter((c) => c.how === 'answer').length}` +
      ` · guess ${guesses}/${evalSet.cases.filter((c) => c.how === 'guess').length}（首条 ${guessFirst}）` +
      ` · miss ${misses}/${evalSet.cases.filter((c) => c.how === 'miss').length}（误报 ${falsePositives}）` +
      ` · suggested-on-miss ${suggestedOnMiss}` +
      (open.length > 0 ? ` · 已知缺口 ${open.length}: ${open.join(' / ')}` : ''),
  )

  assert.deepEqual(failures, [])
  // `suggestedOnMiss` is asserted on its own line below, and lives in the same object: compared whole here it
  // would make the two checks disagree the first time the number is not zero.
  const counts: Record<string, number> = { ...evalSet.baseline }
  delete counts.suggestedOnMiss
  assert.deepEqual(result, counts)
  // New metric, so an old fixture without the field still reads as 0 until its own baseline commit adds it.
  assert.equal(
    suggestedOnMiss,
    evalSet.baseline.suggestedOnMiss ?? 0,
    `suggested-on-miss ${suggestedOnMiss} != ${evalSet.baseline.suggestedOnMiss ?? 0}`,
  )
  assert.equal(semanticViolations, 0, 'a guess came back as an answer; the tool contract is broken')
})

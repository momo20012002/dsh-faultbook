/**
 * 失败分析集：holdout 的 10 条 top-1 失败，单独锁在一张表里。
 *
 * 它回答的问题不是"现在准不准"（那是 holdout 的事），而是"上一批缺口修到哪了"：
 *
 *   - 只验收，不调参：这里不设通过线，只报告 fixed 进度；检索改动以 holdout/对抗集为准。
 *   - 失败样例不许删：条数与内容锁在本文件的 FROZEN 列表里；holdout 的 failures.top1 必须始终是
 *     本文件 q 的子集（漏一条新失败会红）。
 *   - 修好一条后保留在这里（它会变成 fixed），不从这里删除；这样"曾经失败过"这件事不会消失。
 *
 * 数据来源：test/fixtures/failures.json。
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

// Hermetic like the holdout: a shared book enabled in the real workspace must not change the report.
process.env.DSH_FAULTBOOK_SHARED_DIR = join(tmpdir(), `dsh-faultbook-failures-shared-${process.pid}`)

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = ['seed'].map(
  (name) => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8')) as SeedPack,
)

interface Case {
  readonly q: string
  readonly want: string
  readonly how: 'answer' | 'guess' | 'miss'
  /** Which retrieval layer the gap points at: shape / contained / code / suggest. */
  readonly rootCause: 'shape' | 'contained' | 'code' | 'suggest'
}

interface FailureSet {
  readonly version: number
  readonly cases: Case[]
}

interface HoldoutCase {
  readonly q: string
  readonly want: string
  readonly how: 'answer' | 'guess' | 'miss'
}

interface Holdout {
  readonly version: number
  readonly failures: {
    readonly top1: string[]
    readonly top3: string[]
    readonly falseHits: string[]
  }
  readonly cases: HoldoutCase[]
}

const failureSet = JSON.parse(readFileSync(join(here, 'fixtures', 'failures.json'), 'utf8')) as FailureSet
const holdout = JSON.parse(readFileSync(join(here, 'fixtures', 'holdout.json'), 'utf8')) as Holdout

/**
 * The lock. Editing the fixture without editing this list fails; so does deleting a run of failures.
 * New failures are added here on purpose, in the same commit that explains them.
 */
const FROZEN = [
  "Cannot read properties of undefined (reading 'type')",
  'esbuild 产物搜不到中文',
  '重建 lib/client.js 后宿主仍服务旧 bundle',
  '同一个参数读两次，第二次还是原始值',
  '跑测试前忘了先 npm run build，测的是旧代码',
  "error: ENOENT: no such file or directory, mkdtemp 'undefined\\temp\\tmp-check-XXXXXX'",
  "SyntaxError: ',' expected. (125:61)\nerror TS1005: ',' expected",
  'React 报错 300',
  '安装器一直卡住超时',
  'git log 按路径筛选没有输出',
]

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

test('the failure set is frozen: ten samples, seven answers and three guesses', () => {
  assert.equal(failureSet.version, 1, 'bump the version when the analysis set changes')
  assert.deepEqual(
    failureSet.cases.map((c) => c.q),
    FROZEN,
    'the failure samples may not be reordered, renamed or deleted',
  )
  assert.equal(failureSet.cases.length, 10)
  // Three symptom paraphrases (async exception, camera permission, jscrash stack) moved from guess to answer
  // when the word layer started answering them; the samples themselves stay frozen.
  assert.equal(failureSet.cases.filter((c) => c.how === 'answer').length, 7)
  assert.equal(failureSet.cases.filter((c) => c.how === 'guess').length, 3)
  assert.equal(new Set(failureSet.cases.map((c) => c.q)).size, 10, 'duplicate failure sample')
  for (const c of failureSet.cases) {
    assert.ok(
      ['shape', 'contained', 'code', 'suggest'].includes(c.rootCause),
      `unknown root cause for ${JSON.stringify(c.q)}: ${c.rootCause}`,
    )
    assert.ok(byCode.has(c.want), `unknown expected code for ${JSON.stringify(c.q)}: ${c.want}`)
  }
})

test('the failure set stays in sync with the frozen holdout', () => {
  const tracked = new Set(failureSet.cases.map((c) => c.q))

  // Every current top-1 failure must be tracked here; a new failure without an entry is a silent gap.
  for (const q of holdout.failures.top1) {
    assert.ok(tracked.has(q), `holdout failure is not tracked in the analysis set: ${q}`)
  }

  // And every tracked sample must still exist in the holdout: fixing it may remove it from failures.top1,
  // deleting it from the holdout is not allowed.
  for (const c of failureSet.cases) {
    const source = holdout.cases.find((entry) => entry.q === c.q)
    assert.ok(source, `failure sample is no longer in the holdout: ${JSON.stringify(c.q)}`)
    assert.equal(source.want, c.want, `expected code drifted for ${JSON.stringify(c.q)}`)
    assert.equal(source.how, c.how, `expected how drifted for ${JSON.stringify(c.q)}`)
  }
})

test('the failure set reports progress without tuning retrieval', (t) => {
  const m = measureHoldout(table, failureSet.cases, byCode)
  const fixed = m.cases.filter((c) => c.top1).length
  const fixedAnswers = m.cases.filter((c) => c.how === 'answer' && c.top1).length
  const fixedGuesses = m.cases.filter((c) => c.how === 'guess' && c.top1).length

  t.diagnostic(
    `failure analysis: fixed ${fixed}/${m.total} (${fixedAnswers}/${m.answerCases} answer, ` +
      `${fixedGuesses}/${m.guessCases} guess) · still open ${m.failures.top1.length}`,
  )
  for (const measured of m.cases) {
    const cause = failureSet.cases.find((c) => c.q === measured.q)?.rootCause ?? '?'
    t.diagnostic(`${measured.top1 ? 'fixed' : 'open '} [${cause}] ${measured.q}`)
  }

  // No pass line here on purpose: a failure set reports where the gaps are; it is not a tuning target.
  assert.equal(m.total, 10)
  assert.equal(m.misses, 0, 'the failure set must not contain miss cases')
})

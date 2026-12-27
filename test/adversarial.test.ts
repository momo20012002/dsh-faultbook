/**
 * 对抗集：40 条"共有关键词但答案错"的问法，全部期望 hit=false。
 *
 * 它守的不是 top-1，而是误命中：40 条问法都与 DSH 语料里的条目共有部分措辞或数字，
 * 但正确行为是不当作答案（可以给 suggested/near）。
 *
 * 判定口径是 tool 层 answerLookup 的 hit：一个 miss 给候选/近邻都不算误报。
 *
 * openFalseHits 是过渡名单，不是豁免：
 *   - 它必须是当前实际误报的超集——出现名单外的误报，红；
 *   - 它只许减不许增——ADOPTION_OPEN 是初始的 6 条，新增第 7 条要改测试常量，必须单独提交并写理由；
 *   - 修好一条后从 fixture 删除（fixture-only 提交），只在诊断里提示"resolved"。
 * 名单清空后，本集就是绝对的 0 误报门禁。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { answerLookup } from '../src/app/lookup.ts'
import { openDatabase } from '../src/db/schema.ts'
import { loadSeed, type SeedPack } from './support/seed-loader.ts'

// Hermetic like the holdout: a shared book enabled in the real workspace must not change the result.
process.env.DSH_FAULTBOOK_SHARED_DIR = join(tmpdir(), `dsh-faultbook-adversarial-shared-${process.pid}`)

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = ['seed'].map(
  (name) => JSON.parse(readFileSync(join(here, 'fixtures', `${name}.json`), 'utf8')) as SeedPack,
)

type RootCause = 'shape' | 'contained' | 'code' | 'suggest' | 'numeric'

interface Case {
  /** What a person or a device would actually paste. */
  readonly q: string
  /** Always empty: an adversarial sample must never be answered. */
  readonly want: string
  /** Which retrieval layer this case guards. */
  readonly rootCause: RootCause
  /** Why the expected behaviour is "nothing". */
  readonly why: string
}

interface OpenFalseHit {
  readonly q: string
  readonly cause: RootCause
  readonly why: string
}

interface AdversarialSet {
  readonly version: number
  /** Transitional allowance: known false hits at adoption, may only shrink. */
  readonly openFalseHits: OpenFalseHit[]
  readonly cases: Case[]
}

interface Reply {
  hit?: boolean
  match?: string
  entries?: Array<{ error?: string }>
  suggested?: Array<{ error?: string }>
  near?: unknown[]
}

const set = JSON.parse(readFileSync(join(here, 'fixtures', 'adversarial.json'), 'utf8')) as AdversarialSet

/** The six false hits the set was adopted with. Adding a new one needs an explicit test edit. */
const ADOPTION_OPEN: string[] = []

const ROOT_CAUSES: RootCause[] = ['shape', 'contained', 'code', 'suggest', 'numeric']

/** A table of its own per case: one case's hits must not reorder the next case's candidates. */
function table() {
  const db = openDatabase(':memory:')
  for (const pack of fixtures) loadSeed(db, pack)
  return db
}

function answer(asked: string): Reply {
  return answerLookup(table(), asked, { record: false, count: false }) as unknown as Reply
}

test('the adversarial set is complete: forty samples across five root causes', () => {
  assert.equal(set.version, 5, 'bump the version when the adversarial set changes')
  assert.equal(set.cases.length, 40, 'the adversarial set is fixed at 40 samples')
  assert.equal(new Set(set.cases.map((c) => c.q)).size, 40, 'duplicate adversarial sample')

  const expected: Record<RootCause, number> = { shape: 4, contained: 12, code: 19, suggest: 3, numeric: 2 }
  for (const root of ROOT_CAUSES) {
    assert.equal(
      set.cases.filter((c) => c.rootCause === root).length,
      expected[root],
      `root cause ${root} must keep ${expected[root]} samples`,
    )
  }

  for (const c of set.cases) {
    assert.equal(c.want, '', `${JSON.stringify(c.q)} must expect no answer`)
    assert.ok(ROOT_CAUSES.includes(c.rootCause), `unknown root cause for ${JSON.stringify(c.q)}`)
    assert.ok(c.why.trim().length > 0, `missing why for ${JSON.stringify(c.q)}`)
  }

  // The open list is a subset of the set, and may only shrink from the adoption list.
  const known = new Set(set.cases.map((c) => c.q))
  assert.equal(new Set(set.openFalseHits.map((o) => o.q)).size, set.openFalseHits.length, 'duplicate open entry')
  assert.ok(
    set.openFalseHits.length <= ADOPTION_OPEN.length,
    `openFalseHits may only shrink: ${set.openFalseHits.length} > ${ADOPTION_OPEN.length}`,
  )
  for (const open of set.openFalseHits) {
    assert.ok(known.has(open.q), `open false hit is not an adversarial sample: ${JSON.stringify(open.q)}`)
    assert.ok(
      ADOPTION_OPEN.includes(open.q),
      `a new false hit cannot be excused by the open list: ${JSON.stringify(open.q)}`,
    )
    assert.ok(ROOT_CAUSES.includes(open.cause), `unknown cause on open entry ${JSON.stringify(open.q)}`)
  }
})

test('every adversarial sample stays unanswered (the open list may only shrink)', (t) => {
  const measured = set.cases.map((c) => {
    const reply = answer(c.q)
    return {
      case: c,
      hit: reply.hit === true,
      match: reply.match ?? (reply.hit === true ? 'hit' : 'none'),
      top: reply.entries?.[0]?.error ?? reply.suggested?.[0]?.error ?? '',
    }
  })

  const falseHits = measured.filter((m) => m.hit).map((m) => m.case.q)
  const open = new Set(set.openFalseHits.map((o) => o.q))
  const newFalseHits = falseHits.filter((q) => !open.has(q))
  const resolved = [...open].filter((q) => !falseHits.includes(q))

  t.diagnostic(
    `adversarial v${set.version} · false-hit ${falseHits.length}/${set.cases.length} · open list ${open.size}`,
  )
  for (const hit of measured.filter((m) => m.hit)) {
    t.diagnostic(
      `open false hit [${hit.case.rootCause}] ${JSON.stringify(hit.case.q)} → ${hit.match} · ${hit.top.slice(0, 60)}`,
    )
  }
  for (const q of resolved) {
    t.diagnostic(`resolved (remove from openFalseHits in its own fixture-only commit): ${JSON.stringify(q)}`)
  }

  // A miss may still carry a suggestion or nearby rows; that is not a false hit (the tool layer is the judge).
  assert.deepEqual(
    newFalseHits,
    [],
    'a new false hit appeared: fix it, or add it to the adoption list in an explicit commit with a reason',
  )
})

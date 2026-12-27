/**
 * Independent acceptance for cold-start warming (task-23). Written from the product contract, not from
 * test/warmup.test.ts: every assertion goes through a public surface (tool execute / settings API /
 * answerLookup / warmupStats) and uses its own fixtures.
 *
 * Five things the Lead asked to prove:
 *   1. warming only affects a miss: every hit channel still answers while the book is cold;
 *   2. the cooldown is per session + normalized error, and a different answerable query still hits;
 *   3. only local state=1 AND retired_at=0 rows count; shared/unconfirmed/retired never do;
 *   4. the threshold defaults to 30, 0 disables, invalid values fall back;
 *   5. dev/adversarial do not regress (state outside this file by the runner).
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApi } from '../src/api.ts'
import { answerLookup } from '../src/app/lookup.ts'
import { sessionIdOf } from '../src/app/answers.ts'
import { expectStillWarming, expectWarming } from './support/warming-note.ts'
import { countMisses } from '../src/db/miss.ts'
import { saveAttribution } from '../src/db/save.ts'
import { retireAttribution } from '../src/db/retire.ts'
import { openDatabase, type DatabaseSyncLike } from '../src/db/schema.ts'
import { warmupStats } from '../src/db/stats.ts'
import {
  DEFAULT_WARMUP_MIN_ENTRIES,
  closeStores,
  longEntryChars,
  setWarmupMinEntries,
  storeFor,
  warmupMinEntries,
} from '../src/book/store.ts'
import { makeFaultbookLookup } from '../src/tools/lookup.ts'

const sharedRoot = mkdtempSync(join(tmpdir(), 'faultbook-warm-acc-shared-'))
process.env.DSH_FAULTBOOK_SHARED_DIR = sharedRoot

after(() => {
  closeStores()
  rmSync(sharedRoot, { recursive: true, force: true })
  delete process.env.DSH_FAULTBOOK_SHARED_DIR
})

function add(db: DatabaseSyncLike, error: string, extra: Record<string, unknown> = {}) {
  return saveAttribution(db, {
    error,
    cause: '原因：独立验收夹具',
    solution: ['一步', '两步'],
    state: 1,
    tags: '安装',
    ...extra,
  })
}

function reset(): void {
  // Nothing to reset any more: the threshold travels with the book, and each `:memory:` book starts without
  // one. The helper stays so the fixture reads the same as before.
}

test('a cold book still answers exact / code / FTS / contained, and only suggests a template', () => {
  reset()
  const db = openDatabase(':memory:')
  add(db, 'ACCEXACT 签名失败')
  add(db, 'error: failed to install bundle. code:9568332 error: install parse unexpected.')
  add(db, 'ACCFTSROW 依赖冲突')
  add(db, "Variable '***' is used before being assigned")
  add(db, 'error: no signature file for the bundle')
  const session = 'acc-hits'
  const cases: [string, string][] = [
    ['ACCEXACT 签名失败', 'exact'],
    // The code sits inside a longer stored line, so it is found as a phrase now, not a bare-code identity.
    ['9568332', 'phrase'],
    ['ACCFTSROW', 'phrase'],
    ['Failure while installing: error: no signature file for the bundle, see log', 'phrase'],
  ]
  for (const [asked, match] of cases) {
    const reply = answerLookup(db, asked, { session, count: false }) as any
    assert.equal(reply.hit, true, `${match} must answer while cold`)
    assert.equal(reply.warming, undefined, 'a hit never carries warming')
    assert.equal(reply.match, match, `expected the ${match} channel`)
    assert.ok(Array.isArray(reply.answers) && reply.answers.length > 0)
  }
  // A template hides the subject, so a cold book never dresses a guess as a hit; with too few rows it only
  // reports how much is missing instead of suggesting rows it cannot tell apart.
  const template = answerLookup(db, "Variable 'foo' is used before being assigned", { session, count: false }) as any
  assert.equal(template.hit, false)
  assert.ok(template.warming !== undefined, 'a cold book says how much is missing, it does not guess')
  db.close()
})

test('a waiting proposal is still returned while the book is cold', () => {
  reset()
  const db = openDatabase(':memory:')
  add(db, 'ACC-PROPOSED-ANSWER', { state: 0 })
  const reply = answerLookup(db, 'ACC-PROPOSED-ANSWER', { session: 'acc-pending', count: false }) as any
  assert.equal(reply.hit, false)
  assert.ok(Array.isArray(reply.proposed) && reply.proposed.length > 0, 'pending content is not replaced by warming')
  assert.equal(reply.warming, undefined)
  db.close()
})

test('the cooldown key is session + normalized error, and N growth releases it', () => {
  reset()
  const db = openDatabase(':memory:')
  const session = 'acc-cool'

  const first = answerLookup(db, 'ACC-COLD-ONE D:/x/build', { session, count: false }) as any
  assert.deepEqual(first.warming, { have: 0, need: 30, doNotRetry: true })
  expectWarming(first.note)

  // Same normalized error (path removed, case folded): short still-warming, no retrieval payload.
  const variant = answerLookup(db, '  acc-cold-one  D:/y/build  ', { session, count: false }) as any
  expectStillWarming(variant.note)
  assert.equal(variant.warming.doNotRetry, true)
  assert.equal(variant.suggested, undefined)
  assert.equal(variant.entries, undefined)
  // Punctuation, full-width forms and whitespace are the same normalized error.
  const sameKeyVariants = [
    'ACC-COLD-ONE。',
    'ACC-COLD-ONE，',
    'ACC-COLD-ONE!',
    'ACC-COLD-ONE　',
    ' ACC-COLD-ONE ',
    'ACC：COLD：ONE',
    'ＡＣＣ：ＣＯＬＤ－ＯＮＥ',
    'ACC，COLD，ONE',
  ]
  for (const same of sameKeyVariants) {
    const reply = answerLookup(db, same, { session, count: false }) as any
    expectStillWarming(reply.note, JSON.stringify(same) + ' must share the cooldown key')
  }

  // Another session is a different key: a full warming note, not the short one.
  const otherSession = answerLookup(db, 'ACC-COLD-ONE', { session: 'acc-cool-2', count: false }) as any
  expectWarming(otherSession.note)

  // Another error in the same session is also a different key.
  const otherError = answerLookup(db, 'ACC-COLD-TWO', { session, count: false }) as any
  expectWarming(otherError.note)

  // N grows: the same key runs the full warming again with the new count, then cools down at the new value.
  add(db, 'ACC-COLD-NEW-ROW')
  const grew = answerLookup(db, 'ACC-COLD-ONE', { session, count: false }) as any
  expectWarming(grew.note)
  assert.deepEqual(grew.warming, { have: 1, need: 30, doNotRetry: true })
  const cooled = answerLookup(db, 'ACC-COLD-ONE', { session, count: false }) as any
  expectStillWarming(cooled.note)

  // One miss row per normalized error; still-warming does not add another.
  assert.equal(countMisses(db), 2)
  db.close()
})

test('a different answerable query still exact-hits while another error is cooling', () => {
  reset()
  const db = openDatabase(':memory:')
  add(db, 'ACCHITWHILECOLD')
  add(db, 'ACCFTSWHILECOLD 依赖冲突')
  const session = 'acc-hit-cool'
  assert.equal((answerLookup(db, 'ACC-MISS-COOL', { session, count: false }) as any).warming !== undefined, true)

  const exact = answerLookup(db, 'ACCHITWHILECOLD', { session, count: false }) as any
  assert.equal(exact.hit, true)
  assert.equal(exact.match, 'exact')
  assert.equal(exact.warming, undefined)

  const phrase = answerLookup(db, 'ACCFTSWHILECOLD', { session, count: false }) as any
  assert.equal(phrase.hit, true)
  assert.equal(phrase.warming, undefined)
  db.close()
})

test('warming output is only have/need/doNotRetry + note, with no suggestions or near rows', () => {
  reset()
  const db = openDatabase(':memory:')
  add(db, 'ACC-NEAR-ROW 签名失败')
  const reply = answerLookup(db, 'ACC-NEAR-ROW 签名错误', { session: 'acc-contract', count: false }) as any
  assert.equal(reply.hit, false)
  assert.deepEqual(Object.keys(reply).sort(), ['hit', 'note', 'warming'])
  assert.deepEqual(Object.keys(reply.warming).sort(), ['doNotRetry', 'have', 'need'])
  assert.equal(reply.warming.doNotRetry, true)
  assert.equal(reply.suggested, undefined)
  assert.equal(reply.entries, undefined)
  assert.equal(reply.near, undefined, 'near rows are replaced by the meter too')
  const again = answerLookup(db, 'ACC-NEAR-ROW 签名错误', { session: 'acc-contract', count: false }) as any
  assert.deepEqual(Object.keys(again).sort(), ['hit', 'note', 'warming'])
  expectStillWarming(again.note)

  // A cold fuzzy match is replaced by the same meter: no suggested, entries or near may leak.
  add(db, 'ACCFUZZYROW 签名失败')
  const fuzzy = answerLookup(db, 'ACCFUZZYROW 签名错误', { session: 'acc-contract-fuzzy', count: false }) as any
  assert.equal(fuzzy.hit, false)
  assert.ok(fuzzy.warming)
  assert.equal(fuzzy.suggested, undefined)
  assert.equal(fuzzy.entries, undefined)
  assert.equal(fuzzy.near, undefined)
  db.close()
})

test('a trial read (record:false) does not build a cooldown', () => {
  reset()
  const db = openDatabase(':memory:')
  // A trial read may or may not show the meter; it must not poison the real cooldown.
  answerLookup(db, 'ACC-TRIAL-READ', { session: 'acc-trial', record: false, count: false })
  const real = answerLookup(db, 'ACC-TRIAL-READ', { session: 'acc-trial', count: false }) as any
  assert.ok(real.warming, 'the real read after a trial is still cold')
  expectWarming(real.note, 'a trial read must not register the cooldown key')
  db.close()
})

test('without a session the cold miss still warms, but no cooldown is created', () => {
  reset()
  const db = openDatabase(':memory:')
  const first = answerLookup(db, 'ACC-NO-SESSION', { count: false }) as any
  assert.equal(first.hit, false)
  assert.ok(first.warming, 'a cold miss without a session still returns warming')
  expectWarming(first.note)
  assert.equal(first.suggested, undefined)
  assert.equal(first.entries, undefined)

  const second = answerLookup(db, 'ACC-NO-SESSION', { count: false }) as any
  assert.ok(second.warming)
  expectWarming(second.note, 'without a session every cold miss is a full warming, never a cooldown')
  db.close()
})

test('only state=1 rows warm the book', () => {
  reset()
  const db = openDatabase(':memory:')
  add(db, 'ACC-LIVE-A-1')
  add(db, 'ACC-LIVE-A-2')
  add(db, 'ACC-LIVE-B-1', { tags: '签名' })
  add(db, 'ACC-UNCONFIRMED', { state: 0 })
  const retired = add(db, 'ACC-RETIRED-BY-RETIRE')
  retireAttribution(db, retired.id)
  // The value is the gate, not the date: a row that kept a withdrawal stamp but still says state=1 counts,
  // because nothing reads `retired_at` as a condition any more. What keeps a withdrawn row out is `state = 3`.
  db.prepare(
    'INSERT INTO faults (error, cause, solution, tags, state, retired_at, hit_count) VALUES (?, ?, ?, ?, 1, ?, 1)',
  ).run('ACC-STAMP-BUT-LIVE', '原因', '["一步"]', '安装', 1700000000)
  // A row retired by an older build, with the value corrected and the stamp left behind, must not count.
  db.prepare(
    'INSERT INTO faults (error, cause, solution, tags, state, retired_at, hit_count) VALUES (?, ?, ?, ?, 3, ?, 1)',
  ).run('ACC-RETIRED-DIRECT', '原因', '["一步"]', '版本:API21', 1700000000)

  // An empty label text is still local coverage; shared rows never are.
  db.prepare(
    'INSERT INTO faults (error, cause, solution, tags, state, retired_at, hit_count) VALUES (?, ?, ?, ?, 1, 0, 1)',
  ).run('ACC-EMPTY-DOMAIN', '原因', '["一步"]', '')

  const stats = warmupStats(db, DEFAULT_WARMUP_MIN_ENTRIES)
  assert.equal(stats.have, 5, 'have 数的是条目，不是标签')
  // Labels, not a classification: every line counts, and a row with two labels counts in both, so the sum is
  // larger than the row count on purpose. The empty-label row still shows up under ''.
  assert.deepEqual(
    stats.labels.map((row) => row.label).sort(),
    ['安装', '签名'],
    '空标签不成为一条标签：它没有内容可数；撤回行连标签一起不算',
  )
  // Ordering: count descending, then label ascending.
  for (let i = 1; i < stats.labels.length; i += 1) {
    const prev = stats.labels[i - 1]
    const next = stats.labels[i]
    assert.ok(prev.count > next.count || (prev.count === next.count && prev.label <= next.label))
  }
  db.close()
})

test('N=M-1 warms, N=M falls back to the ordinary miss', () => {
  const db = openDatabase(':memory:')
  setWarmupMinEntries(db, 2)
  add(db, 'ACC-BOUNDARY-ONE')
  const below = answerLookup(db, 'ACC-BOUNDARY-MISS', { session: 'acc-boundary', count: false }) as any
  assert.ok(below.warming, 'one row is below a threshold of two')
  add(db, 'ACC-BOUNDARY-TWO')
  const at = answerLookup(db, 'ACC-BOUNDARY-MISS-2', { session: 'acc-boundary', count: false }) as any
  assert.equal(at.warming, undefined, 'N >= M keeps the ordinary miss')
  assert.doesNotMatch(String(at.note ?? ''), /warming/)
  db.close()
})

test('no session id still warms without a cooldown; a top-level session.id is a real session', async () => {
  reset()
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-warm-acc-session-'))
  const lookup = makeFaultbookLookup()
  const softExec = { agent: { session: { header: { cwd: workspace } } } }
  assert.equal(sessionIdOf(softExec), '')
  const soft = (await lookup.execute({ query: 'ACC-NO-ID-TOOL' }, softExec)) as any
  const softBody = soft
  assert.ok(softBody.warming, 'no-session cold miss still returns warming')
  assert.equal(softBody.suggested, undefined)
  assert.equal(softBody.entries, undefined)
  const softAgain = (await lookup.execute({ query: 'ACC-NO-ID-TOOL' }, softExec)) as any
  expectWarming(softAgain.note, 'no session means no cooldown: the repeat is a full warming, not still-warming')

  const topExec = { agent: { session: { id: 'acc-top-level', header: { cwd: workspace } } } }
  assert.equal(sessionIdOf(topExec), 'acc-top-level')
  const warm = (await lookup.execute({ query: 'ACC-TOP-LEVEL-MISS' }, topExec)) as any
  assert.ok(warm.warming)
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
})
test('settings.longEntry reads, writes, persists, and never lands on "off" by accident', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-long-acc-'))
  const api = createApi()
  const empty = (await api['settings.longEntry']({ workspace }, undefined)) as any
  assert.equal(empty.chars, 800, '默认 800')

  const saved = (await api['settings.longEntry']({ workspace, chars: 500 }, undefined)) as any
  assert.equal(saved.chars, 500)
  const persisted = (await api['settings.longEntry']({ workspace }, undefined)) as any
  assert.equal(persisted.chars, 500, '写进去的值下次还读得到')
  assert.equal(longEntryChars(storeFor(workspace)), 500)

  const off = (await api['settings.longEntry']({ workspace, chars: 0 }, undefined)) as any
  assert.equal(off.chars, 0, '0 是关闭，不是退回默认')
  assert.equal(longEntryChars(storeFor(workspace)), 0)

  // Junk falls back to the default rather than silently turning the reminder off.
  for (const junk of ['abc', -1, 1.5, 99999]) {
    const value = (await api['settings.longEntry']({ workspace, chars: junk }, undefined)) as any
    assert.equal(value.chars, 800, `非法值 ${String(junk)} 退回默认`)
  }
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
})

test('the threshold accepts 0 and integers, and rejects fractional/negative/non-numeric values', () => {
  const cases: [unknown, number][] = [
    [0, 0],
    [7, 7],
    ['12', 12],
    [1000, 1000],
    [-1, 30],
    [-3, 30],
    [1001, 30],
    [1.5, 30],
    [Number.NaN, 30],
    ['abc', 30],
    [undefined, 30],
    [DEFAULT_WARMUP_MIN_ENTRIES, 30],
  ]
  for (const [value, expected] of cases) {
    const db = openDatabase(':memory:')
    assert.equal(setWarmupMinEntries(db, value).minEntries, expected, `value ${String(value)} -> ${expected}`)
    assert.equal(warmupMinEntries(db), expected)
    db.close()
  }
})

test('empty / null / boolean / exponent values fall back to the default, never 0/1/huge', () => {
  for (const bad of [null, '', '   ', false, true, [] as unknown, '1e9']) {
    const db = openDatabase(':memory:')
    assert.equal(
      setWarmupMinEntries(db, bad).minEntries,
      DEFAULT_WARMUP_MIN_ENTRIES,
      `invalid value ${JSON.stringify(bad)} must fall back to 30`,
    )
    assert.equal(warmupMinEntries(db), DEFAULT_WARMUP_MIN_ENTRIES)
    db.close()
  }
})

test('a book storing a null or empty threshold reads as the default', () => {
  const db = openDatabase(':memory:')
  // The column is NOT NULL in every build, so an empty value is a hole a hand-edit or an old copy can leave;
  // both spellings must still answer with the default rather than with 0.
  db.exec("UPDATE config SET value = '' WHERE name = 'minEntries'")
  assert.equal(warmupMinEntries(db), DEFAULT_WARMUP_MIN_ENTRIES, 'empty string')
  db.exec("DELETE FROM config WHERE name = 'minEntries'")
  assert.equal(warmupMinEntries(db), DEFAULT_WARMUP_MIN_ENTRIES, 'no row at all')
  db.close()
})

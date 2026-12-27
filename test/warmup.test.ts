import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openDatabase, type DatabaseSyncLike } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { closeStores, createBook, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { createApi } from '../src/api.ts'
import { makeFaultbookLookup } from '../src/tools/lookup.ts'
import { answerLookup } from '../src/app/lookup.ts'
import { expectStillWarming, expectWarming } from './support/warming-note.ts'

function add(db: DatabaseSyncLike, error: string, extra: Record<string, unknown> = {}) {
  return saveAttribution(db, {
    error,
    cause: '原因',
    solution: ['一步'],
    state: 1,
    tags: '安装',
    ...extra,
  })
}

test('the cold-start note says how many more are needed, and what a filing must carry', () => {
  // The cold book's job is to collect fixes, not to be asked: the note has to leave the caller with a number it
  // can act on and the four fields a proposal needs, or the next entry arrives half-filled and cannot be confirmed.
  const db = openDatabase(':memory:')
  add(db, 'COLD-COUNT-ROW-A')
  add(db, 'COLD-COUNT-ROW-B')

  const cold = answerLookup(db, 'COLD-COUNT-MISS', { session: 's-count', count: false }) as any
  assert.equal(cold.warming.have, 2)
  assert.equal(cold.warming.need, 30)
  assert.equal(
    cold.note,
    'book is warming up: 2/30 confirmed. file fixes with faultbook_propose (error, cause, solution, tags); ' +
      'a row without labels cannot be confirmed. a filing waits for the user before it counts.',
  )

  const again = answerLookup(db, 'COLD-COUNT-MISS', { session: 's-count', count: false }) as any
  assert.equal(again.note, 'still warming: 2/30, 28 more needed; file a fix instead of asking again')

  // The number tracks the book: two more fixes and the same two questions say 26.
  add(db, 'COLD-COUNT-ROW-C')
  add(db, 'COLD-COUNT-ROW-D')
  const grew = answerLookup(db, 'COLD-COUNT-MISS', { session: 's-count', count: false }) as any
  assert.match(grew.note, /4\/30 confirmed/)
  db.close()
})

test('a tag cannot hide an exact row, and the cooldown key still includes the domain', () => {
  const db = openDatabase(':memory:')
  setWarmupMinEntries(db, 30)
  add(db, 'DOMAIN-EXACT-ROW', { tags: 'B' })
  // The row is not in A, but a tag is a preference: the exact wording still answers and says the tag was
  // dropped. This is the cold-start path too -- a hit was always allowed to answer a cold book.
  const a = answerLookup(db, 'DOMAIN-EXACT-ROW', { session: 's-domain', tags: ['A'], count: false }) as any
  assert.equal(a.hit, true, '标签写错不该把能命中的原始错误变成未命中')
  assert.deepEqual(a.tagsIgnored, ['A'])
  const b = answerLookup(db, 'DOMAIN-EXACT-ROW', { session: 's-domain', tags: ['B'], count: false }) as any
  assert.equal(b.hit, true, 'domain B 是这条所在的标签')
  assert.equal(b.match, 'exact')
  assert.equal(b.tagsIgnored, undefined, '标签对得上时不标注')
  // Two wordings that exist nowhere still cool per tags: A's key does not silence B's.
  const missA = answerLookup(db, 'DOMAIN-EXACT-NOPE', { session: 's-domain', tags: ['A'], count: false }) as any
  expectWarming(missA.note)
  const againA = answerLookup(db, 'DOMAIN-EXACT-NOPE', { session: 's-domain', tags: ['A'], count: false }) as any
  expectStillWarming(againA.note)
  const missB = answerLookup(db, 'DOMAIN-EXACT-NOPE', { session: 's-domain', tags: ['B'], count: false }) as any
  expectWarming(missB.note, '另一个 domain 是自己的 key')
  db.close()
})

test('settings.warmup persists the threshold and reports the local coverage', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-warmup-ws-'))
  const api = createApi()
  // No book exists yet: the panel shows what the defaults say, and nothing is written.
  const empty = (await api['settings.warmup']({ workspace }, undefined)) as any
  assert.equal(empty.minEntries, 30)
  assert.equal(empty.have, 0)
  assert.equal(empty.need, 30)
  assert.deepEqual(empty.labels, [])

  // Made only now, the way the panel makes it: a press, after the reader agreed.
  assert.ok(createBook({ agent: { session: { header: { cwd: workspace } } } }))
  const db = storeFor(workspace)
  add(db, 'API-WARMUP-安装', { tags: '安装' })
  add(db, 'API-WARMUP-签名', { tags: '签名' })
  const saved = (await api['settings.warmup']({ workspace, minEntries: 2 }, undefined)) as any
  assert.equal(saved.minEntries, 2)
  assert.equal(saved.have, 2)
  assert.equal(saved.need, 2)
  assert.deepEqual(saved.labels, [
    { label: '安装', count: 1 },
    { label: '签名', count: 1 },
  ])
  const persisted = (await api['settings.warmup']({ workspace }, undefined)) as any
  assert.equal(persisted.minEntries, 2)
  // The threshold travels with the book: a copy of the file carries it, and no file beside the workspace does.
  const stored = db.prepare("SELECT value FROM config WHERE name = 'minEntries'").get() as any
  assert.equal(stored.value, 2)

  for (const bad of ['', null, true, false, '1e9', 1001, -1]) {
    const invalid = (await api['settings.warmup']({ workspace, minEntries: bad }, undefined)) as any
    assert.equal(invalid.minEntries, 30, JSON.stringify(bad))
  }
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
})

test('the tool passes the session through, so a real cold lookup gets warming', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-warmup-tool-'))
  const lookup = makeFaultbookLookup()
  const exec = { agent: { session: { header: { id: 'tool-session', cwd: workspace } } } }
  // A cold book is still an existing one: it counts zero entries and says how many it needs.
  createBook(exec)
  const first = (await lookup.execute({ query: 'TOOL-WARM-UNKNOWN' }, exec)) as any
  const answer = first
  assert.equal(answer.hit, false)
  assert.deepEqual(answer.warming, { have: 0, need: 30, doNotRetry: true })
  assert.equal(answer.suggested, undefined)

  const second = (await lookup.execute({ query: 'TOOL-WARM-UNKNOWN' }, exec)) as any
  const again = second
  expectStillWarming(again.note)
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
})

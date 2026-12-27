import { test, beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createToolDefs } from '../src/tools/index.ts'

import { createApi } from '../src/api.ts'
import { closeStores, storeFor } from '../src/book/store.ts'
import { saveAttribution } from '../src/db/save.ts'
import { listAttributions } from '../src/db/entries.ts'
import { clearMisses, countMisses, recordMiss } from '../src/db/miss.ts'

const tempDirs: string[] = []
let workspace = ''
let exec = { agent: { session: { header: { cwd: '' } } } }

beforeEach(() => {
  closeStores()
  workspace = mkdtempSync(join(tmpdir(), 'faultbook-api-'))
  tempDirs.push(workspace)
  exec = { agent: { session: { header: { cwd: workspace } } } }
})
afterEach(() => {
  closeStores()
})
after(() => {
  closeStores()
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may hold it */
    }
  }
})

const api = createApi()

test('entries.misses pages with a real offset', async () => {
  const pageWorkspace = mkdtempSync(join(tmpdir(), 'faultbook-miss-page-'))
  tempDirs.push(pageWorkspace)
  const db = storeFor(pageWorkspace)
  clearMisses(db)
  for (let i = 0; i < 25; i += 1) recordMiss(db, `MISS-PAGE-${i}`, 1_700_000_000 + i, `MISS-PAGE-${i}`)
  const first = (await api['entries.misses']({ workspace: pageWorkspace, limit: 10, offset: 0 }, undefined)) as any
  assert.equal(first.total, 25)
  assert.equal(first.rows.length, 10)
  const second = (await api['entries.misses']({ workspace: pageWorkspace, limit: 10, offset: 10 }, undefined)) as any
  assert.equal(second.rows.length, 10)
  assert.notDeepEqual(
    first.rows.map((row: any) => row.key),
    second.rows.map((row: any) => row.key),
  )
  const last = (await api['entries.misses']({ workspace: pageWorkspace, limit: 10, offset: 20 }, undefined)) as any
  assert.equal(last.rows.length, 5)
  const beyond = (await api['entries.misses']({ workspace: pageWorkspace, limit: 10, offset: 99999 }, undefined)) as any
  assert.equal(beyond.rows.length, 0)
  assert.equal(beyond.total, 25)
})

test('the list carries one line per row, and the card comes on demand', async () => {
  const saved = saveAttribution(storeFor(exec), {
    error: 'CARD-1',
    cause: '卡片里的原因',
    solution: ['一步', '两步'],
    tags: 'app',
    state: 1,
  })
  const list = (await api['entries.list']({ workspace, state: 1 }, undefined)) as any
  const row = list.entries.find((e: any) => e.id === saved.id)
  assert.ok(row, '列表里应有这一行')
  assert.equal(row.cause, undefined, '摘要不带原因')
  assert.equal(row.solution, undefined, '摘要不带步骤')
  assert.equal(row.error, 'CARD-1', '摘要带原文')

  const card = (await api['entries.get']({ workspace, id: saved.id }, undefined)) as any
  assert.equal(card.entry.cause, '卡片里的原因')
  assert.deepEqual(card.entry.solution, ['一步', '两步'])

  // One call warms a whole page; unknown ids are skipped rather than failing the batch.
  const cards = (await api['entries.cards']({ workspace, ids: [saved.id, saved.id, 999999, 'x'] }, undefined)) as any
  assert.equal(cards.cards.length, 1)
  assert.deepEqual(cards.cards[0].solution, ['一步', '两步'])
})

test('a trial lookup answers without recording a miss or a hit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 1, 12, 0, 0).getTime() })
  const trial = (await api['entries.trial']({ workspace, text: 'NOT-ON-RECORD-12345' }, undefined)) as any
  assert.equal(trial.result.hit, false)
  const misses = (await api['entries.misses']({ workspace }, undefined)) as any
  assert.ok(!(misses.rows ?? []).some((row: any) => String(row.asked).includes('NOT-ON-RECORD')), '查询不写入没查到')
})

test('a trial hit reports how it matched and does not raise the hit count', async () => {
  const saved = saveAttribution(storeFor(exec), {
    error: 'TRIAL-2 签名证书过期',
    cause: '证书过期',
    solution: ['换证书'],
    tags: 'app',
    state: 1,
  })
  const before = ((await api['entries.get']({ workspace, id: saved.id }, undefined)) as any).entry.hitCount
  const trial = (await api['entries.trial']({ workspace, text: 'TRIAL-2 签名证书过期' }, undefined)) as any
  assert.equal(trial.result.hit, true)
  assert.ok(trial.result.match, '查询要说明命中方式')
  const afterHit = ((await api['entries.get']({ workspace, id: saved.id }, undefined)) as any).entry.hitCount
  assert.equal(afterHit, before, '查询不加命中数')
})

test('a delete can be undone by saving the cards back', async () => {
  const saved = saveAttribution(storeFor(exec), {
    error: 'UNDO-1 撤销用例',
    cause: '为了撤销',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  })
  const card = ((await api['entries.get']({ workspace, id: saved.id }, undefined)) as any).entry
  await api['entries.discard']({ workspace, ids: [saved.id] }, undefined)
  const gone = (await api['entries.list']({ workspace, state: 1 }, undefined)) as any
  assert.ok(!gone.entries.some((e: any) => e.id === saved.id), '删除后列表里没有')
  const restored = (await api['entries.restore']({ workspace, cards: [card] }, undefined)) as any
  assert.equal(restored.restored, 1)
  const back = (await api['entries.list']({ workspace, state: 1 }, undefined)) as any
  assert.ok(
    back.entries.some((e: any) => e.error === 'UNDO-1 撤销用例'),
    '内容回来了',
  )
})

test('the list order is the caller’s choice, and an unknown one falls back to the newest entry', async () => {
  const db = storeFor(exec)
  const a = saveAttribution(db, { error: 'ORDER-A', cause: '原因', solution: ['一'], state: 1, hitCount: 3 })
  const b = saveAttribution(db, { error: 'ORDER-B', cause: '原因', solution: ['一'], state: 1, hitCount: 9 })
  const c = saveAttribution(db, { error: 'ORDER-C', cause: '原因', solution: ['一'], state: 1, hitCount: 1 })
  // Deliberately not in id order: each order has to be a different answer, or the test proves nothing.
  db.prepare('UPDATE faults SET updated_at = ? WHERE id = ?').run(3000, a.id)
  db.prepare('UPDATE faults SET updated_at = ? WHERE id = ?').run(1000, b.id)
  db.prepare('UPDATE faults SET updated_at = ? WHERE id = ?').run(2000, c.id)
  const mine = [a.id, b.id, c.id]
  const orderOf = async (sort?: unknown) => {
    const body = sort === undefined ? { workspace, state: 1 } : { workspace, state: 1, sort }
    const list = (await api['entries.list'](body, undefined)) as any
    return (list.entries as Array<{ id: number }>).map((row) => row.id).filter((id) => mine.includes(id))
  }
  assert.deepEqual(await orderOf(), [c.id, b.id, a.id], '默认最新录入：id 倒序')
  assert.deepEqual(await orderOf('updated'), [a.id, c.id, b.id], '最近更新：updated_at 倒序')
  assert.deepEqual(await orderOf('hits'), [b.id, a.id, c.id], '命中最多：hit_count 倒序')
  assert.deepEqual(await orderOf('nonsense'), [c.id, b.id, a.id], '不认识的值退回默认，不报错')
})

test('the filter narrows on the host, one field at a time', async () => {
  saveAttribution(storeFor(exec), {
    error: 'FILTER-1',
    cause: '无关键字',
    solution: ['先看签名证书'],
    tags: 'app\n版本:API21',
    state: 1,
  })
  const solution = (await api['entries.list'](
    { workspace, state: 1, filter: { text: '签名证书', scope: 'solution' } },
    undefined,
  )) as any
  assert.ok(
    solution.entries.some((e: any) => e.error === 'FILTER-1'),
    '按解决方案范围也能筛到,即使列表不带步骤',
  )
  const none = (await api['entries.list'](
    { workspace, state: 1, filter: { text: '签名证书', scope: 'cause' } },
    undefined,
  )) as any
  assert.equal(
    none.entries.some((e: any) => e.error === 'FILTER-1'),
    false,
    '原因范围里没有它',
  )
  // 标签 reads a label as a name: the whole label, or the word a colon splits off it. A half of a version
  // number is neither. 全部 keeps the loose reading and does find it.
  for (const text of ['app', 'api 21']) {
    const tags = (await api['entries.list']({ workspace, state: 1, filter: { text, scope: 'tags' } }, undefined)) as any
    assert.ok(
      tags.entries.some((e: any) => e.error === 'FILTER-1'),
      `标签范围找得到 ${text}`,
    )
  }
  const bare = (await api['entries.list'](
    { workspace, state: 1, filter: { text: '21', scope: 'tags' } },
    undefined,
  )) as any
  assert.equal(
    bare.entries.some((e: any) => e.error === 'FILTER-1'),
    false,
    '只写版本号不是标签',
  )
  const wording = (await api['entries.list'](
    { workspace, state: 1, filter: { text: 'FILTER-1', scope: 'error' } },
    undefined,
  )) as any
  assert.ok(
    wording.entries.some((e: any) => e.error === 'FILTER-1'),
    '原始错误范围找得到',
  )
  // An unknown scope is every field, not a silent empty list.
  const fallback = (await api['entries.list'](
    { workspace, state: 1, filter: { text: '签名证书', scope: 'nonsense' } },
    undefined,
  )) as any
  assert.ok(
    fallback.entries.some((e: any) => e.error === 'FILTER-1'),
    '未知范围按全部字段',
  )
})

test('an all-skipped confirm does not report verified', async () => {
  const db = storeFor(exec)
  const draft = saveAttribution(db, { error: 'SKIP-CONFIRM', cause: '待补充', solution: [], state: 0 })
  const result = (await api['entries.confirm']({ workspace, ids: [draft.id] }, undefined)) as any
  assert.equal(result.verified, false)
  assert.deepEqual(result.skipped, [draft.id])
  assert.deepEqual(result.confirmed, [])
})

test('a pending discard refuses to delete a confirmed row', async () => {
  const db = storeFor(exec)
  const saved = saveAttribution(db, { error: 'KEEP-CONFIRMED', cause: '原因', solution: ['一步'], state: 1 })
  const result = (await api['entries.discard']({ workspace, ids: [saved.id], mode: 'reject' }, undefined)) as any
  assert.deepEqual(result.rejected, [saved.id])
  const rows = listAttributions(db)
  assert.ok(
    rows.some((entry) => entry.id === saved.id),
    '已确认结论还在',
  )
})

test('the API caps the raw error', async () => {
  await assert.rejects(
    () => api['entries.add']({ workspace, error: 'x'.repeat(2001), cause: '原因', solution: ['一步'] }, undefined),
    /原始错误最多 2000 字符/,
  )
})

test('fault-list delete removes a row even when it carries pending solution', async () => {
  const db = storeFor(exec)
  const base = saveAttribution(db, {
    error: 'DELETE-WITH-PENDING',
    cause: '原因',
    solution: ['一步'],
    tags: '通用',
    state: 1,
  })
  saveAttribution(db, {
    error: 'DELETE-WITH-PENDING',
    cause: '原因',
    solution: ['一步', '两步'],
    tags: '通用',
    state: 0,
  })
  const result = (await api['entries.discard']({ workspace, ids: [base.id] }, undefined)) as any
  assert.deepEqual(result.kept, [])
  assert.ok(!listAttributions(db).some((entry) => entry.id === base.id), '整行删除,不是只拒绝增量')
})

test('a manual add confirms a waiting row and joins a confirmed row in another pack', async () => {
  const db = storeFor(exec)
  const waiting = saveAttribution(db, {
    error: 'ADD-WAITING',
    cause: '待确认原因',
    solution: ['一步'],
    tags: '通用',
    state: 0,
  })
  const added = (await api['entries.add'](
    { workspace, error: 'ADD-WAITING', cause: '人工原因', solution: ['一步'] },
    undefined,
  )) as any
  assert.equal(added.id, waiting.id)
  const confirmed = db.prepare('SELECT state FROM faults WHERE id = ?').get(waiting.id) as { state: number }
  assert.equal(Number(confirmed.state), 1, '手动添加即确认')

  const build = saveAttribution(db, {
    error: 'ADD-CROSS-PACK',
    cause: '构建域',
    solution: ['一步'],
    tags: 'build',
    state: 1,
  })
  const cross = (await api['entries.add'](
    { workspace, error: 'ADD-CROSS-PACK', cause: '面板默认通用', solution: ['两步'] },
    undefined,
  )) as any
  assert.equal(cross.id, build.id, '同名跨域合并，不再开第二条')
  const count = db.prepare("SELECT count(*) AS n FROM faults WHERE error = 'ADD-CROSS-PACK'").get() as {
    n: number
  }
  assert.equal(Number(count.n), 1)
})

test('trial and list share the 2000-char and positive page-size limits', async () => {
  await assert.rejects(
    () => api['entries.trial']({ workspace, text: 'x'.repeat(8001) }, undefined),
    /问法最多 8000 字符/,
  )
  const page = (await api['entries.list']({ workspace, pageSize: -5 }, undefined)) as { pageSize: number }
  assert.equal(page.pageSize, 10)
})

test('a waiting row can be written and confirmed in one save, once it has an answer', async () => {
  // The waiting list's own save: the reader opened a waiting row's editor, filled the answer in and pressed
  // 保存到手册. Two calls, one decision -- the write, then the confirm that takes it off the queue. Confirming
  // is what the reader meant; leaving it waiting made them confirm a row they had just finished writing.
  const db = storeFor(exec)
  const draft = saveAttribution(db, { error: 'WAITING-SAVE', cause: '原因', solution: [], state: 0 })
  await api['entries.update']({ workspace, id: draft.id, cause: '原因', solution: ['一步'], tags: '通用' }, undefined)
  const result = (await api['entries.confirm']({ workspace, ids: [draft.id] }, undefined)) as any
  assert.deepEqual(result.confirmed, [draft.id])
  assert.deepEqual(result.skipped, [])
  const back = listAttributions(db).find((entry) => entry.id === draft.id)!
  assert.equal(Number(back.state), 1, '补上答案后保存即入册')
  assert.deepEqual(back.solution, ['一步'])
  // The same row, saved again before it has an answer: the confirm refuses and the row keeps waiting, with
  // its text written. That is the half the panel must report rather than swallow.
  const empty = saveAttribution(db, { error: 'WAITING-EMPTY', cause: '原因', solution: [], state: 0 })
  const refused = (await api['entries.confirm']({ workspace, ids: [empty.id] }, undefined)) as any
  assert.deepEqual(refused.skipped, [empty.id])
  const still = listAttributions(db).find((entry) => entry.id === empty.id)!
  assert.equal(Number(still.state), 0, '缺解决方案的条目留在待确认')
})

test('a confirmed row can be reclassified, re-levelled and given evidence', async () => {
  const db = storeFor(exec)
  const row = saveAttribution(db, {
    error: 'EDIT-FIELDS',
    cause: '原因',
    solution: ['一步'],
    tags: '通用',
    state: 1,
  })
  // Updating evidence leaves the whole label text untouched; labels change only when `tags` is sent.
  const result = (await api['entries.update']({ workspace, id: row.id, evidence: '日志第 12 行' }, undefined)) as any
  assert.deepEqual(result, { id: row.id, updated: true })
  const back = listAttributions(db).find((entry) => entry.id === row.id)!
  assert.equal(String(back.tags), '通用', '只改依据不动标签')
  assert.equal(back.evidence, '日志第 12 行')

  // The whole text is how labels change.
  await api['entries.update']({ workspace, id: row.id, tags: 'build\n版本:API33\n工具:PowerShell' }, undefined)
  const relabelled = listAttributions(db).find((entry) => entry.id === row.id)!
  assert.equal(relabelled.tags, 'build\n版本:API33\n工具:PowerShell')

  const added = (await api['entries.add'](
    {
      workspace,
      error: 'ADD-EVIDENCE',
      cause: '原因',
      solution: ['一步'],
      tags: 'app\n版本:API14',
      evidence: 'EA',
    },
    undefined,
  )) as any
  const fresh = listAttributions(db).find((entry) => entry.id === added.id)!
  assert.equal(fresh.tags, 'app\n版本:API14')
  assert.equal(fresh.evidence, 'EA')

  await assert.rejects(
    () => api['entries.update']({ workspace, id: row.id, evidence: 'x'.repeat(1001) }, undefined),
    /依据最多 1000 字符/,
  )
})

test('the label box is stored whole, and editing it keeps every line', async () => {
  const db = storeFor(exec)
  const added = (await api['entries.add'](
    {
      workspace,
      error: 'TAGS-WHOLE-1',
      cause: '整盒标签',
      solution: ['一步'],
      tags: 'faultbook\n语言:TypeScript\n工具:Prettier',
    },
    undefined,
  )) as any
  const stored = db.prepare('SELECT tags FROM faults WHERE id = ?').get(added.id) as { tags: string }
  assert.equal(stored.tags, 'faultbook\n语言:TypeScript\n工具:Prettier', '三行原样落库，不被拆成两个字段')

  await api['entries.update']({ workspace, id: added.id, tags: 'faultbook\n语言:TypeScript\n工具:Node' }, undefined)
  const edited = db.prepare('SELECT tags FROM faults WHERE id = ?').get(added.id) as { tags: string }
  assert.equal(edited.tags, 'faultbook\n语言:TypeScript\n工具:Node', '编辑按整盒替换')

  // The card carries the same text back, so the form reopens with every line it stored.
  const card = (await api['entries.cards']({ workspace, ids: [added.id] }, undefined)) as any
  assert.equal(card.cards[0].tags, 'faultbook\n语言:TypeScript\n工具:Node')

  // An edit that says nothing about labels — a corrected cause — must not recompose the text and lose them.
  await api['entries.update']({ workspace, id: added.id, cause: '改过的根因' }, undefined)
  const afterText = db.prepare('SELECT tags FROM faults WHERE id = ?').get(added.id) as { tags: string }
  assert.equal(afterText.tags, 'faultbook\n语言:TypeScript\n工具:Node', '只改原因时标签原样保留')

  await assert.rejects(
    () =>
      api['entries.add'](
        { workspace, error: 'TAGS-LONG', cause: 'x', solution: ['y'], tags: 'x'.repeat(501) },
        undefined,
      ),
    /标签最多 500 字符/,
  )
})

test('add reports what it appended, and cards reports missing ids', async () => {
  const db = storeFor(exec)
  const base = saveAttribution(db, { error: 'ADD-DIFF', cause: '原原因', solution: ['一'], state: 1 })
  const added = (await api['entries.add'](
    { workspace, error: 'ADD-DIFF', cause: '原原因', solution: ['一', '二'] },
    undefined,
  )) as any
  assert.equal(added.merged, true)
  assert.deepEqual(added.appended.solution, ['二'])
  const cards = (await api['entries.cards']({ workspace, ids: [base.id, 999999] }, undefined)) as any
  assert.deepEqual(cards.missing, [999999])
  const many = Array.from({ length: 105 }, (_, i) => 900000 + i)
  const cut = (await api['entries.cards']({ workspace, ids: many }, undefined)) as any
  assert.equal(cut.truncated, true)
  assert.equal(cut.missing.length, 105, '被截断的 id 也算 missing')
})

test('restore rejects a malformed card', async () => {
  await assert.rejects(
    () => api['entries.restore']({ workspace, cards: [{ error: 'BROKEN' }] }, undefined),
    /第 1 张卡片/,
  )
})

test('one unanswered question can be ignored without clearing the rest', async () => {
  const db = storeFor(exec)
  recordMiss(db, 'MISS-IGNORE-ONE')
  recordMiss(db, 'MISS-KEEP')
  const before = countMisses(db)
  const result = (await api['entries.miss.remove']({ workspace, key: 'MISS-IGNORE-ONE' }, undefined)) as any
  assert.equal(result.removed, 1)
  assert.equal(result.total, before - 1)
  assert.equal(countMisses(db), before - 1)
  await assert.rejects(() => api['entries.miss.remove']({ workspace, key: '  ' }, undefined), /缺少要删除的问法/)
})

test('a confirmed and a rejected draft move their rows, and no counter is kept', async () => {
  const db = storeFor(exec)
  // A label is required to confirm now, so a draft that is meant to be written in carries one.
  const good = saveAttribution(db, {
    error: 'REVIEW-GOOD',
    cause: '可写入',
    solution: ['一步'],
    tags: 'app',
    state: 0,
  })
  const bad = saveAttribution(db, { error: 'REVIEW-BAD', cause: '要放弃', solution: ['一步'], state: 0 })
  await api['entries.confirm']({ workspace, ids: [good.id] }, undefined)
  const discarded = (await api['entries.discard']({ workspace, ids: [bad.id], mode: 'reject' }, undefined)) as any
  assert.deepEqual(discarded.rejected, [], 'the rejection went through')
  const gone = db.prepare('SELECT count(*) AS n FROM faults WHERE id = ?').get(bad.id) as { n: number }
  assert.equal(gone.n, 0, 'a rejected draft is removed')
  const kept = db.prepare('SELECT state FROM faults WHERE id = ?').get(good.id) as { state: number }
  assert.equal(kept.state, 1, 'the confirmed row stays confirmed')

  // The `review` table went at v33: confirming and rejecting are row operations now, not counted events.
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
    (row) => row.name,
  )
  assert.equal(tables.includes('review'), false, 'no review table is left behind')
})

test('a permanent delete only touches the recycle bin', async () => {
  const db = storeFor(exec)
  const live = saveAttribution(db, { error: 'PURGE-LIVE', cause: '还活着', solution: ['一步'], state: 1 })
  const gone = saveAttribution(db, { error: 'PURGE-GONE', cause: '要删掉', solution: ['一步'], state: 1 })

  // A live row must be refused outright: an id alone must never be able to wipe an answer the list still shows.
  await assert.rejects(
    () => api['entries.retired.purge']({ workspace, id: live.id }, undefined),
    /回收站/,
    '活条目拒绝删除',
  )
  const stillThere = db.prepare('SELECT count(*) AS n FROM faults WHERE id = ?').get(live.id) as { n: number }
  assert.equal(stillThere.n, 1, '活条目一行没少')

  db.prepare('UPDATE faults SET state = 3, retired_at = 1700000000 WHERE id = ?').run(gone.id)
  const purged = (await api['entries.retired.purge']({ workspace, id: gone.id }, undefined)) as any
  assert.deepEqual(purged, { purged: true })
  const left = db.prepare('SELECT count(*) AS n FROM faults WHERE id = ?').get(gone.id) as { n: number }
  assert.equal(left.n, 0, '回收站里这一行没了')

  // An id that is not there any more is a refusal, not a silent success.
  await assert.rejects(() => api['entries.retired.purge']({ workspace, id: gone.id }, undefined), /没有这一条/)
  await assert.rejects(() => api['entries.retired.purge']({ workspace, id: 0 }, undefined), /缺少条目编号/)
})

test('bulk domain and retire touch only the confirmed rows', async () => {
  const confirmed = saveAttribution(storeFor(exec), {
    error: 'BULK-1 证书',
    cause: '根因一',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  }).id
  const waiting = saveAttribution(storeFor(exec), {
    error: 'BULK-2 证书',
    cause: '根因二',
    solution: ['一步'],
    tags: 'app',
    state: 0,
  }).id
  const retired = (await api['entries.bulkRetire']({ workspace, ids: [confirmed, waiting] }, undefined)) as any
  assert.equal(retired.retired, 1, '待确认条目不能退役')
  const gone = (await api['entries.list']({ workspace, state: 1 }, undefined)) as any
  assert.ok(!gone.entries.some((e: any) => e.id === confirmed), '退役后不再出现在已确认列表')
  const retiredList = (await api['entries.retired']({ workspace, limit: 20 }, undefined)) as any
  assert.ok(
    retiredList.rows.some((e: any) => e.id === confirmed),
    '退役条目仍可从已退役恢复',
  )
})

test('a detached session reads its folder from the stored header, not from a hint or a guess', async () => {
  const detached = mkdtempSync(join(tmpdir(), 'faultbook-detached-'))
  const asked: string[] = []
  // The host holds no agent for this session: the panel is showing it, and all the host still has is its header.
  const ctx = {
    get(name: string) {
      if (name === 'sessions') return { list: () => [], get: () => undefined }
      if (name === 'sessionPersistence') {
        return {
          stat: (id: string) => {
            asked.push(id)
            return { header: { id, cwd: detached } }
          },
        }
      }
      return undefined
    },
  }
  try {
    const own = createApi(ctx as any)
    const answer = (await own['entries.workspace']({ sessionId: 'detached-1', workspace: workspace }, undefined)) as any
    assert.equal(answer.workspace, detached, 'detached 会话按它会话头里的目录开书')
    assert.equal(answer.dbPath, resolve(detached, '.dsh-faultbook', 'faultbook.db'), '书按那个目录算')
    assert.equal(answer.exists, false, '只是算路径，不建库')
    assert.deepEqual(asked, ['detached-1'], '每个会话只问宿主一次')

    await own['entries.workspace']({ sessionId: 'detached-1', workspace: workspace }, undefined)
    assert.deepEqual(asked, ['detached-1'], '会话头不变，答案记住')

    // A live session is answered without asking persistence at all.
    const live = createApi({
      get: (name: string) =>
        name === 'sessions'
          ? { list: () => [], get: (id: string) => ({ header: { id, cwd: detached } }) }
          : name === 'sessionPersistence'
            ? { stat: (id: string) => (asked.push(id), { header: { cwd: '/elsewhere' } }) }
            : undefined,
    } as any)
    const liveAnswer = (await live['entries.workspace']({ sessionId: 'live-1' }, undefined)) as any
    assert.equal(liveAnswer.workspace, detached, '活会话读的就是它的目录')
    assert.deepEqual(asked, ['detached-1'], '活会话不去翻持久化记录')
  } finally {
    rmSync(detached, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})

test('a tool call wakes the panel waiting on the book, and an idle wait just runs out', async () => {
  // The two halves are separate runtimes: the panel can ask, but it cannot see a tool's write. This is the way
  // back -- one held request that a write resolves immediately.
  const api = createApi({} as any)
  const idle = (await api['events.wait']({}, undefined)) as { changed: boolean }
  assert.equal(idle.changed, false, '什么都没发生：等满窗口返回 false，不算失败')

  const dir = mkdtempSync(join(tmpdir(), 'faultbook-wake-'))
  try {
    const exec = { agent: { session: { header: { cwd: dir } } } }
    const waiting = api['events.wait']({}, undefined) as Promise<{ changed: boolean }>
    // A real tool call, the same way the model makes one: it writes, so it wakes the wait.
    const propose = createToolDefs().find((one) => one.name === 'faultbook_propose')!
    await propose.execute(
      { entries: [{ error: 'WAKE-1', cause: '原因', solution: ['一步'], tags: ['平台:dsh'] }] },
      exec,
    )
    const woke = await waiting
    assert.equal(woke.changed, true, '写入后立刻唤醒')
  } finally {
    closeStores()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})

import { test, before, beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, name } from '../src/index.ts'
import { createApi } from '../src/api.ts'
import { answerLookup } from '../src/app/lookup.ts'
import { bulkRetireFor, getEntryFor } from '../src/app/entries.ts'
import { saveAttribution } from '../src/db/save.ts'
import { confirmAttribution, updateAttribution } from '../src/db/approve.ts'
import { retireAttribution } from '../src/db/retire.ts'
import { setPendingDelete, setPendingRemedy } from '../src/db/pending-changes.ts'
import { bookCounts } from '../src/db/stats.ts'
import { listSummary } from '../src/db/tally.ts'
import { getAttribution } from '../src/db/entries.ts'
import { retireBlocked } from '../src/db/retire.ts'
import { readFileSync } from 'node:fs'
import { DB_DIR, DB_FILE, closeStores, setMissLogEnabled, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { recordMiss, clearMisses } from '../src/db/miss.ts'
import type { DatabaseSyncLike } from '../src/db/schema.ts'
import { flushHits } from '../src/db/hits.ts'
import { loadSeed, type SeedPack } from './support/seed-loader.ts'

let workspace = ''
const exec = () => ({ agent: { session: { header: { cwd: workspace } } } })

/**
 * The solution waiting beside an answer, as the book stores them: on the child row, in `solution`.
 *
 * Since v41 there is no `pending_steps` column, so a test that wants to see the increment asks the child
 * rather than a column of the answer.
 */
const waitingSteps = (db: DatabaseSyncLike, id: number) => {
  const child = db.prepare('SELECT solution FROM faults WHERE parent_id = ?').get(id) as
    { solution: string } | undefined
  return child === undefined ? [] : (JSON.parse(child.solution) as string[])
}

/** The body one input points at; every lookup, single or batch, now has this shape. */
/**
 * The answer a single-question lookup returned.
 *
 * A batch used to answer with `results[]` pointing into `answers[]`; one question per call answers directly, so
 * this is the reply itself. `index` stays in the signature so a call site that only ever passed 0 keeps reading.
 */
function answerAt(result: any, index = 0): any {
  if (index !== 0) return undefined
  return result
}

before(() => {
  workspace = mkdtempSync(join(tmpdir(), 'faultbook-ws-'))
  // The switches travel with the book, and every suite gets a fresh workspace with its own book.
  closeStores()
})
const tempWorkspaces: string[] = []

beforeEach(() => {
  closeStores()
  workspace = mkdtempSync(join(tmpdir(), 'faultbook-ws-'))
  tempWorkspaces.push(workspace)
})
afterEach(() => {
  closeStores()
})
after(() => {
  closeStores()
  for (const dir of tempWorkspaces) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})

function registry() {
  const registered: any[] = []
  return {
    registered,
    tools: {
      register: (def: any) => {
        registered.push(def)
        return () => {}
      },
    },
  }
}

function mount(reg: { registered: any[]; tools: unknown }) {
  const ctx: any = {
    get: (n: string) => (n === 'tools' ? reg.tools : undefined),
    effect: (cb: () => unknown) => {
      cb()
    },
    inject: (names: string[], cb: (scoped: any) => void) => {
      cb(ctx)
    },
    logger: { error() {}, warn() {} },
  }
  apply(ctx)
  return reg.registered
}

/** The fixture packs a workspace starts from; nothing ships them, they only stand in for real entries. */
function seedWorkspace() {
  const db = storeFor(exec())
  for (const file of ['seed.json']) {
    loadSeed(db, JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', file), 'utf8')) as SeedPack)
  }
}

function mountFresh() {
  seedWorkspace()
  return mount(registry())
}

/** Tools by name: a positional destructure breaks the moment one is added, and it did. */
function tools() {
  const all = mountFresh()
  const byName = (wanted: string) => all.find((d: any) => d.name === wanted)
  return {
    all,
    lookup: byName('faultbook_lookup'),
    propose: byName('faultbook_propose'),
    maintain: byName('faultbook_maintain'),
  }
}

test('the plugin registers three tools, and re-registering the same registry adds nothing', () => {
  assert.equal(name, 'dsh-faultbook')
  const reg = registry()
  const first = mount(reg)
  assert.deepEqual(first.map((d) => d.name).sort(), ['faultbook_lookup', 'faultbook_maintain', 'faultbook_propose'])
  // A live patch reload reuses the registry object; registering a held name again would throw.
  mount(reg)
  assert.equal(reg.registered.length, 3, 'the same registry object must not receive a name twice')
})

test('the built bundle in lib/index.js exports a working apply that registers the three tools', async (t) => {
  const bundlePath = new URL('../lib/index.js', import.meta.url)
  if (!existsSync(bundlePath)) {
    t.skip('lib/index.js not built yet; run npm run build first')
    return
  }
  const bundleSpecifier = bundlePath.href
  const built: any = await import(bundleSpecifier)
  assert.equal(built.name, 'dsh-faultbook')
  assert.equal(typeof built.apply, 'function')
  assert.equal(typeof built.hostService, 'function')
  const reg = registry()
  built.apply({
    get: (n: string) => (n === 'tools' ? reg.tools : undefined),
    effect: (cb: () => unknown) => {
      cb()
    },
    inject: (_names: string[], cb: (scoped: any) => void) => {
      cb({
        get: (n: string) => (n === 'tools' ? reg.tools : undefined),
        logger: { error() {}, warn() {} },
      })
    },
    logger: { error() {}, warn() {} },
  })
  assert.deepEqual(reg.registered.map((d: any) => d.name).sort(), [
    'faultbook_lookup',
    'faultbook_maintain',
    'faultbook_propose',
  ])
})

test('a batch of findings goes in through entries, and a lookup offers them as unconfirmed', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const queued = await propose.execute(
    {
      entries: [
        { error: 'QUEUE-1', cause: '第一次见到', solution: ['先看日志'] },
        { error: 'QUEUE-2', cause: '也待确认', solution: ['再试一次'] },
      ],
    },
    exec(),
  )
  assert.equal(queued.ok, true)
  assert.equal(queued.entries.length, 2)
  assert.deepEqual(
    queued.entries.map((entry: any) => entry.state),
    ['new', 'new'],
  )
  assert.deepEqual(queued.rejected, [])
  // Nothing queued answers a lookup -- but the wording it carries comes back, marked unconfirmed: the
  // next run reads what the last one concluded instead of repeating the analysis and the proposal.
  const looked = await lookup.execute({ query: 'QUEUE-1' }, exec())
  const answer = answerAt(looked)
  assert.equal(answer.hit, false)
  assert.equal(answer.proposed[0].cause, '第一次见到')
  assert.deepEqual(answer.proposed[0].solution, ['先看日志'])
})

test('a proposal carries its labels in one ordered list', async () => {
  closeStores()
  const { propose } = tools()
  const queued = await propose.execute(
    {
      entries: [
        {
          error: 'TAGS-BY-MODEL',
          cause: '标签由提案带进来',
          solution: ['一步'],
          // Order is the point: the first label is the most important one. A repeat is dropped rather than
          // stored twice.
          tags: ['faultbook', '语言:TypeScript', '工具:Prettier', '语言:TypeScript'],
        },
      ],
    },
    exec(),
  )
  assert.equal(queued.ok, true)
  const db = storeFor(exec())
  const row = db.prepare("SELECT tags FROM faults WHERE error = 'TAGS-BY-MODEL'").get() as { tags: string }
  assert.equal(row.tags, 'faultbook\n语言:TypeScript\n工具:Prettier')

  // A repeat that joins the row it was already on keeps that row's labels -- and says so, because `tags`
  // coming back unchanged reads as "mine went in" and sends the caller to `entry` to find out.
  const again = (await propose.execute(
    { entries: [{ error: 'TAGS-BY-MODEL', cause: '标签由提案带进来', solution: ['一步'], tags: ['别的标签'] }] },
    exec(),
  )) as any
  assert.equal(again.ok, true)
  assert.deepEqual(again.entries[0].tags, ['faultbook', '语言:TypeScript', '工具:Prettier'], '并入的标签不变')
  assert.match(String(again.entries[0].tagsNote), /不是这次传入的/, '并说明这些标签不是这次传入的')

  // `domain` is gone: one concept, one word. A caller that still sends it gets a named refusal instead of a
  // field that is silently ignored.
  const old = (await propose.execute(
    { entries: [{ error: 'TAGS-OLD-DOMAIN', cause: 'c', solution: ['s'], domain: 'faultbook' }] },
    exec(),
  )) as any
  assert.equal(old.ok, false)
  assert.match(String(old.rejected[0].error), /未知字段: domain/)

  // A malformed label list is refused by name, not written half-way.
  const bad = (await propose.execute(
    { entries: [{ error: 'TAGS-BAD', cause: 'c', solution: ['s'], tags: 'not-an-array' }] },
    exec(),
  )) as any
  assert.equal(bad.ok, false)
  assert.equal(bad.rejected[0].error, 'tags 必须是字符串数组')
})

test('a batch keeps a good entry when a bad one is refused, and hangs solution on a known fault', async () => {
  closeStores()
  const { propose } = tools()
  // A seed row is already confirmed, which is the case where new solution hang beside it instead of queueing.
  const list = await propose.execute(
    {
      entries: [
        { error: '', cause: '没有触发', solution: ['一'] },
        { error: 'esbuild 产物搜不到中文', cause: '补一条', solution: ['补一步'] },
        { error: 'BATCH-3', cause: '新的一条', solution: ['一'] },
      ],
    },
    exec(),
  )
  assert.equal(list.entries.length, 2, '空触发的被拒,其余照常入队')
  assert.deepEqual(list.rejected, [{ index: 0, error: '缺少 error 或 id' }])
  assert.ok(list.entries.every((entry: any) => typeof entry.error === 'string'))

  // The known fault keeps its solution; the new step waits beside it for a person to accept.
  const db = storeFor(exec())
  const known = db.prepare("SELECT id FROM faults WHERE error = 'esbuild 产物搜不到中文'").get() as {
    id: number
  }
  const first = waitingSteps(db, Number(known.id))
  assert.ok(
    first.some((step) => /补一步/.test(step)),
    '新的一步挂在子行上，父条目的 solution 不动',
  )

  // The same step twice is not queued twice.
  await propose.execute(
    { entries: [{ error: 'esbuild 产物搜不到中文', cause: '补一条', solution: ['补一步'] }] },
    exec(),
  )
  assert.deepEqual(waitingSteps(db, Number(known.id)), first, '同一步只挂一次')
})

test('entries is the only shape, and an empty call says what is missing', async () => {
  closeStores()
  const { propose } = tools()
  const empty = await propose.execute({}, exec())
  assert.equal(empty.ok, false)
  assert.match(String(empty.error), /entries/)

  const blank = await propose.execute({ entries: [{ error: 'ONLY-ERROR', cause: '', solution: [] }] }, exec())
  assert.equal(blank.ok, false, '全批被拒时不能报 ok')
  assert.equal(blank.entries.length, 0, '缺字段的条目不会被记下')
  assert.match(String(blank.rejected[0].error), /缺少 cause/)
  // Validation refuses one entry at a time. The sentence has to say that, because "all rejected" was read as
  // "one bad entry sank the batch" -- a caller then retries a batch that never had a connection between its
  // entries. The one real rollback lives in the write and names itself by returning `failed`.
  assert.match(String(blank.error), /各自不合格/, '说清逐条判定')
  assert.match(String(blank.error), /不是一条坏了连坐全批/, '点名那个被误读的意思')
  assert.match(String(blank.error), /failed/, '说清唯一会整批回滚的情况在哪里看得见')

  const noSteps = await propose.execute({ entries: [{ error: 'ONLY-ERROR', cause: '有原因', solution: [] }] }, exec())
  assert.match(String(noSteps.rejected[0].error), /至少一步/)
})

test('a batch past the ceiling is refused instead of written', async () => {
  closeStores()
  const { propose } = tools()
  const tooMany = await propose.execute(
    {
      entries: Array.from({ length: 101 }, (_, i) => ({ error: 'CAP-' + i, cause: 'x', solution: ['y'] })),
    },
    exec(),
  )
  assert.equal(tooMany.ok, false)
  assert.match(String(tooMany.error), /最多 100 条/)
})

test('a proposal joins a confirmed row in another pack instead of opening a twin', async () => {
  closeStores()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'CROSS-DOMAIN',
    cause: '构建域的原因',
    solution: ['一步'],
    tags: 'build',
    state: 1,
  })
  const { propose } = tools()
  const result = (await propose.execute(
    {
      entries: [{ error: 'CROSS-DOMAIN', cause: '构建域的原因', solution: ['两步'] }],
    },
    exec(),
  )) as { entries: Array<{ state: string }> }
  assert.equal(result.entries[0].state, 'attached', '增量挂到已确认行上')
  const count = db.prepare("SELECT count(*) AS n FROM faults WHERE error = 'CROSS-DOMAIN'").get() as {
    n: number
  }
  assert.equal(Number(count.n), 1, '没有开出第二条同名行')
})

test('the schemas state the field ceilings, and propose still takes a batch of entries', () => {
  const { lookup, propose } = tools()
  const lookupParams = lookup.parameters as any
  const proposeParams = propose.parameters as any
  // One question per call: there is no array of them, so only the question's own length has a ceiling.
  assert.equal(lookupParams.properties.lines, undefined, '批量参数已删除')
  assert.equal(lookupParams.properties.query.maxLength, 8000, '一条问题本身的上限')
  assert.equal(proposeParams.properties.entries.maxItems, 100)
  assert.equal(proposeParams.properties.entries.items.properties.error.maxLength, 2000)
  assert.equal(proposeParams.properties.entries.items.properties.cause.maxLength, 2000)
  assert.equal(proposeParams.properties.entries.items.properties.evidence.maxLength, 1000)
})

test('overlong fields are refused by name', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const long = await propose.execute(
    {
      entries: [{ error: 'x'.repeat(2001), cause: '原因', solution: ['一步'] }],
    },
    exec(),
  )
  assert.match(String(long.rejected[0].error), /error 最多 2000 字符/)

  const longLookup = (await lookup.execute({ query: 'x'.repeat(8001) }, exec())) as any
  assert.equal(longLookup.truncated, true, '超长日志自动裁剪而不是整批拒绝')
})

test('the panel route is registered on the web server prefix', () => {
  const routes: any[] = []
  const ctx: any = {
    get: (n: string) =>
      n === 'webServer'
        ? {
            register: (route: any) => {
              routes.push(route)
              return () => {}
            },
          }
        : undefined,
    effect: (cb: () => unknown) => {
      cb()
    },
    inject: (names: string[], cb: (scoped: any) => void) => {
      cb(ctx)
    },
    logger: { error() {}, warn() {} },
  }
  apply(ctx)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/dsh-faultbook/api')
  assert.equal(typeof routes[0].handler, 'function')
})

test('apply returns the disposer DSH calls on shutdown, and it closes the book', () => {
  closeStores()
  const db = storeFor(exec())
  db.prepare("INSERT INTO faults (error, cause, solution, tags) VALUES ('shutdown row', 'c', '[]', 'x')").run()
  const file = join(workspace, '.dsh-faultbook', 'faultbook.db')
  assert.equal(existsSync(`${file}-wal`), true, '打开期间有 -wal')
  assert.equal(existsSync(`${file}-shm`), true, '打开期间有 -shm')
  const ctx: any = {
    get: () => undefined,
    effect: (cb: () => unknown) => {
      cb()
    },
    inject: () => {},
    logger: { error() {}, warn() {} },
  }
  const dispose = apply(ctx)
  assert.equal(typeof dispose, 'function', 'apply 返回关闭钩子')
  dispose()
  assert.equal(existsSync(`${file}-wal`), false, '关闭钩子合并删除 -wal')
  assert.equal(existsSync(`${file}-shm`), false, '关闭钩子删除 -shm')
})

test('withdrawing a row is not a model action, and asking for it changes nothing', async () => {
  closeStores()
  const { maintain } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'NO-RETIRE 这条只能由人撤回',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  })

  // Retiring takes a conclusion out of the set a lookup answers from. Only a reader knows whether the fix
  // stopped holding or never applied to this case, so the tool says where the decision belongs rather than
  // doing it and reporting afterwards.
  const refused = (await maintain.execute({ action: 'retire', id: saved.id }, exec())) as any
  assert.equal(refused.ok, false)
  assert.match(refused.error, /只能由人/)
  assert.match(refused.error, /回收站/)
  // And nothing moved: a refusal that still wrote would be worse than one that did not exist.
  const row = db.prepare('SELECT state, retired_at FROM faults WHERE id = ?').get(saved.id) as {
    state: number
    retired_at: number
  }
  assert.equal(Number(row.state), 1, '还在书上')
  assert.equal(Number(row.retired_at), 0, '没有撤回时间')
  assert.equal(
    Number((db.prepare('SELECT count(*) AS n FROM faults WHERE state = 3').get() as { n: number }).n),
    0,
    '回收站里一条都没有',
  )

  // The one thing the tool still does is the correction to a wording, and it is unaffected.
  const twoLines = saveAttribution(db, {
    error: 'NO-RETIRE 两句\nNO-RETIRE 第二句',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  })
  const dropped = (await maintain.execute(
    { action: 'dropWording', id: twoLines.id, lines: ['NO-RETIRE 第二句'], target: 'wording' },
    exec(),
  )) as any
  assert.equal(dropped.ok, true, '删一条原文仍然可以')
})

test('dropWording files a removal, and only a person accepting it takes the line out', async () => {
  closeStores()
  const { maintain, lookup } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'DROP-ONE\nDROP-TWO',
    cause: '两句原文是一条故障',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)

  const wrong = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['不在这行上'], target: 'wording' },
    exec(),
  )) as any
  assert.equal(wrong.ok, false)
  assert.match(wrong.error, /没有这几行/)

  // The call files the removal; it does not perform it.
  const done = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['DROP-TWO'], target: 'wording' },
    exec(),
  )) as any
  assert.equal(done.ok, true)
  assert.equal(done.dropped, 'DROP-TWO')
  assert.equal(done.pending, true, '它是在等，不是在删')
  const held = db.prepare('SELECT error FROM faults WHERE id = ?').get(saved.id) as any
  assert.equal(held.error, 'DROP-ONE\nDROP-TWO', '正文一个字没动')
  const waiting = db.prepare('SELECT error, state FROM faults WHERE parent_id = ?').get(saved.id) as any
  assert.equal(waiting.state, 4, '删除请求挂在 4 号子行上')
  assert.equal(waiting.error, 'wording:DROP-TWO')

  // Still answers, because nothing has been accepted yet.
  assert.equal(answerAt(await lookup.execute({ query: 'DROP-TWO' }, exec())).hit, true, '确认前原文还在')

  // One waiting deletion at a time: a second one waits for the first to be settled.
  const second = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['DROP-ONE'], target: 'wording' },
    exec(),
  )) as any
  assert.match(second.error, /已经挂着一个待确认的删除/)
})

test('a wording a model filed can be taken back, and every waiting column reads back', async () => {
  closeStores()
  const { propose, lookup } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'TAKEBACK-ONE 原文一句',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)
  const { setPendingWording, setPendingCause, setPendingEvidence, setPendingDelete } =
    await import('../src/db/pending-changes.ts')

  // Every column at once: a caller that filed has to be able to read back what it filed. The evidence column was
  // the one that went missing -- the write path had it and this read did not.
  setPendingWording(db, saved.id, 'TAKEBACK-TWO 提错的一句')
  setPendingCause(db, saved.id, '更准的原因')
  setPendingEvidence(db, saved.id, '日志一行')
  setPendingDelete(db, saved.id, 'wording', ['TAKEBACK-ONE 原文一句'])
  const read = (await lookup.execute({ mode: 'entry', id: saved.id }, exec())) as any
  assert.equal(read.answer.pendingWording, 'TAKEBACK-TWO 提错的一句')
  assert.equal(read.answer.pendingCause, '更准的原因')
  assert.equal(read.answer.pendingEvidence, '日志一行', '证据也读得到')
  assert.equal(read.answer.pendingDelete, 'wording:TAKEBACK-ONE 原文一句', '待删也读得到')

  // Taking one back: dropWording cannot do it, because it reads the answer's own text and a waiting wording is not
  // there. Only that column goes; the cause, the source and the removal stay.
  const back = (await propose.execute({ entries: [{ id: saved.id, error: '' }] }, exec())) as any
  assert.equal(back.ok, true)
  assert.equal(back.entries[0].withdrawn, 'TAKEBACK-TWO 提错的一句')
  const after = getAttribution(db, saved.id)!
  assert.equal(after.pendingWording, '', '那一句不再等着')
  assert.equal(after.pendingCause, '更准的原因', '同一子行上的原因没动')
  assert.equal(after.error, 'TAKEBACK-ONE 原文一句', '正文一个字没动')

  // Nothing waiting is not a failure: the state the caller wanted is the state it gets.
  const none = (await propose.execute({ entries: [{ id: saved.id, error: '' }] }, exec())) as any
  assert.equal(none.ok, true)
  assert.equal(none.entries[0].state, 'unchanged')

  // A non-empty wording is still an append, never a rewrite of what a person confirmed.
  await propose.execute({ entries: [{ id: saved.id, error: 'TAKEBACK-ONE 原文一句 换种说法' }] }, exec())
  assert.equal(getAttribution(db, saved.id)!.error, 'TAKEBACK-ONE 原文一句', '原文没有被改写')
})

test('a deletion removes one copy, not every line that reads the same', async () => {
  closeStores()
  const db = storeFor(exec())
  // The real book has no row with a repeated line today, so this is the case the code has to survive rather than
  // one it meets: two copies of one sentence, and a request that named that sentence.
  const saved = saveAttribution(db, {
    error: 'REPEAT-LINE\nREPEAT-LINE\nREPEAT-OTHER',
    cause: '三行，前两行相同',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)

  const { acceptDeletion } = await import('../src/db/approve.ts')
  const { setPendingDelete } = await import('../src/db/pending-changes.ts')
  setPendingDelete(db, saved.id, 'wording', ['REPEAT-LINE'])
  acceptDeletion(db, saved.id)

  const row = db.prepare('SELECT error FROM faults WHERE id = ?').get(saved.id) as any
  assert.equal(String(row.error), 'REPEAT-LINE\nREPEAT-OTHER', '只删掉一处，另一处还在')
})

test('dropping, deleting or withdrawing clears the waiting deletion too', async () => {
  closeStores()
  const db = storeFor(exec())
  const { rejectProposal, deleteAttribution } = await import('../src/db/approve.ts')
  const { setPendingDelete } = await import('../src/db/pending-changes.ts')
  const { retireBlocked } = await import('../src/db/retire.ts')
  const { getAttribution } = await import('../src/db/entries.ts')

  // 放弃 has to take the deletion with it. Left behind, it would lock the row out of every editor for good.
  const dropped = saveAttribution(db, {
    error: 'GAP-A\nGAP-B',
    cause: 'x',
    solution: ['s'],
    tags: 'app',
    state: 1,
  } as any)
  setPendingDelete(db, dropped.id, 'wording', ['GAP-B'])
  rejectProposal(db, dropped.id)
  assert.equal(getAttribution(db, dropped.id)!.pendingDelete, '', '放弃之后没有待删了')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(dropped.id) as any).n,
    0,
    '子行清干净',
  )

  // Deleting the answer must not leave a child pointing at a row that is gone.
  const removed = saveAttribution(db, {
    error: 'GAP-C\nGAP-D',
    cause: 'x',
    solution: ['s'],
    tags: 'app',
    state: 1,
  } as any)
  setPendingDelete(db, removed.id, 'wording', ['GAP-D'])
  deleteAttribution(db, removed.id)
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(removed.id) as any).n,
    0,
    '整条删掉时子行跟着走',
  )

  // A waiting deletion blocks a withdrawal the way a waiting change does: there would be nothing left to settle.
  const held = saveAttribution(db, {
    error: 'GAP-E\nGAP-F',
    cause: 'x',
    solution: ['s'],
    tags: 'app',
    state: 1,
  } as any)
  setPendingDelete(db, held.id, 'wording', ['GAP-F'])
  assert.equal(retireBlocked(db, held.id), 'has-child', '挂着待删时不许撤回')
})

test('one press runs the deletion before the addition, so neither loses the other', async () => {
  closeStores()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'ORDER-KEEP\nORDER-DROP',
    cause: '一条同时挂着删除和新增',
    solution: ['保留的步骤'],
    tags: 'app',
    state: 1,
  } as any)

  const { acceptProposal, acceptDeletion } = await import('../src/db/approve.ts')
  const { setPendingDelete, setPendingRemedy } = await import('../src/db/pending-changes.ts')
  // Both halves on one answer: a deletion of a wording line, and a new step waiting beside it.
  setPendingDelete(db, saved.id, 'wording', ['ORDER-DROP'])
  setPendingRemedy(db, saved.id, ['新增的步骤'])

  // What confirmAttribution does, in the order it does it.
  assert.equal(acceptDeletion(db, saved.id)?.removed, 1, '删除先跑')
  acceptProposal(db, saved.id)

  const after = getAttribution(db, saved.id)!
  assert.equal(String(after.error), 'ORDER-KEEP', '那行删掉了，另一行还在')
  assert.deepEqual(after.solution, ['保留的步骤', '新增的步骤'], '新增的步骤照样并进来')
  assert.equal(after.pendingDelete, '', '两个子行都清了')
  assert.deepEqual(after.proposal, [], '没有东西还挂着')
})

test('a step can be filed for removal, and accepting it takes that step out', async () => {
  closeStores()
  const { maintain } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'STEP-DROP 这一条',
    cause: '三步里第二步是错的',
    solution: ['第一步', '第二步错的', '第三步'],
    tags: 'app',
    state: 1,
  } as any)

  // A step is checked against the solutions, not the raw error.
  const wrong = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['不在步骤里'], target: 'solution' },
    exec(),
  )) as any
  assert.equal(wrong.ok, false)
  assert.match(wrong.error, /解决方案里没有这几行/)

  const filed = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['第二步错的'], target: 'solution' },
    exec(),
  )) as any
  assert.equal(filed.ok, true)
  assert.equal(filed.pending, true)
  const held = getAttribution(db, saved.id)!
  assert.deepEqual(held.solution, ['第一步', '第二步错的', '第三步'], '正文一步没少')
  assert.equal(held.pendingDelete, 'solution:第二步错的')

  confirmAttribution(db, saved.id)
  assert.deepEqual(getAttribution(db, saved.id)!.solution, ['第一步', '第三步'], '采纳后那一步没了')
})

test('confirming an answer runs a waiting deletion, and the line stops answering', async () => {
  closeStores()
  const { maintain, lookup } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'DROP-A\nDROP-B',
    cause: '两句是一条',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)
  ;(await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['DROP-B'], target: 'wording' },
    exec(),
  )) as any

  confirmAttribution(db, saved.id)

  const row = db.prepare('SELECT error FROM faults WHERE id = ?').get(saved.id) as any
  assert.equal(row.error, 'DROP-A', '采纳后那一行没了')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(saved.id) as any).n,
    0,
    '删除子行也跟着清掉',
  )
  assert.equal(answerAt(await lookup.execute({ query: 'DROP-B' }, exec())).hit, false, '旧问法不再作答')
})

test('a batch withdrawal names the rows a waiting change holds back', async () => {
  closeStores()
  const { propose } = tools()
  const db = storeFor(exec())
  const plain = saveAttribution(db, {
    error: 'BULK-PLAIN',
    cause: '没有挂改动的',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)
  const held = saveAttribution(db, {
    error: 'BULK-HELD',
    cause: '挂着待确认改动的',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)
  await propose.execute(
    { entries: [{ error: 'BULK-HELD', cause: '补一步', solution: ['新的一步'], tags: ['平台:dsh'] }] },
    exec(),
  )

  const out = bulkRetireFor(exec(), [plain.id, held.id])
  assert.equal(out.retired, 1, 'the settling row goes')
  assert.deepEqual(out.skipped, [held.id], 'the held one stays, as a skipped id')
  assert.deepEqual(out.heldBackByPending, [held.id], 'and as the reason it stayed, not just a count')

  // The panel's sentence is built from that field, so the number it shows is the number of held rows.
  const live = db
    .prepare('SELECT id FROM faults WHERE state = 1 AND id IN (?, ?) ORDER BY id')
    .all(plain.id, held.id) as { id: number }[]
  assert.deepEqual(
    live.map((row) => row.id),
    [held.id],
    'the held row is still a live answer with its child',
  )
})

test('a row holding only a waiting deletion can be ignored', async () => {
  closeStores()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'DEL-ONLY-A\nDEL-ONLY-B',
    cause: '挂着待删除',
    solution: ['一步'],
    tags: '平台:dsh',
    state: 1,
  } as any)
  const { rejectAttribution: rejectAttributionNow } = await import('../src/db/approve.ts')
  const { setPendingDelete } = await import('../src/db/pending-changes.ts')
  const { getAttribution } = await import('../src/db/entries.ts')
  setPendingDelete(db, saved.id, 'wording', ['DEL-ONLY-B'])
  assert.equal(rejectAttributionNow(db, saved.id), true, 'only a deletion child still counts as waiting')
  assert.equal(getAttribution(db, saved.id)!.pendingDelete, '', 'the deletion is gone')
  assert.equal(getAttribution(db, saved.id)!.error, 'DEL-ONLY-A\nDEL-ONLY-B', 'the row itself is untouched')
})

test('a waiting deletion alone blocks withdrawal and is not counted as retired', async () => {
  closeStores()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'DEL-HELD-A\nDEL-HELD-B',
    cause: '挂着待删除',
    solution: ['一步'],
    tags: '平台:dsh',
    state: 1,
  } as any)
  const { setPendingDelete } = await import('../src/db/pending-changes.ts')
  const { retireAttribution: retireAttributionNow } = await import('../src/db/retire.ts')
  setPendingDelete(db, saved.id, 'wording', ['DEL-HELD-B'])
  assert.equal(retireBlocked(db, saved.id), 'has-child', 'a deletion child blocks withdrawal')
  assert.equal(retireAttributionNow(db, saved.id), false, 'the SQL must block on the deletion child too')
  assert.equal((db.prepare('SELECT state FROM faults WHERE id = ?').get(saved.id) as any).state, 1, 'row stays live')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(saved.id) as any).n,
    1,
    'the deletion child is kept, not orphaned',
  )

  const out = bulkRetireFor(exec(), [saved.id])
  assert.equal(out.retired, 0, 'a held row is not counted as retired')
  assert.deepEqual(out.skipped, [saved.id])
  assert.deepEqual(out.heldBackByPending, [saved.id])
})

test('an unknown action is refused by name instead of doing nothing', async () => {
  closeStores()
  const { maintain } = tools()
  const out = (await maintain.execute({ action: 'delete', id: 1 }, exec())) as any
  assert.equal(out.ok, false)
  assert.match(out.error, /只能是 dropWording/)
})

test('a withdrawn row is still findable, is never an answer, and comes back only by a press', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'WITHDRAWN-1 这个错误见过，但方案被撤了',
    cause: '旧的诊断',
    solution: ['旧的一步'],
    tags: 'app',
    state: 1,
  })
  retireAttribution(db, saved.id)

  // One: meeting the same wording again must not read as "never seen it". The answer is still nothing -- the
  // conclusion is exactly what a person took away -- but the row is named.
  const again = (await lookup.execute({ query: 'WITHDRAWN-1 这个错误见过，但方案被撤了' }, exec())) as any
  const answer = answerAt(again)
  assert.equal(answer.hit, false, '撤回的行不作答')
  assert.equal((answer.entries ?? []).length, 0, '也不混进答案')
  assert.equal((answer.withdrawn ?? []).length, 1, '但要说这里见过这句话')
  assert.equal(answer.withdrawn[0].id, saved.id)
  assert.equal(answer.withdrawn[0].retired, true)
  assert.doesNotMatch(JSON.stringify(answer.withdrawn), /旧的一步/, '指针里不带方案')

  // Two: a model may add a fix beside it, and that proposal waits like any other -- nothing is revived here.
  const filed = (await propose.execute(
    { entries: [{ error: 'WITHDRAWN-1 这个错误见过，但方案被撤了', cause: '新的诊断', solution: ['新的一步'] }] },
    exec(),
  )) as any
  assert.equal(filed.ok, true)
  assert.equal(filed.entries[0].retired, true, '返回里说清它落在一条已撤回的行上')
  assert.equal(filed.entries[0].confirmed, false, '不因为提了方案就恢复')
  const child = db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ? AND state = 2').get(saved.id) as {
    n: number
  }
  assert.equal(Number(child.n), 1, '方案挂在子行上等人')
  assert.equal(
    Number((db.prepare('SELECT state FROM faults WHERE id = ?').get(saved.id) as { state: number }).state),
    3,
    '条目还在回收站里',
  )

  // Three: 保存 is the only thing that brings it back, and it takes the waiting fix with it.
  assert.equal(confirmAttribution(db, saved.id), true, '人点保存就是恢复')
  const back = db.prepare('SELECT state, retired_at, solution FROM faults WHERE id = ?').get(saved.id) as {
    state: number
    retired_at: number
    solution: string
  }
  assert.equal(Number(back.state), 1, '回到故障列表')
  assert.equal(Number(back.retired_at), 0, '撤回时间清掉')
  assert.deepEqual(JSON.parse(back.solution), ['旧的一步', '新的一步'], '新方案并进去了')
})

test('a host without a tools service loads without throwing', () => {
  const ctx: any = {
    get: (): undefined => undefined,
    effect: (): void => {},
    inject: (_n: string[], cb: (s: any) => void) => cb(ctx),
    logger: { error() {}, warn() {} },
  }
  apply(ctx)
})

test('a miss shows the waiting proposal as unconfirmed, and a hit only once it is accepted', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const miss = answerAt(await lookup.execute({ query: 'PKG-4242' }, exec()))
  assert.match(miss.note, /faultbook_propose/, '未命中要提示怎么把它记下来')
  assert.match(miss.note, /not a reason to attach/, '未命中不是挂措辞的时机')
  assert.equal(miss.hit, false)

  const offered = await propose.execute(
    {
      entries: [
        {
          error: 'PKG-4242',
          cause: '依赖版本冲突',
          solution: ['先 pnpm update', '再重装'],
          evidence: 'log: E pnpm resolve failed',
        },
      ],
    },
    exec(),
  )
  assert.equal(offered.ok, true)
  assert.equal(offered.entries[0].state, 'new')
  assert.match(offered.note, /panel/)
  assert.ok(existsSync(join(workspace, DB_DIR, DB_FILE)), 'the table lands in the session workspace')

  // The waiting conclusion is shown with its wording -- hiding it is what made a caller repeat itself --
  // but it is not an answer, and the note says so.
  const waiting = answerAt(await lookup.execute({ query: 'PKG-4242' }, exec()))
  assert.equal(waiting.hit, false, '未确认的结论不算命中')
  assert.equal(waiting.proposed.length, 1)
  assert.equal(waiting.proposed[0].cause, '依赖版本冲突')
  assert.deepEqual(waiting.proposed[0].solution, ['先 pnpm update', '再重装'])
  assert.equal(waiting.proposed[0].evidence, 'log: E pnpm resolve failed')
  assert.match(waiting.note, /unconfirmed/)

  // Being offered as a proposal is not a use: the row's count does not move.
  const db = storeFor(exec())
  const hits = () =>
    Number(
      (db.prepare("SELECT hit_count FROM faults WHERE error = 'PKG-4242'").get() as { hit_count: number }).hit_count,
    )
  assert.equal(hits(), 1)

  // Accepted, the same question is answered, and the guess is gone. The label is required for confirmation,
  // so it is added the way a person would: fill the empty label box, then save.
  const id = Number((db.prepare("SELECT id FROM faults WHERE error = 'PKG-4242'").get() as { id: number }).id)
  assert.equal(confirmAttribution(db, id), false, '没有标签时确认被拒')
  updateAttribution(db, id, { tags: 'app' })
  assert.equal(confirmAttribution(db, id), true, '补上标签后确认成功')
  const answered = answerAt(await lookup.execute({ query: 'PKG-4242' }, exec()))
  assert.equal(answered.hit, true)
  assert.equal(answered.proposed, undefined)
})

test('search answers a sentence by its words, not only by the whole string', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'SEARCH-5 导出预览页标题与封面数字重叠',
    cause: '预览页缺少分隔',
    solution: ['给预览页加分隔线'],
    state: 1,
    tags: 'app',
  })
  // The sentence is not a substring of the row; the word cut is what turns it into a hit in the list.
  const reply = (await lookup.execute(
    { mode: 'browse', query: '导出预览的时候，标题和封面上的数字重在一起了' },
    exec(),
  )) as any
  assert.equal(reply.ok, true)
  assert.ok(reply.total >= 1, 'the row is counted')
  assert.ok(reply.results.length > 0, 'the sentence finds the row by its words')
})

test('omitting mode answers a single query sentence instead of browsing', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'NOMODE-3 批量删除后列表仍显示已删行',
    cause: '列表没有按回收站过滤',
    solution: ['列表查询加上回收站条件'],
    state: 1,
    tags: 'app',
  })
  // No mode and one sentence: the form says "a question", so it must answer, not return a browse list.
  const reply = (await lookup.execute({ query: '批量删除之后，列表里还显示着已经删掉的行' }, exec())) as any
  assert.ok(Array.isArray(reply.answers), 'the answer form, not the browse list')
  const answer = answerAt(reply)
  assert.equal(answer.hit, true, 'a one-sentence query answers without mode')
})

test('a confirmed answer carries its pending neighbours, marked unconfirmed', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'PENDING-42C 安装权限被拒时先查清单',
    cause: '已确认的原因',
    solution: ['已确认的步骤'],
    state: 1,
    tags: 'app',
  })
  saveAttribution(db, {
    error: 'PENDING-42C 安装权限被拒先查清单再逐条申请',
    cause: '待确认的原因',
    solution: ['待确认的步骤'],
    state: 0,
    tags: 'app',
  })
  const reply = answerAt(await lookup.execute({ query: 'PENDING-42C 安装权限被拒时先查清单' }, exec()))
  assert.equal(reply.hit, true)
  assert.equal('state' in reply.answers[0], false, 'an answer is confirmed by definition; the field is not sent')
  assert.equal(reply.pending.length, 1, 'the pending row on the same fault comes back with it')
  assert.equal(reply.pending[0].state, 0, 'the pending row is marked unconfirmed')
  assert.equal(reply.pending[0].cause, '待确认的原因')
  assert.match(reply.pendingNote, /unconfirmed/, 'the note says which list the row is on')
})

test('a draft with no answer never rides along as a pending candidate', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'DRAFT-42 录音权限被拒绝',
    cause: '已确认的原因',
    solution: ['已确认的步骤'],
    state: 1,
    tags: 'app',
  })
  // Written straight in: saveAttribution would merge a wording this close into the confirmed row, and the
  // point here is a draft row that exists beside it.
  db.prepare("INSERT INTO faults (error, cause, solution, tags, state) VALUES (?, ?, '[]', 'app', 0)").run(
    'DRAFT-42 录音权限被拒绝的做法',
    '待补充：从一条未命中的问法起草',
  )
  const draft = {
    id: Number(
      (db.prepare("SELECT id FROM faults WHERE error = 'DRAFT-42 录音权限被拒绝的做法'").get() as { id: number }).id,
    ),
  }
  const reply = answerAt(await lookup.execute({ query: 'DRAFT-42 录音权限被拒绝' }, exec()))
  assert.equal(reply.hit, true)
  assert.ok(
    !(reply.pending ?? []).some((row: { id: number }) => row.id === draft.id),
    '没有步骤的草稿不能作为待确认候选交给模型',
  )

  // Once someone fills the fix in, the same row is a candidate: no state is moved, the solution are the filter.
  updateAttribution(db, draft.id, { cause: '根因', solution: ['补上的步骤'] })
  const after = answerAt(await lookup.execute({ query: 'DRAFT-42 录音权限被拒绝' }, exec()))
  assert.ok(
    (after.pending ?? []).some((row: { id: number }) => row.id === draft.id),
    '补上答案后才作为候选出现',
  )
})

test('a retired row is not a waiting proposal: it stays out of pending[]', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  const kept = saveAttribution(db, {
    error: 'RETIRE-9 自绘底部浮层标题与说明压在页面内容上',
    cause: '自绘浮层缺少背景',
    solution: ['给浮层加不透明底'],
    state: 1,
    tags: 'app',
  })
  const retired = saveAttribution(db, {
    error: 'RETIRE-9 底部浮层文字与页面数字叠在一起',
    cause: '两层文字叠在一处',
    solution: ['调整间距'],
    state: 1,
    tags: 'app',
  })
  assert.notEqual(retired.id, kept.id, 'the two wordings have to be two rows for this test')
  // A retired row keeps `state = 0`; the old scope said only `state = 0` and handed it back as waiting.
  retireAttribution(db, retired.id)
  const reply = answerAt(await lookup.execute({ query: 'RETIRE-9 底部浮层标题和页面数字叠在一起' }, exec()))
  assert.equal(reply.hit, true, 'the live row answers')
  const pending = (reply.pending ?? []) as { id: number }[]
  assert.ok(
    !pending.some((row) => row.id === retired.id),
    'a row the user retired is not on the 待确认 list, so it cannot come back as a waiting proposal',
  )
})

test('a low-match wording can be attached to the confirmed row it belongs to', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'OVPM-77 安装时权限申请被拒，看不到弹窗',
    cause: '权限没声明',
    solution: ['在 module.json5 声明权限'],
    state: 1,
    tags: 'app',
  })
  // The table does not answer this wording yet; `near` shows the row it belongs to.
  const wording = 'OVPM-77 权限申请拒绝'
  const miss = answerAt(await lookup.execute({ query: wording }, exec()))
  assert.equal(miss.hit, false)
  const candidates = [...((miss.near ?? []) as { id: number }[]), ...((miss.suggested ?? []) as { id: number }[])]
  assert.ok(
    candidates.some((row) => row.id === saved.id),
    'a near or suggested row is what gives the caller something to choose',
  )
  assert.match(miss.note, /faultbook_propose/, '未命中要提示怎么把这句话记下来')

  const attached = (await propose.execute({ entries: [{ id: saved.id, error: wording }] }, exec())) as any
  assert.equal(attached.ok, true)
  assert.equal(attached.entries[0].state, 'wording')
  // It waits now, like an increment: the writing was not a person's decision, and the queue is where a decision
  // is made. The answer's own wording is untouched until somebody accepts it.
  assert.equal(attached.entries[0].pending, true, '返回里说清它还在等确认')
  assert.match(String(attached.note), /waiting for the user/, 'note 先说等待')
  assert.match(String(attached.note), /Do not re-read it expecting a hit/, '并说明重查会 miss 且不是失败')
  const held = answerAt(await lookup.execute({ query: wording }, exec()))
  assert.equal(held.hit, false, '确认之前这句话还不作答')
  assert.equal(getAttribution(db, saved.id)!.error.split('\n').length, 1, '父条目的原始错误没被改')
  const waitingRow = getAttribution(db, saved.id)!
  assert.equal(waitingRow.pendingWording, wording, '子行带着这句新问法')
  assert.equal(
    Number((db.prepare('SELECT state FROM faults WHERE parent_id = ?').get(saved.id) as { state: number }).state),
    2,
    '它挂在子行上，和待确认的步骤同一个位置',
  )

  // The same sentence again changes nothing, and a sentence about another fault is refused by name.
  const again = (await propose.execute({ entries: [{ id: saved.id, error: wording }] }, exec())) as any
  assert.equal(again.entries[0].state, 'unchanged')
  const unrelated = (await propose.execute(
    { entries: [{ id: saved.id, error: 'zzz 完全无关的构建脚本报错 xyz' }] },
    exec(),
  )) as any
  assert.equal(unrelated.ok, false)
  assert.match(unrelated.rejected[0].error, /没有共同词/)

  // A person accepts it in the panel: the sentence joins the row's own wordings, and the row answers with it.
  assert.equal(confirmAttribution(db, saved.id), true)
  assert.equal(getAttribution(db, saved.id)!.error.split('\n').length, 2, '确认后父条目才多出这一行')
  assert.equal(getAttribution(db, saved.id)!.pendingWording, '', '子行处理完就没了')
  const accepted = answerAt(await lookup.execute({ query: wording }, exec()))
  assert.equal(accepted.hit, true, '确认之后这句话按原文命中')
})

test('the branch a confirmed row takes is decided by what the call carries', async () => {
  closeStores()
  const { propose } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'TAGPATH-1 构建产物没有签名',
    cause: '没有配置签名',
    solution: ['配置签名'],
    tags: 'app',
    state: 1,
  })
  const filed = (entry: Record<string, unknown>) => propose.execute({ entries: [{ id: saved.id, ...entry }] }, exec())

  // Evidence and a cause both wait on the child row beside the labels now: nothing refused here, the row
  // keeps its own text until a person accepts.
  {
    const answer = (await filed({ tags: ['API 22'], evidence: '日志' })) as any
    assert.equal(answer.ok, true, 'evidence 跟着标签一起进队')
    assert.equal(answer.entries[0].pending, true)
  }
  assert.equal(getAttribution(db, saved.id)!.pendingEvidence, '日志', '证据挂在子行上')

  {
    const answer = (await filed({ tags: ['API 21'], cause: '换个原因' })) as any
    assert.equal(answer.ok, true, '原因跟着标签一起进队，不再拒绝')
    assert.equal(answer.entries[0].pending, true)
  }
  // Both labels queued: nothing is refused for riding along with evidence any more.
  assert.deepEqual(getAttribution(db, saved.id)!.pendingTags, ['API 22', 'API 21'])
  assert.equal(getAttribution(db, saved.id)!.pendingCause, '换个原因', '原因挂在子行上等人确认')

  const alone = (await filed({ tags: ['API 20'] })) as any
  assert.equal(alone.ok, true, '只带 tags 的这一条要走进标签分支')
  assert.equal(alone.entries[0].state, 'tags')
  // Labels accumulate on the waiting row; the one filed above is still there.
  assert.deepEqual(getAttribution(db, saved.id)!.pendingTags, ['API 22', 'API 21', 'API 20'])

  // A cause alone lands the same way, and the answer's own text is untouched.
  const cause = (await filed({ cause: '换个原因' })) as any
  assert.equal(cause.ok, true, '只带原因也进待确认，不拒绝')
  assert.equal(getAttribution(db, saved.id)!.cause, '没有配置签名', '正文一个字没动')
  const solution = (await filed({ solution: ['再补一步'] })) as any
  assert.equal(solution.ok, true, '步骤照旧可以追加')
})

test('a cause a model proposes waits on the child row, and the answer keeps its own', async () => {
  closeStores()
  const { propose } = tools()
  const db = storeFor(exec())
  const confirmed = saveAttribution(db, {
    error: 'CAUSE-WAIT 签名失败',
    cause: '证书过期',
    solution: ['重签'],
    tags: 'app',
    state: 1,
  })

  // The whole point of opening this path: a model that found a better diagnosis files it, and a person decides.
  // It never replaces the recorded one on the way in.
  const filed = (await propose.execute(
    { entries: [{ id: confirmed.id, cause: '证书过期，且 profile 没有这台设备' }] },
    exec(),
  )) as any
  assert.equal(filed.ok, true, '原因不再被拒')
  assert.equal(filed.entries[0].pending, true, '它是在等，不是在答')
  assert.equal(getAttribution(db, confirmed.id)!.cause, '证书过期', '正文的原因一个字没动')
  assert.equal(
    getAttribution(db, confirmed.id)!.pendingCause,
    '证书过期，且 profile 没有这台设备',
    '新的那条挂到了子行上',
  )

  // Filed again with the same sentence: nothing changes, and nothing is rejected.
  const again = (await propose.execute(
    { entries: [{ id: confirmed.id, cause: '证书过期，且 profile 没有这台设备' }] },
    exec(),
  )) as any
  assert.equal(again.ok, true, '同一句再提不报错')
  assert.equal(again.entries[0].pending, undefined, '没有新东西在等')

  // One waiting cause at a time: a person has to settle the first before a second lands.
  const second = (await propose.execute({ entries: [{ id: confirmed.id, cause: '另一个说法' }] }, exec())) as any
  assert.equal(second.ok, false, '已经挂着一条待确认原因时，第二条要等')
  assert.match(String(second.rejected[0].error), /已经挂着/)
})

test('a proposal on a known fault attaches solution instead of opening a row', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const known = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec()))
  assert.equal(known.hit, true)

  const db = storeFor(exec())
  const parentId = () =>
    Number((db.prepare("SELECT id FROM faults WHERE error LIKE 'esbuild 产物搜不到中文%'").get() as { id: number }).id)
  const pending = () => waitingSteps(db, parentId())
  const before = pending()
  const attached = await propose.execute(
    { entries: [{ error: 'esbuild 产物搜不到中文', cause: '再说一遍根因', solution: ['再写一遍步骤'] }] },
    exec(),
  )
  assert.equal(attached.ok, true)
  assert.equal(attached.entries[0].state, 'attached')
  const after = pending()
  assert.notDeepEqual(after, before, '新步骤挂在已确认的那条上等复核')
  assert.ok(after.includes('再写一遍步骤'))

  // The same solution again add nothing: an increment is queued once.
  await propose.execute(
    { entries: [{ error: 'esbuild 产物搜不到中文', cause: '再说一遍根因', solution: ['再写一遍步骤'] }] },
    exec(),
  )
  assert.deepEqual(pending(), after)
})

test('a fault the lookup cannot answer is what fills the pending list, once', async () => {
  closeStores()
  const { lookup, propose } = tools()
  assert.equal(answerAt(await lookup.execute({ query: 'PKG-7777' }, exec())).hit, false)

  const first = await propose.execute(
    { entries: [{ error: 'PKG-7777', cause: '依赖源不可达', solution: ['换源'] }] },
    exec(),
  )
  assert.equal(first.entries.length, 1)

  // Another wording of the same fault transliterates to the same code, so it waits on the same row.
  await propose.execute(
    {
      entries: [
        {
          error: "TypeError: Cannot read properties of undefined (reading 'type') at D:/work/a.js:3",
          cause: '断言越界',
          solution: ['打印结构'],
        },
      ],
    },
    exec(),
  )
  await propose.execute(
    {
      entries: [
        { error: "Cannot read properties of undefined (reading 'type')", cause: '断言越界', solution: ['改断言'] },
      ],
    },
    exec(),
  )
  const db = storeFor(exec())
  const n = Number((db.prepare("SELECT count(*) AS n FROM faults WHERE cause = '断言越界'").get() as { n: number }).n)
  assert.equal(n, 1, '同一个规范码只留一条待确认')
})

test('the answer says where each finding went, and a repeat is not a write', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const finding = { error: 'STATE-1', cause: '第一次见到', solution: ['一步'] }

  const first = await propose.execute({ entries: [finding] }, exec())
  assert.equal(first.entries[0].state, 'new')

  // The waiting row already says exactly this: nothing is written, and the answer says so instead of
  // claiming a second record.
  const repeat = await propose.execute({ entries: [finding] }, exec())
  assert.equal(repeat.entries[0].state, 'unchanged')

  // A step the pending row does not carry is a real change; it is still on the 待确认 list, not attached anywhere.
  const grown = await propose.execute({ entries: [{ ...finding, solution: ['一步', '两步'] }] }, exec())
  assert.equal(grown.entries[0].state, 'pending')

  // The row names its proposer: without it the panel's provenance falls back to 「人工确认」 and a
  // machine's claim reads as a person's own entry.
  const source = (
    storeFor(exec()).prepare("SELECT source FROM faults WHERE error = 'STATE-1'").get() as { source: string }
  ).source
  assert.equal(source, '模型提议')

  // A lookup that misses shows the proposal, so the caller does not propose it twice.
  const miss = answerAt(await lookup.execute({ query: 'STATE-1' }, exec()))
  assert.equal(miss.hit, false)
  assert.equal(miss.proposed.length, 1)
  assert.ok(miss.proposed[0].cause, '候选带原因')
})

test('a proposal can carry what it rests on, and the panel card reads it back', async () => {
  closeStores()
  const { propose } = tools()
  const evidence = 'log: E 03-13 10:02:11 install sign info inconsistent, bundle tmp_1234'
  await propose.execute(
    {
      entries: [{ error: 'EVID-1', cause: '签名配置与安装包不一致', solution: ['重新签名'], evidence }],
    },
    exec(),
  )
  const db = storeFor(exec())
  const id = Number((db.prepare("SELECT id FROM faults WHERE error = 'EVID-1'").get() as { id: number }).id)
  assert.equal(getAttribution(db, id)?.evidence, evidence)

  // A later proposal without evidence does not erase the basis that is on file.
  await propose.execute(
    { entries: [{ error: 'EVID-1', cause: '签名配置与安装包不一致', solution: ['重新签名'] }] },
    exec(),
  )
  assert.equal(getAttribution(db, id)?.evidence, evidence)
})

test('a raw error is asked in the same field', async () => {
  closeStores()
  const { lookup } = tools()
  // A raw error: matched on its wording, no code stands between the caller and the row.
  const byText = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec()))
  assert.equal(byText.hit, true)
  assert.ok(byText.answers.length > 0)

  // Nothing asked: the answer says so instead of guessing.
  const empty = await lookup.execute({}, exec())
  assert.equal(empty.ok, false)
  assert.match(String(empty.error), /browse\|pending\|missed/)
})

test('a seeded error hits through the tool, with solution as an array', async () => {
  closeStores()
  const { lookup } = tools()
  const hit = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec()))
  assert.equal(hit.hit, true)
  assert.ok(String(hit.answers[0].error).includes('esbuild 产物搜不到中文'))
  assert.ok(Array.isArray(hit.answers[0].solution))
  assert.ok(hit.answers[0].solution.length > 0)
  assert.equal(typeof hit.answers[0].cause, 'string')
})

test('a two-character Chinese search reaches the LIKE fallback through the tool', async () => {
  closeStores()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'PWB-SIGN 插件签名校验失败',
    cause: '缺少签名文件',
    solution: ['补齐签名'],
    state: 1,
    tags: 'dsh',
  })
  const { lookup } = tools()
  const hit = answerAt(await lookup.execute({ query: '签名' }, exec()))
  assert.equal(hit.hit, true)
  assert.ok(hit.answers.length > 0, '签名 should reach a row')
})
test('a lookup can be narrowed to one domain', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  const saved = saveAttribution(db, {
    error: 'DOMAIN-ALPHA 只在这一类',
    cause: 'alpha 的原因',
    solution: ['alpha 的步骤'],
    tags: 'alpha',
    state: 1,
  })
  assert.equal(String(getAttribution(db, saved.id)!.tags).split('\n')[0], 'alpha')
  saveAttribution(db, {
    error: 'DOMAIN-BETA 只在这一类',
    cause: 'beta 的原因',
    solution: ['beta 的步骤'],
    tags: 'beta',
    state: 1,
  })
  const alpha = answerAt(
    await lookup.execute({ query: 'DOMAIN-ALPHA 只在这一类', tags: ['alpha'], compact: false }, exec()),
  )
  assert.equal(alpha.hit, true)
  assert.deepEqual(alpha.answers[0].tags, ['alpha'], '答案带回全部标签，首行是分类')
  assert.equal(alpha.tagsIgnored, undefined, '标签对得上时不标注')
  // A tag the row does not carry is a preference, not a gate: the wording still answers, and the answer says
  // the tag was dropped. Browsing with a tag (the search call below) is still a strict filter.
  const beta = answerAt(await lookup.execute({ query: 'DOMAIN-ALPHA 只在这一类', tags: ['beta'] }, exec()))
  assert.equal(beta.hit, true, '标签写错不该把能命中的原始错误变成未命中')
  assert.deepEqual(beta.tagsIgnored, ['beta'])
  assert.match(beta.tagsIgnoredNote, /outside them/, '放宽要用一句话说出来，不能只靠一个数组')
  assert.equal(alpha.tagsIgnoredNote, undefined, '标签对得上就不带这句')
  const search = (await lookup.execute({ mode: 'browse', query: 'DOMAIN', tags: ['beta'] }, exec())) as any
  assert.equal(search.total, 1)
  assert.deepEqual(
    search.results.map((row: any) => row.tags[0]),
    ['beta'],
  )
})

test('a lookup can be narrowed by several labels at once, and the list is checked', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'BOTH-LABELS 两个标签都在',
    cause: '两个维度',
    solution: ['一步'],
    tags: 'app\n阶段:更新\n环境:Windows',
    state: 1,
  })
  saveAttribution(db, {
    error: 'ONE-LABEL 只有一个标签',
    cause: '一个维度',
    solution: ['一步'],
    tags: 'app\n阶段:更新',
    state: 1,
  })
  const search = (tags: string[]) => lookup.execute({ mode: 'browse', query: '标签', tags }, exec()) as Promise<any>

  assert.equal((await search(['阶段:更新'])).total, 2, '一个标签命中两条')
  const both = await search(['阶段:更新', '环境:Windows'])
  assert.equal(both.total, 1, '两个标签都必须在同一条里')
  assert.equal(both.results[0].error, 'BOTH-LABELS 两个标签都在')

  const wrongShape = (await lookup.execute({ mode: 'browse', query: 'x', tags: 'app' }, exec())) as any
  assert.match(wrongShape.error, /tags 必须是字符串数组/)
  const tooMany = Array.from({ length: 9 }, (_, index) => 'label-' + index)
  const over = (await lookup.execute({ mode: 'browse', query: 'x', tags: tooMany }, exec())) as any
  assert.match(over.error, /tags 最多 8 个标签/)
})

test('browse lists a classification by its labels alone', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, { error: 'ONLY-TAGS-A 第一条', cause: '一', solution: ['一'], tags: 'fieldtest', state: 1 })
  saveAttribution(db, {
    error: 'ONLY-TAGS-B 第二条',
    cause: '二',
    solution: ['二'],
    tags: 'fieldtest\n阶段:更新',
    state: 1,
  })
  saveAttribution(db, { error: 'ONLY-TAGS-C 别类', cause: '三', solution: ['三'], tags: 'other', state: 1 })

  // No word at all: the label is what makes this a field to read instead of the whole book.
  const listed = (await lookup.execute({ mode: 'browse', tags: ['fieldtest'], limit: 10 }, exec())) as any
  assert.equal(listed.total, 2, '总数按整本可检索集合算')
  assert.deepEqual(
    listed.results.map((row: any) => row.tags[0]),
    ['fieldtest', 'fieldtest'],
  )
  assert.ok(listed.results.every((row: any) => row.cause !== undefined && row.solutionTotal === 1))

  // Paging is the same machinery with no word: total stays the book's, the page just narrows.
  const page = (await lookup.execute({ mode: 'browse', tags: ['fieldtest'], limit: 1, offset: 1 }, exec())) as any
  assert.equal(page.total, 2)
  assert.equal(page.results.length, 1)

  // A label nobody carries is an empty list, not an error.
  const none = (await lookup.execute({ mode: 'browse', tags: ['nobody'] }, exec())) as any
  assert.equal(none.ok, true)
  assert.equal(none.total, 0)

  // Neither a word nor a label is the whole book: that is not a question, and it says so.
  const empty = (await lookup.execute({ mode: 'browse' }, exec())) as any
  assert.equal(empty.ok, false)
  assert.match(String(empty.error), /tags/)
})

test('browse with neither a word nor a label names the two ways in, once each', async () => {
  closeStores()
  const { lookup } = tools()
  // A caller refused here has exactly two moves: bring a word, or bring a label. The sentence has to hand those
  // over without a parenthetical in the middle and without two 或者 in one line -- it exists to save the round
  // that being refused already costs.
  const refused = (await lookup.execute({ mode: 'browse' }, exec())) as any
  assert.equal(refused.ok, false)
  const text = String(refused.error)
  assert.match(text, /关键词/, '先说要给的关键词')
  assert.match(text, /lines/, 'lines 是关键词的写法')
  assert.match(text, /tags/, '再说只给 tags 也行')
  assert.doesNotMatch(text, /\(或 query\)/, '括号里的补充不再插在句子中间')

  // And the label-only form really is a way in: the same call with a label is answered.
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'BROWSE-WAY-IN 带标签的一条',
    cause: '原因',
    solution: ['一步'],
    tags: 'wayin',
    state: 1,
  })
  const listed = (await lookup.execute({ mode: 'browse', tags: ['wayin'] }, exec())) as any
  assert.equal(listed.ok, true, '只给标签是能用的')
})

test('browse can be cut to what changed after an instant', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  const old = saveAttribution(db, {
    error: 'SINCE-OLD 老条目',
    cause: '老',
    solution: ['一'],
    tags: 'sincetest',
    state: 1,
  })
  const recent = saveAttribution(db, {
    error: 'SINCE-NEW 新条目',
    cause: '新',
    solution: ['一'],
    tags: 'sincetest',
    state: 1,
  })
  // The table writes seconds; pin the old row back so the filter has something to cut.
  db.prepare('UPDATE faults SET updated_at = 1700000000 WHERE id = ?').run(old.id)

  const all = (await lookup.execute({ mode: 'browse', tags: ['sincetest'] }, exec())) as any
  assert.equal(all.total, 2)
  assert.match(String(all.results[0].updatedAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, '列表行也带时间')

  // "What changed after this release" is a filter on a list, not a different read.
  const fresh = (await lookup.execute(
    { mode: 'browse', tags: ['sincetest'], since: '2026-01-01T00:00:00Z' },
    exec(),
  )) as any
  assert.equal(fresh.total, 1, '只列 since 之后改过的')
  assert.equal(fresh.results[0].id, recent.id)
  const worded = (await lookup.execute(
    { mode: 'browse', query: 'SINCE', since: '2026-01-01T00:00:00Z' },
    exec(),
  )) as any
  assert.equal(worded.total, 1, '按词浏览也能带这个筛子')

  const bad = (await lookup.execute({ mode: 'browse', tags: ['sincetest'], since: 'not-a-date' }, exec())) as any
  assert.match(String(bad.error), /since/)
  const wrongMode = (await lookup.execute({ query: 'SINCE-OLD 老条目', since: '2026-01-01T00:00:00Z' }, exec())) as any
  assert.match(String(wrongMode.error), /since 只用于 browse/)
})

test('the pending list says how long each row has waited', async () => {
  closeStores()
  const db = storeFor(exec())
  const waiting = saveAttribution(db, {
    error: 'PENDING-TIME 等着确认',
    cause: '原因',
    solution: ['一步'],
    state: 0,
  })
  // A future instant keeps the row on page one of a list made mostly of fixture rows.
  db.prepare('UPDATE faults SET updated_at = 1800000000 WHERE id = ?').run(waiting.id)
  const list = (await tools().lookup.execute({ mode: 'pending' }, exec())) as any
  const row = list.pending.find((one: any) => one.id === waiting.id)
  assert.ok(row, '待确认行在列表里')
  assert.equal(row.updatedAt, new Date(1800000000 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'))
})

test('a bare error number is bound to its label; a wording can still drop a wrong one', async () => {
  closeStores()
  seedWorkspace()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'error: install failed (9568399) on the device',
    cause: '设备侧的原因',
    solution: ['设备侧的步骤'],
    tags: 'device',
    state: 1,
  })
  saveAttribution(db, {
    error: 'error: build failed (9568398) in the toolchain',
    cause: '工具链侧的原因',
    solution: ['工具链侧的步骤'],
    tags: 'devtool',
    state: 1,
  })

  const device = answerAt(await lookup.execute({ query: '9568399', tags: ['device'], compact: false }, exec()))
  assert.equal(device.hit, true)
  assert.deepEqual(device.answers[0].tags, ['device'])

  // A bare number has no words to identify it with, so a label it is not filed under must not fall back to
  // the other world: the same digits can mean different faults there.
  const wrong = answerAt(await lookup.execute({ query: '9568399', tags: ['devtool'] }, exec()))
  assert.equal(wrong.hit, false)
  assert.equal(wrong.tagsIgnored, undefined)

  // A stored wording, quoted whole, is identified by its words: a label it is not filed under is dropped as a
  // preference and the answer still comes back, with `tagsIgnored` saying so.
  const mixed = answerAt(
    await lookup.execute({ query: 'error: install failed (9568399) on the device', tags: ['devtool'] }, exec()),
  )
  assert.equal(mixed.hit, true)
  assert.deepEqual(mixed.tagsIgnored, ['devtool'])
})

test('modes summarise misses, pending and search, and propose accepts an id', async () => {
  closeStores()
  const { lookup, propose } = tools()
  await lookup.execute({ query: 'MODE-MISS-ONLY' }, exec())
  const misses = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.ok(misses.misses.some((row: any) => row.asked.includes('MODE-MISS-ONLY')))

  // A row of this test's own: the shared book carries a seeded `esbuild 产物搜不到中文`, and which one a lookup answers from
  // is not what this test is about.
  const own = saveAttribution(storeFor(exec()), {
    error: 'MODE-OWN-ROW 只属于这一条',
    cause: '原因',
    solution: ['一步'],
    tags: '平台:dsh',
    state: 1,
  } as any)
  const hit = answerAt(await lookup.execute({ query: 'MODE-OWN-ROW 只属于这一条' }, exec()))
  const id = hit.answers[0].id
  assert.equal(id, own.id, '查到的就是刚建的那一行')
  const added = (await propose.execute({ entries: [{ id, solution: ['增量一步'] }] }, exec())) as any
  assert.equal(added.entries[0].id, id)
  assert.equal(added.entries[0].state, 'amended')
  assert.notEqual(added.entries[0].suggestion, 'new', 'amended 不应建议新建')

  const waitingList = (await lookup.execute({ mode: 'pending' }, exec())) as any
  assert.ok(waitingList.pending.some((row: any) => row.id === id))

  const search = (await lookup.execute({ mode: 'browse', query: 'MODE-OWN-ROW' }, exec())) as any
  assert.ok(search.results.some((row: any) => row.id === id))
  assert.ok(
    search.results.every((row: any) => row.state !== undefined && row.source !== undefined),
    'search 结果也必须可序列化',
  )
  // Without a mode, one string is a question: it answers instead of listing.
  const byQuery = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec())) as any
  assert.equal(byQuery.hit, true, 'query 不带 mode 时按问题作答')
  const alias = (await lookup.execute({ mode: 'lookup', query: 'esbuild 产物搜不到中文' }, exec())) as any
  assert.equal(alias.ok, false, '没有 mode：lookup 这个别名，省略 mode 才是回答')
  assert.match(String(alias.error), /未知 mode/)
  const statusBad = (await lookup.execute({ mode: 'stats', query: 'x' }, exec())) as any
  assert.match(String(statusBad.error), /stats 不接受/)
  const status = (await lookup.execute({ mode: 'stats' }, exec())) as any
  assert.ok(status.status.total >= 1)
  assert.equal(status.status.db, 'faultbook.db', 'status 不回绝对路径')
  assert.equal(typeof status.status.confirmed, 'number')
  assert.equal(typeof status.status.pending, 'number')
  assert.equal(typeof status.status.retired, 'number')
  assert.equal(typeof status.status.misses, 'number')
  assert.equal(status.status.confirmed, status.status.total, 'total 是已确认且未退役的条数')
  const retiredProbe = saveAttribution(storeFor(exec()), {
    error: 'STATUS-RETIRED-PROBE',
    cause: '原因',
    solution: ['一步'],
    state: 1,
  })
  retireAttribution(storeFor(exec()), retiredProbe.id)
  const statusAfterRetire = (await lookup.execute({ mode: 'stats' }, exec())) as any
  assert.equal(statusAfterRetire.status.retired, status.status.retired + 1, '退役条目单独计数')
  // The probe was added after `status` and then retired, so confirmed returns to the earlier count.
  assert.equal(statusAfterRetire.status.confirmed, status.status.confirmed, '退役条目不再算 confirmed')
  assert.equal(statusAfterRetire.status.confirmed, statusAfterRetire.status.total)
  const got = (await lookup.execute({ mode: 'entry', id }, exec())) as any
  assert.equal(got.answer.id, id)
  assert.ok(got.answer.solution.length > 0, 'entry 也返回全量步骤')
})

test('a pasted log is tried line by line, and a stored sentence inside it still answers', async () => {
  closeStores()
  saveAttribution(storeFor(exec()), {
    error: 'error: no signature file for the bundle',
    cause: '签名文件缺失',
    solution: ['补签名文件'],
    state: 1,
  })
  const { lookup } = tools()
  const withPrompt = answerAt(
    await lookup.execute(
      {
        query: '> [ERROR] 2026-10-18 23:00:00 error: no signature file for the bundle',
      },
      exec(),
    ),
  )
  assert.equal(withPrompt.hit, true, '前缀和日志头不影响命中')

  const contained = answerAt(
    await lookup.execute(
      {
        query: 'Failure while installing: error: no signature file for the bundle, see log',
      },
      exec(),
    ),
  )
  assert.equal(contained.hit, true, '库里的句子出现在输入里也能命中')
  assert.equal(contained.answers?.[0].cause, '签名文件缺失')
})

test('a pointer says how much of the cause it left out', async () => {
  closeStores()
  seedWorkspace()
  const db = storeFor(exec())
  const longCause = '证书链在轮换后没有重新打包'.repeat(20)
  const saved = saveAttribution(db, {
    error: 'CERTCUT 证书轮换后仍然报错 zz',
    cause: longCause,
    solution: ['重新导出证书'],
    tags: 'build',
    state: 1,
  })
  // A near row: a pointer, so its cause is cut -- and it says by how much, because `…` alone cannot tell a
  // caller whether a word or half the diagnosis is missing. Asked straight, so the assertion is about the cut
  // and not about which row the ranking happened to put first.
  const miss = answerLookup(db, 'CERTCUT zz', { record: false, count: false }) as any
  assert.equal(miss.hit, false)
  const near = (miss.near ?? []).find((row: any) => row.id === saved.id)
  assert.ok(near, '保存的那条应在近邻里')
  assert.equal(near.cause, `${longCause.slice(0, 200)}…`, '近邻的原因截到 200 字并带省略号')
  assert.equal(near.causeDropped, longCause.length - 200, '近邻说清省掉了多少字')

  // The same field never carries the number when nothing was left out: a zero would be read as "almost cut".
  const short = saveAttribution(db, {
    error: 'CERTSHORT 短原因 zz',
    cause: '短一句',
    solution: ['一步'],
    tags: 'build',
    state: 1,
  })
  const plain = answerLookup(db, 'CERTSHORT zz', { record: false, count: false }) as any
  const plainNear = (plain.near ?? []).find((row: any) => row.id === short.id)
  assert.ok(plainNear, '短原因那条也应在近邻里')
  assert.equal(plainNear.causeDropped, undefined, '没有截断就不带 causeDropped')
})

test('a suggestion cuts a long cause and says how much it left out', () => {
  closeStores()
  tools()
  const db = storeFor(exec())
  const longCause = '软键盘弹出时没有上推页面'.repeat(20)
  const saved = saveAttribution(db, {
    error: 'SUGCUT 证书轮换后旧证书没有清掉',
    cause: longCause,
    solution: ['把输入框放进 scroll 容器'],
    state: 1,
  })
  const guess = answerLookup(db, 'SUGCUT 旧证书残留清理', { record: false, count: false }) as any
  assert.equal(guess.hit, false, '像但不确认的不能当答案')
  const row = (guess.suggested ?? []).find((candidate: any) => candidate.id === saved.id)
  assert.ok(row, '保存的那条应在候选里')
  assert.equal(row.cause, `${longCause.slice(0, 150)}…`, '候选的原因截到 150 字并带省略号')
  assert.equal(row.causeDropped, longCause.length - 150, '候选说清省掉了多少字')
})

test('a full-text suggestion keeps the whole cause until it passes 3000 characters', async () => {
  closeStores()
  const db = storeFor(exec())
  const within = 'KEEPCASE 弹窗没有跟着输入框上移'.repeat(60)
  assert.ok(within.length < 3000 && within.length > 200, '这条要足够长才看得出没截')
  // An older row holds "elastic 证件轮换后旧证件没有清掉" -- the same words -- so this save would land there and append. A
  // distinct wording keeps the row its own, so what is asserted below is this save's text and nothing else.
  const kept = saveAttribution(db, {
    error: 'KEEPCASE 签名轮换后旧签名没有生效',
    cause: within,
    solution: ['把输入框放进 scroll 容器'],
    state: 1,
  })
  // What is on file has to be exactly this save's text, otherwise the two assertions below compare against a merge.
  const stored = db.prepare('SELECT cause FROM faults WHERE id = ?').get(kept.id) as { cause: string }
  assert.equal(String(stored.cause), within)

  const { lookup } = tools()
  // `compact: false` is the caller saying "give me the text": a diagnosis is the answer, and cutting it turns
  // one read into a walk through ids. Only a cause too long to be a document is cut, and that cut is counted.
  const full = answerAt(await lookup.execute({ query: 'KEEPCASE 旧证书', compact: false }, exec()))
  const keptRow = (full.suggested ?? []).find((row: any) => row.id === kept.id)
  assert.ok(keptRow, '保存的那条应在候选里')
  assert.equal(keptRow.cause, within, 'compact: false 时原因一字不少')
  assert.equal(keptRow.causeDropped, undefined, '没截断就不带计数')

  // The default answer is still a shortlist: a pointer there stays short however the caller asked.
  const short = answerAt(await lookup.execute({ query: 'KEEPCASE 旧证书' }, exec()))
  const shortRow = (short.suggested ?? []).find((row: any) => row.id === kept.id)
  assert.equal(shortRow.cause, `${within.slice(0, 150)}…`, '默认仍截到 150')
  assert.equal(shortRow.causeDropped, within.length - 150, '默认也报省掉了多少')
})

test('a cause past 3000 characters is cut even when the caller wanted the text', async () => {
  closeStores()
  const db = storeFor(exec())
  const beyond = '证书链在轮换后没有重新打包'.repeat(400)
  assert.ok(beyond.length > 3000, 'oversized on purpose')
  const cut = saveAttribution(db, {
    error: 'OVERCASE 证书轮换后新证书没有生效',
    cause: beyond,
    solution: ['重新导出证书'],
    state: 1,
  })

  const { lookup } = tools()
  const full = answerAt(await lookup.execute({ query: 'OVERCASE 新证书', compact: false }, exec()))
  const cutRow = (full.suggested ?? []).find((row: any) => row.id === cut.id)
  assert.ok(cutRow, '超长那条也在候选里')
  assert.equal(cutRow.cause, `${beyond.slice(0, 3000)}…`, '超过 3000 才截')
  assert.equal(cutRow.causeDropped, beyond.length - 3000, '而且说清省掉了多少字')
})

test('a near row keeps its whole cause when the caller asked for the text', () => {
  closeStores()
  tools()
  const db = storeFor(exec())
  const longCause = '证书链在轮换后没有重新打包'.repeat(400)
  const saved = saveAttribution(db, {
    error: `TAILZZCERT ${longCause.slice(0, 20)}`,
    cause: longCause,
    solution: ['一'],
    state: 1,
  })
  const full = answerLookup(db, 'TAILZZCERT PLAIN', { record: false, count: false, compact: false }) as any
  assert.equal(full.hit, false, '这是候选不是答案')
  const row = (full.near ?? []).find((candidate: any) => candidate.id === saved.id)
  assert.ok(row, '那条在候选里')
  assert.equal(row.cause, `${longCause.slice(0, 3000)}…`, '超过 3000 才截')
  assert.equal(row.causeDropped, longCause.length - 3000, '截了就说清少了多少')
  const narrow = answerLookup(db, 'TAILZZCERT PLAIN', { record: false, count: false }) as any
  const narrowRow = (narrow.near ?? []).find((candidate: any) => candidate.id === saved.id)
  assert.equal(narrowRow.cause, `${longCause.slice(0, 200)}…`, '没要求全文时仍截到 200')
  assert.equal(narrowRow.causeDropped, longCause.length - 200)
})

test('a long waiting proposal is compacted like an answer', async () => {
  closeStores()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'COMPACT-PROP 依赖冲突',
    cause: '原'.repeat(300),
    solution: ['一', '二', '三', '四', '五'],
    evidence: '证'.repeat(300),
    state: 0,
  })
  const { lookup } = tools()
  const short = answerAt(await lookup.execute({ query: 'COMPACT-PROP 依赖冲突' }, exec()))
  assert.equal(short.hit, false)
  assert.equal(short.proposed[0].cause.length, 300, '原因给全：半截原因要再问一轮')
  assert.deepEqual(short.proposed[0].solution, ['一', '二', '三'])
  assert.equal(short.proposed[0].solutionTotal, 5)
  assert.equal(short.proposed[0].evidence.length, 201)
  assert.ok(short.proposed[0].evidence.endsWith('…'), '证据同样标记截断')

  const full = answerAt(await lookup.execute({ query: 'COMPACT-PROP 依赖冲突', compact: false }, exec()))
  assert.equal(full.proposed[0].cause.length, 300)
  assert.equal(full.proposed[0].solution.length, 5)
  assert.equal(full.proposed[0].evidence.length, 300)
})

test('a proposal trims its evidence too, while full still returns it', async () => {
  closeStores()
  const { lookup, propose } = tools()
  await propose.execute(
    {
      entries: [
        {
          error: 'COMPACT-PROPOSAL 提案证据',
          cause: '原因'.repeat(120),
          solution: ['一步'],
          evidence: '证'.repeat(300),
        },
      ],
    },
    exec(),
  )
  const short = answerAt(await lookup.execute({ query: 'COMPACT-PROPOSAL 提案证据' }, exec()))
  assert.equal(short.hit, false)
  assert.equal(short.proposed[0].evidence.length, 201)
  assert.ok(short.proposed[0].evidence.endsWith('…'), '证据截断同样要标记')
  const full = answerAt(await lookup.execute({ query: 'COMPACT-PROPOSAL 提案证据', compact: false }, exec()))
  assert.equal(full.proposed[0].evidence.length, 300)
})

test('a row reached by overlapping words is offered, never answered', async () => {
  closeStores()
  const { lookup } = tools()
  const guess = answerAt(await lookup.execute({ query: 'esbuild 中文搜不到' }, exec()))
  assert.equal(guess.hit, false, '像但不确认的不能当答案')
  assert.ok(Array.isArray(guess.suggested) && guess.suggested.length > 0, '但要给候选')
  assert.ok(guess.suggested.length <= 3, '候选最多三条')
  assert.ok(typeof guess.suggested[0].cause === 'string', '候选里要有同一条的原因供核对')
  assert.equal(guess.suggested[0].solution, undefined, '候选不重复带步骤')
  assert.equal(guess.suggested[0].solutionTotal, undefined, '候选不带步骤计数')
  assert.ok(
    Array.isArray(guess.suggested[0].matched) && guess.suggested[0].matched.length > 0,
    '排第一的候选说清它靠哪几个词',
  )
  // Every row says what it shares, not just the first: one row explaining itself and two silent ones reads as
  // "that one was the answer" -- and none of them is.
  for (const candidate of guess.suggested) {
    assert.ok(Array.isArray(candidate.matched), '每条候选都带 matched，不是只有第一条')
  }
  assert.match(String(guess.note), /none of them is a hit/, '说明里明写这些不是命中')
  assert.ok(
    guess.suggested.every((row: any) => row.score === undefined),
    '候选不再带 0..1 的分数：它会读成概率',
  )
  assert.ok(
    guess.suggested.every((row: any) => typeof row.cause === 'string' && row.cause !== ''),
    '每条候选都带原因供核对',
  )
  // A candidate whose cause was cut says so; a zero or a number on an untouched cause would be read as
  // "almost cut", so the field is absent whenever nothing was left out.
  for (const candidate of guess.suggested) {
    const cut = candidate.cause.endsWith('…')
    assert.equal(candidate.causeDropped === undefined, !cut, 'causeDropped 只跟着真的截断出现，没截断就不带')
  }
  // Solutions stay available by id through entries.get, which is what the caller uses after picking one.
  const fetched = getEntryFor(exec(), guess.suggested[0].id).entry
  assert.ok(Array.isArray(fetched?.solution) && fetched.solution.length > 0, 'get 仍能取 solution')
  assert.equal(guess.entries, undefined, '没有 entries')
})

test('a long cause comes back whole: half a conclusion costs a round', async () => {
  closeStores()
  const longCause = `${'很长的结论'.repeat(50)}末尾`
  assert.ok(longCause.length > 200)
  saveAttribution(storeFor(exec()), {
    error: 'CLIP-PROBE: 一条原因特别长的条目',
    cause: longCause,
    solution: ['一步'],
    state: 1,
    tags: 'app',
  })
  const { lookup } = tools()
  const answer = answerAt(await lookup.execute({ query: 'CLIP-PROBE: 一条原因特别长的条目' }, exec()))
  assert.equal(answer.hit, true)
  assert.equal(answer.answers[0].cause, longCause, '原因不截：默认答案也给全文')
  const full = answerAt(await lookup.execute({ query: 'CLIP-PROBE: 一条原因特别长的条目', compact: false }, exec()))
  assert.equal(full.answers[0].cause, longCause, 'compact=false 同样是全文')
})

test('a fix that came out long says so, when it is written and when it is read', async () => {
  closeStores()
  const { lookup, propose } = tools()
  const error = 'LONG-FIX-PROBE: 一条内容超长的修复记录'
  const cause = '这是一个很长的原因说明，'.repeat(30) // ~360 characters
  const solution = Array.from({ length: 6 }, (_, index) => `${index + 1}. ${'这一步的操作说明很长，'.repeat(10)}`)
  const chars = error.length + cause.length + solution.reduce((sum, step) => sum + step.length, 0)
  assert.ok(chars >= 800, '这条夹具必须够长，否则测不到提醒')

  const proposed = (await propose.execute({ entries: [{ error, cause, solution, tags: ['app'] }] }, exec())) as any
  const entry = proposed.entries[0]
  assert.equal(entry.state, 'new')
  assert.ok(entry.long, '写入时要把「太长」说出来')
  assert.equal(entry.long.chars, chars, '报出来的是实际字符数')
  assert.match(String(entry.long.hint), /trim the cause/, '提醒要告诉调用方怎么改短')

  // The read side needs a confirmed row: a proposal waits for a person and is never an answer.
  const confirmedError = 'LONG-FIX-CONFIRMED: 另一条已确认的超长记录'
  saveAttribution(storeFor(exec()), { error: confirmedError, cause, solution, state: 1, tags: 'app' })
  const answer = answerAt(await lookup.execute({ query: confirmedError }, exec()))
  assert.equal(answer.hit, true)
  assert.match(String(answer.note), /^long fix \(\d+ chars\)/, '读取时也要说一次，并给出长度')

  // A short row stays silent: a reminder on every answer would be the noise it warns about.
  const short = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec()))
  assert.equal(short.hit, true)
  assert.equal(short.note, undefined, '短条目不带提醒')
})

test('a dry run asks without teaching the miss list', async () => {
  closeStores()
  const { lookup } = tools()
  const missed = async () => (await lookup.execute({ mode: 'missed' }, exec())).total
  const before = await missed()
  // A wording tried while looking for the right one is the caller's search, not a gap in the book. The panel's
  // trial read already had that switch; the tool did not, so every paraphrase was filed as an unanswered gap.
  await lookup.execute({ query: 'DRYRUN-JUNK 库里没有的问法', dryRun: true }, exec())
  assert.equal(await missed(), before, 'dryRun 不写未命中')
  await lookup.execute({ query: 'DRYRUN-JUNK 库里没有的问法' }, exec())
  assert.equal(await missed(), before + 1, '不传 dryRun 就照常记')

  // It means nothing where nothing is written: refused, not silently ignored.
  const wrong = (await lookup.execute({ mode: 'browse', query: 'x', dryRun: true }, exec())) as any
  assert.equal(wrong.ok, false)
  assert.match(String(wrong.error), /dryRun 只用于 lookup/)
})

test('a dry run does not count the answer it reads', async () => {
  closeStores()
  const { lookup } = tools()
  // `hit_count` is not bookkeeping: it orders the browse list, decides which row answers when one wording is
  // held by several, and weights the fuzzy candidates. A dry run that still counted would let a caller push a
  // row up in three places while believing it wrote nothing -- the half of "read only" that used to survive.
  const hits = async (id: number) => ((await lookup.execute({ mode: 'entry', id }, exec())) as any).answer
  const targetId = (
    storeFor(exec()).prepare('SELECT id FROM faults WHERE error = ?').get('esbuild 产物搜不到中文') as any
  ).id
  const countOf = () =>
    (storeFor(exec()).prepare('SELECT hit_count FROM faults WHERE id = ?').get(targetId) as any).hit_count
  const before = countOf()

  await lookup.execute({ query: 'esbuild 产物搜不到中文', dryRun: true }, exec())
  flushHits(storeFor(exec()))
  assert.equal(countOf(), before, 'dryRun 命中不写命中次数')

  await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec())
  flushHits(storeFor(exec()))
  assert.equal(countOf(), before + 1, '不传 dryRun 就照常计数')
  assert.equal(((await hits(targetId)) as any).id, targetId, '答案仍照常返回')
})

test('the miss list carries when each gap was last asked', async () => {
  closeStores()
  const { lookup } = tools()
  await lookup.execute({ query: 'MISS-TIME 库里没有的问法' }, exec())
  const list = (await lookup.execute({ mode: 'missed', limit: 5 }, exec())) as any
  const row = list.misses.find((one: { asked: string }) => one.asked.includes('MISS-TIME'))
  assert.ok(row, 'the miss is on the list')
  // The table always kept the time; the tool dropped it, so a gap from today read like one from a month ago.
  assert.match(String(row.lastAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  assert.doesNotMatch(String(row.lastAt), /^1970/)
})

test('a hard guess can ask for more candidates', async () => {
  closeStores()
  const db = storeFor(exec())
  for (const error of [
    '曲柄连杆机构润滑不足异响',
    '曲柄连杆机构轴承磨损发热',
    '曲柄连杆机构间隙过大抖动',
    '曲柄连杆机构销钉松动位移',
    '曲柄连杆机构机油压力偏低',
    '曲柄连杆机构连杆弯曲变形',
    '曲柄连杆机构活塞环磨损漏气',
    '曲柄连杆机构缸壁拉伤异响',
  ]) {
    saveAttribution(db, { error, cause: '机械润滑保养不到位', solution: ['检查机油'], state: 1, tags: 'dsh' })
  }
  const { lookup } = tools()
  // Three is the default: a guess is a shortlist, and checking them costs the same whether it is three or ten.
  const normal = answerAt(await lookup.execute({ query: '曲柄连杆机构异响' }, exec()))
  assert.equal(normal.hit, false)
  assert.equal(normal.suggested.length, 3, '默认仍是最多三条')
  const wide = answerAt(await lookup.execute({ query: '曲柄连杆机构异响', limit: 10 }, exec()))
  assert.ok(wide.suggested.length > 3, 'limit 能要出更多候选')
  assert.ok(wide.suggested.length <= 10)
})

test('a wide suggestion list stays unconfirmed and records no hit', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  for (const error of [
    '曲柄连杆机构润滑不足异响',
    '曲柄连杆机构轴承磨损发热',
    '曲柄连杆机构间隙过大抖动',
    '曲柄连杆机构销钉松动位移',
    '曲柄连杆机构机油压力偏低',
  ]) {
    saveAttribution(db, { error, cause: '机械润滑保养不到位', solution: ['检查机油'], state: 1, tags: 'app' })
  }
  const hitsBefore = new Map(
    (db.prepare('SELECT id, hit_count FROM faults').all() as { id: number; hit_count: number }[]).map((row) => [
      Number(row.id),
      Number(row.hit_count),
    ]),
  )
  const reply = answerAt(await lookup.execute({ query: '曲柄连杆机构异响' }, exec()))
  assert.equal(reply.hit, false, '候选不是答案')
  assert.ok(reply.suggested.length >= 2, '宽列表允许第二条噪声出现')
  assert.ok(reply.suggested.length <= 3, '候选最多三条')
  assert.match(reply.note, /wide list/i, 'note 要说清这是宽列表')
  assert.match(reply.note, /mode\s*"?entry"?/i, 'note 要说明 solution 用 mode entry 按 id 读取')
  const hitsAfter = new Map(
    (db.prepare('SELECT id, hit_count FROM faults').all() as { id: number; hit_count: number }[]).map((row) => [
      Number(row.id),
      Number(row.hit_count),
    ]),
  )
  assert.deepEqual(hitsAfter, hitsBefore, '候选不计命中，只是宽列表')
})

test('mustContain is a promise: only a row carrying every word answers', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'REQ-1 签名文件缺失',
    cause: '工程里没有签名文件',
    solution: ['补一个签名文件'],
    state: 1,
  })
  saveAttribution(db, { error: 'REQ-2 签名文件过期', cause: '证书过期', solution: ['换证书'], state: 1 })

  const one = (await lookup.execute({ query: '签名文件', mustContain: ['req-1', '签名文件'] }, exec())) as any
  const body = answerAt(one)
  assert.equal(body.hit, true)
  assert.deepEqual(
    body.answers.map((answer: any) => answer.error),
    ['REQ-1 签名文件缺失'],
    '只共有一半词的行不再当作答案',
  )
  assert.deepEqual(body.answers[0].matched, ['req-1', '签名文件'], '答案自己说清它承诺了哪几个词，大小写不敏感')

  const other = answerAt(
    (await lookup.execute({ query: '签名文件', mustContain: ['req-2', '签名文件'] }, exec())) as any,
  )
  assert.deepEqual(
    other.answers.map((answer: any) => answer.error),
    ['REQ-2 签名文件过期'],
  )

  // A word carried only by a step describes the repair, not the fault: it cannot satisfy mustContain.
  const stepOnly = answerAt(
    (await lookup.execute({ query: '签名文件', mustContain: ['req-1', '补一个'] }, exec())) as any,
  )
  assert.equal(stepOnly.hit, false, '步骤里的词不算原始错误')
  assert.deepEqual(stepOnly.unmet, ['补一个'])

  // No row has a word the book never spells: the reply names it and still shows what the rows do share.
  const before = (await lookup.execute({ mode: 'missed', limit: 50 }, exec())) as any
  const none = answerAt((await lookup.execute({ query: '签名文件', mustContain: ['签名文件', '权限'] }, exec())) as any)
  assert.equal(none.hit, false)
  assert.deepEqual(none.unmet, ['权限'])
  assert.ok(none.partial.length > 0, '部分命中的行给线索，但不是答案')
  assert.ok(none.partial.every((row: any) => row.matched.includes('签名文件')))
  const after = (await lookup.execute({ mode: 'missed', limit: 50 }, exec())) as any
  assert.equal(after.total, before.total, '书里有行、只是词对不上，不算未命中')

  // Every word is on file somewhere, just never in one row: unmet is empty, the spread is the answer's story.
  const spread = answerAt((await lookup.execute({ query: '签名文件', mustContain: ['缺失', '过期'] }, exec())) as any)
  assert.equal(spread.hit, false)
  assert.deepEqual(spread.unmet, [])
  assert.equal(spread.partial.length, 2, '两条各占一个词，都列出来')
})

test('mustContain narrows the wide list too, and a word nothing carries returns nothing', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  setWarmupMinEntries(db, 0)
  // A row about a build, and a row about a simulator: a question that shares words with both is answered by
  // neither, which is how the wide list comes back. The words each row carries are what a required word must
  // find in the error wording.
  saveAttribution(db, {
    error: 'WG-WIDE 构建报错一次抛几百条 真正的第一个错被淹没',
    cause: '上千条错误挤在一起，第一条真实错误在中间',
    solution: ['按第一条带文件与行号的错误定位'],
    state: 1,
  })
  saveAttribution(db, {
    error: 'WG-WIDE 页面改完编译过了但模拟器上看不出变化',
    cause: '模拟器上跑的是旧包，编译成功不等于装上了',
    solution: ['重新部署到模拟器'],
    state: 1,
  })
  const asked = '页面改完编译过了但模拟器上看不出变化 构建报错 blorf qux zanthor peldor'

  // No mustContain: the wide list is whatever the guess found. Recorded so the comparison below has a baseline.
  const plain = answerAt((await lookup.execute({ query: asked, dryRun: true, limit: 10 }, exec())) as any)
  assert.equal(plain.hit, false, '这句话没有任何一条能当答案')

  // A word the book never spells: nothing may come back as a suggestion. Before this was fixed the same wide
  // list came back for every mustContain value -- `zzzznotexist` included -- and `unmet` was absent, because the
  // gate was read only after the wide-list branch had already returned.
  const nothing = answerAt(
    (await lookup.execute({ query: asked, mustContain: ['zzzznotexist'], dryRun: true }, exec())) as any,
  )
  assert.equal(nothing.hit, false)
  assert.deepEqual(nothing.unmet, ['zzzznotexist'], '说出哪个词没找到')
  assert.deepEqual(nothing.suggested ?? [], [], '一个词都没有，就不能给宽列表')
  assert.equal(nothing.partial, undefined, '连一行都没有共享，就没有 partial')

  // A word one row does carry: the wide list keeps that row and drops the others.
  const narrowed = answerAt(
    (await lookup.execute({ query: asked, mustContain: ['模拟器'], dryRun: true, limit: 10 }, exec())) as any,
  )
  const ids = (narrowed.suggested ?? []).map((row: any) => row.id)
  assert.ok(ids.length > 0, '有行带这个词，就还给出候选')
  assert.ok(
    (narrowed.suggested ?? []).every((row: any) => String(row.error).toLowerCase().includes('模拟器')),
    '候选的原始错误里必须真有这个词',
  )

  // Two mustContain values that land on different rows cannot both be satisfied: the reply is the unmet one,
  // not the unfiltered list.
  const split = answerAt(
    (await lookup.execute({ query: asked, mustContain: ['模拟器', 'zzzznotexist'], dryRun: true }, exec())) as any,
  )
  assert.deepEqual(split.suggested ?? [], [])
  assert.deepEqual(split.unmet, ['zzzznotexist'])

  // Three calls with different mustContain must not read the same any more: this is the exact shape of the
  // report that led here, where all three came back word for word identical.
  const a1 = answerAt((await lookup.execute({ query: asked, mustContain: ['构建报错'], dryRun: true }, exec())) as any)
  const a2 = answerAt((await lookup.execute({ query: asked, mustContain: ['模拟器'], dryRun: true }, exec())) as any)
  const a3 = answerAt(
    (await lookup.execute({ query: asked, mustContain: ['zzzznotexist'], dryRun: true }, exec())) as any,
  )
  const shape = (answer: any) =>
    JSON.stringify([(answer.suggested ?? []).map((row: any) => row.id), answer.unmet ?? null])
  assert.notEqual(shape(a1), shape(a3), '词对不上与词对得上不能给同一个回复')
  assert.notEqual(shape(a2), shape(a3))

  // Leaving mustContain out changes nothing: the everyday path keeps exactly the fields it always had. `ok` is
  // the tool envelope's own flag and sits beside the answer, not inside it.
  const keys = Object.keys(plain).sort()
  assert.deepEqual(keys, ['hit', 'note', 'ok', 'suggested'], '不传 mustContain 时返回体字段一个不多')
})

test('mustContain is checked as typed, and only lookup takes it', async () => {
  closeStores()
  const { lookup } = tools()
  const nine = Array.from({ length: 9 }, (_, index) => '词' + index)
  assert.match(String((await lookup.execute({ query: 'x', mustContain: nine }, exec())).error), /最多 8 个词/)
  assert.match(String((await lookup.execute({ query: 'x', mustContain: ['a'] }, exec())).error), /至少两个字/)
  assert.match(String((await lookup.execute({ query: 'x', mustContain: 'abc' }, exec())).error), /字符串数组/)
  assert.match(
    String((await lookup.execute({ mode: 'browse', query: '签名', mustContain: ['签名'] }, exec())).error),
    /mustContain 只用于 lookup/,
  )
})

test('a hit that is not verbatim says which words it shares', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  saveAttribution(db, {
    error: 'SHARE-1 签名文件缺失导致安装失败',
    cause: '打包时漏了签名文件',
    solution: ['补齐签名文件'],
    state: 1,
  })
  const body = answerAt(
    (await lookup.execute({ query: '签名文件缺失 安装失败', mustContain: ['签名文件'] }, exec())) as any,
  )
  assert.equal(body.hit, true)
  assert.deepEqual(body.answers[0].matched, ['签名文件'])
  // Without mustContain, a non-verbatim hit still reports what it leaned on; a verbatim one needs no explanation.
  const loose = answerAt((await lookup.execute({ query: '签名文件缺失 安装失败' }, exec())) as any)
  assert.ok(Array.isArray(loose.answers[0].matched) && loose.answers[0].matched.length > 0)
  const exact = answerAt((await lookup.execute({ query: 'SHARE-1 签名文件缺失导致安装失败' }, exec())) as any)
  assert.equal(exact.answers[0].matched, undefined, '逐字命中不用解释')
})

test('a compact hit carries the task fields, and the bookkeeping only comes back in full', async () => {
  closeStores()
  const { lookup } = tools()
  const hit = await lookup.execute({ query: 'esbuild 产物搜不到中文' }, exec())
  assert.deepEqual(Object.keys(hit).sort(), ['answers', 'hit', 'match', 'ok', 'solvedElsewhere'])
  assert.equal(hit.match, 'exact')
  assert.equal(hit.hit, true)
  const body = answerAt(hit)
  assert.deepEqual(Object.keys(body.answers[0]).sort(), ['cause', 'error', 'id', 'solution', 'tags', 'updatedAt'])
  assert.deepEqual(body.answers[0].tags[0], 'dsh', '标签首行就是分类，默认答案也带')
  assert.equal(body.answers[0].source, undefined, 'compact 不再为每个答案带来源')
  // A hit is the fix: every step, not the first three. Truncation belongs to the rows that only point at an
  // answer (suggestions, near rows, the pending list), where completeness was never promised. Because the
  // solution arrive whole, the count is `solution.length` and `state` is always 1, so neither field is sent.
  assert.ok(body.answers[0].solution.length > 0)
  assert.equal(body.answers[0].solutionTotal, undefined, '命中不再重复 solution.length')
  assert.equal(body.answers[0].state, undefined, '命中只可能是已确认的，不再带常量')
  // The one bookkeeping field an answer keeps: an old conclusion must not look like a fresh one.
  assert.match(body.answers[0].updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, '最后修改时间是 UTC 秒级')
  assert.doesNotMatch(body.answers[0].updatedAt, /^1970/, '没有时间戳的行不能伪装成 1970')
  const full = (await lookup.execute({ query: 'esbuild 产物搜不到中文', compact: false }, exec())) as any
  const whole = answerAt(full).answers[0]
  assert.equal(Object.values(whole).includes(undefined), false, '命中字段不能有 undefined')
  assert.equal(whole.apiLevel, undefined, 'API 版本不再是一门单独的字段，它就是标签里的一行')
  assert.ok(whole.tags.includes('dsh'), 'compact=false 仍能读到全部标签')
  assert.ok(whole.source, 'compact=false 仍能读到来处')
})

test('search pages beyond three, carries no score and can return the whole fix', async () => {
  closeStores()
  const { lookup } = tools()
  const search = (await lookup.execute({ mode: 'browse', query: '文件', limit: 10 }, exec())) as any
  assert.ok(search.total >= search.results.length)
  assert.ok(search.results.length > 3, 'search 不被单行查询的 LIMIT 3 卡住')
  assert.ok(
    search.results.every((row: any) => row.score === undefined),
    '列表不回分数：排序本身已经表达了命中多少',
  )
  assert.ok(search.results.every((row: any) => row.state !== undefined && row.source !== undefined))
  assert.ok(search.results.every((row: any) => row.solutionTotal >= 1))

  const hit = answerAt(await lookup.execute({ query: 'esbuild 产物搜不到中文', compact: false }, exec()))
  assert.ok(hit.answers[0].solution.length > 0, 'compact:false 同样拿到全量步骤')
  assert.equal(hit.answers[0].solutionTotal, undefined, '全量步骤下再给计数是重复')
})

test('search reports the whole book total even beyond the page', async () => {
  closeStores()
  const db = storeFor(exec())
  for (let index = 0; index < 30; index += 1) {
    saveAttribution(db, {
      error: `TSEARCH-${index} 同一组`,
      cause: '同一原因',
      solution: ['同一步'],
      state: 1,
    })
  }
  const { lookup } = tools()
  const page = (await lookup.execute({ mode: 'browse', query: 'TSEARCH', limit: 5, offset: 25 }, exec())) as any
  assert.equal(page.total, 30, '总数不能被 limit+offset 截成 30 以内的页大小')
  assert.equal(page.results.length, 5)
})
test('an offset is refused outside search instead of being ignored', async () => {
  const { lookup } = tools()
  const answer = (await lookup.execute({ query: 'anything', offset: 5 }, exec())) as any
  assert.equal(answer.ok, false)
  assert.match(String(answer.error), /offset/)
})

test('an id without a mode is refused, not answered as "nothing asked"', async () => {
  // `id`/`ids` read rows in `entry`; ignoring them here used to answer a call that had named a row with
  // "nothing asked", which sends the caller looking for a lost question. Browse already refused; lookup did not.
  const { lookup } = tools()
  for (const input of [{ id: 1 }, { ids: [1, 2] }]) {
    for (const withQuery of [false, true]) {
      const answer = (await lookup.execute(withQuery ? { ...input, query: 'anything' } : { ...input }, exec())) as any
      assert.equal(answer.ok, false)
      assert.match(String(answer.error), /id\/ids 只用于 entry/)
    }
  }
})

test('entry is full by default, and narrow only when asked', async () => {
  closeStores()
  const db = storeFor(exec())
  const row = saveAttribution(db, {
    error: 'ENTRY-FULL-1 安装时签名不一致',
    cause: '这条原因要长到能被看到',
    solution: ['一步', '两步'],
    state: 1,
    source: 'probe',
    evidence: 'log: ENTRY-FULL-1',
  })
  const { lookup } = tools()
  // `entry` exists to show the working: what proves the fix, where it came from, what still waits on it.
  const full = (await lookup.execute({ mode: 'entry', id: row.id }, exec())) as any
  for (const key of ['source', 'evidence', 'proposal', 'state']) {
    assert.ok(key in full.answer, `entry 缺省就该带 ${key}`)
  }
  // No `kind`: the states it spelled out are already readable from `state` and `proposal`.
  assert.equal('kind' in full.answer, false, 'entry 不再给 kind')
  assert.equal(full.answer.source, 'probe')
  assert.match(String(full.answer.evidence), /ENTRY-FULL-1/)

  // Narrowing is opt-in. Before this, `compact: false` was accepted and then ignored -- the same row came
  // back byte for byte, so a caller believed it had asked for something.
  const narrow = (await lookup.execute({ mode: 'entry', id: row.id, compact: true }, exec())) as any
  for (const key of ['source', 'evidence', 'proposal']) {
    assert.ok(!(key in narrow.answer), `compact:true 要收掉 ${key}`)
  }
  assert.ok('state' in narrow.answer, '判断这条是什么状态的字段仍要在')
  assert.ok(JSON.stringify(narrow).length < JSON.stringify(full).length, '收窄必须真的更小')
})

test('get reads several ids in one call, and still accepts one', async () => {
  closeStores()
  const db = storeFor(exec())
  const first = saveAttribution(db, { error: 'GET-MANY-A', cause: 'A', solution: ['a'], state: 1 })
  const second = saveAttribution(db, { error: 'GET-MANY-B', cause: 'B', solution: ['b'], state: 1 })
  const { lookup } = tools()
  const many = (await lookup.execute({ mode: 'entry', ids: [second.id, first.id] }, exec())) as any
  assert.deepEqual(
    many.answers.map((entry: any) => entry.id),
    [second.id, first.id],
  )
  const one = (await lookup.execute({ mode: 'entry', id: first.id }, exec())) as any
  assert.equal(one.answer.id, first.id)
  const missing = (await lookup.execute({ mode: 'entry', ids: [first.id, 999999] }, exec())) as any
  assert.match(String(missing.error), /999999/)
  const tooMany = (await lookup.execute(
    { mode: 'entry', ids: Array.from({ length: 11 }, (_, i) => i + 1) },
    exec(),
  )) as any
  assert.match(String(tooMany.error), /最多 10/)
})

test('queues carry totals, keys and the kind of waiting row', async () => {
  closeStores()
  const { lookup } = tools()
  await lookup.execute({ query: 'QUEUE-MISS' }, exec())
  const misses = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.ok(misses.total >= 1)
  assert.ok(misses.misses[0].key)

  const db = storeFor(exec())
  saveAttribution(db, { error: 'QUEUE-DRAFT', cause: '待补充：占位', solution: [], state: 0 })
  const proposal = saveAttribution(db, {
    error: 'QUEUE-PROPOSAL 有步骤的提案',
    cause: '原因',
    solution: ['一步'],
    state: 0,
  })
  const pending = (await lookup.execute({ mode: 'pending' }, exec())) as any
  assert.ok(pending.total >= 1)
  // By its own error, not by position.
  assert.equal(
    pending.pending.some((row: any) => row.error === 'QUEUE-DRAFT'),
    false,
    '没有步骤的空草稿不进待确认列表',
  )
  const waiting = pending.pending.find((row: any) => row.id === proposal.id)
  assert.ok(waiting, '有步骤的提案在待确认列表里')
  assert.equal(waiting.kind, 'proposal')
  assert.equal(waiting.state, 0)
  assert.equal(waiting.baseSteps, 1, '草稿的步骤记在自身，不在待审子行')
  assert.equal(waiting.adds, 0, '还没有挂 state=2 增量')
})

test('mode pending lists a pure deletion child and all three counts agree', async () => {
  closeStores()
  const db = storeFor(exec())
  const { lookup } = tools()
  const row = saveAttribution(db, {
    error: 'PENDING-DEL-ONLY 只有待删子行',
    cause: '原因',
    solution: ['一步', '二步'],
    state: 1,
  })
  setPendingDelete(db, row.id, 'solution', ['二步'])

  const pending = (await lookup.execute({ mode: 'pending' }, exec())) as any
  const entry = pending.pending.find((one: any) => one.id === row.id)
  assert.ok(entry, '纯待删行出现在待确认列表里')
  assert.equal(entry.state, 1)
  assert.equal(entry.kind, 'deletion')
  assert.match(String(entry.pendingDelete), /solution:二步/)
  assert.deepEqual(entry.solution, [], '纯待删行不回退返回父行方案')
  assert.equal(entry.solutionTotal, 0, '纯待删行没有待新增步骤')
  assert.equal(entry.adds, 0)
  assert.deepEqual(entry.base, ['一步', '二步'], '父行原方案仍在 base 里')
  assert.equal(entry.baseSteps, 2)
  assert.equal(entry.baseTotal, 2)
  assert.equal(bookCounts(db).pending, pending.total, 'stats.pending 与 pending.total 一致')
  assert.equal(listSummary(db).pending, pending.total, 'listSummary.pending 与 pending.total 一致')
})

test('a row with both increment and deletion children appears once with pendingDelete', async () => {
  closeStores()
  const db = storeFor(exec())
  const { lookup } = tools()
  const row = saveAttribution(db, {
    error: 'PENDING-BOTH 同时挂增量与待删',
    cause: '原因',
    solution: ['一步', '二步'],
    state: 1,
  })
  setPendingRemedy(db, row.id, ['新增步骤'])
  setPendingDelete(db, row.id, 'solution', ['二步'])

  const pending = (await lookup.execute({ mode: 'pending' }, exec())) as any
  const matches = pending.pending.filter((one: any) => one.id === row.id)
  assert.equal(matches.length, 1, '同一根行只出现一次')
  assert.equal(matches[0].kind, 'increment')
  assert.match(String(matches[0].pendingDelete), /solution:二步/)
  assert.deepEqual(matches[0].solution, ['新增步骤'], '有增量时仍给增量步骤，不是一律清空')
  assert.equal(matches[0].solutionTotal, 1)
  assert.equal(matches[0].adds, 1)
  assert.deepEqual(matches[0].base, ['一步', '二步'], '父行原方案仍在 base 里')
  assert.equal(bookCounts(db).pending, pending.total)
  assert.equal(listSummary(db).pending, pending.total)
})

test('a withdrawn row with a pending child is pending, and an empty draft is not', async () => {
  closeStores()
  const db = storeFor(exec())
  const { lookup } = tools()
  const row = saveAttribution(db, {
    error: 'PENDING-RETIRED 撤回行挂增量',
    cause: '原因',
    solution: ['一步'],
    state: 1,
  })
  assert.equal(retireAttribution(db, row.id), true)
  setPendingRemedy(db, row.id, ['复活步骤'])
  saveAttribution(db, { error: 'PENDING-EMPTY-DRAFT 空草稿', cause: '占位', solution: [], state: 0 })

  const pending = (await lookup.execute({ mode: 'pending' }, exec())) as any
  const entry = pending.pending.find((one: any) => one.id === row.id)
  assert.ok(entry, '撤回行挂待审子行时也算待确认')
  assert.equal(entry.state, 3)
  assert.equal(entry.kind, 'increment')
  assert.equal(
    pending.pending.some((one: any) => one.error === 'PENDING-EMPTY-DRAFT 空草稿'),
    false,
    '空草稿不在待确认列表',
  )
  assert.equal(bookCounts(db).pending, pending.total)
  assert.equal(listSummary(db).pending, pending.total)
})

test('propose by id fills a draft with the real cause', async () => {
  closeStores()
  const db = storeFor(exec())
  const draft = saveAttribution(db, { error: 'FILL-DRAFT', cause: '待补充：占位', solution: [], state: 0 })
  const { propose } = tools()
  const result = (await propose.execute(
    { entries: [{ id: draft.id, cause: '真正原因', solution: ['补一步'] }] },
    exec(),
  )) as any
  assert.equal(result.entries[0].state, 'filled')
  const row = db.prepare('SELECT cause, solution FROM faults WHERE id = ?').get(draft.id) as {
    cause: string
    solution: string
  }
  assert.equal(row.cause, '真正原因', '占位诊断被替换，不是追加')
  assert.deepEqual(JSON.parse(row.solution), ['补一步'])
})

test('an empty miss list says when it is empty because nothing is being kept', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())

  // With the switch on, nothing changes at all: the everyday path pays not one character.
  setMissLogEnabled(db, true)
  clearMisses(db)
  const missedOn = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.deepEqual(Object.keys(missedOn).sort(), ['misses', 'ok', 'total'], '开关开着时 missed 的字一个字不变')
  assert.deepEqual(missedOn.misses, [], '空列表就是空列表，不带解释')

  // `stats` never carries it: a count in a block of counts is glanced at, not acted on. The moment that needs a
  // sentence is when someone reads the list and finds it empty.
  const statsOn = (await lookup.execute({ mode: 'stats' }, exec())) as any
  assert.deepEqual(
    Object.keys(statsOn.status).sort(),
    ['confirmed', 'db', 'misses', 'pending', 'retired', 'total'],
    'stats 的键集与改动前逐字相同',
  )
  setMissLogEnabled(db, false)
  const statsOff = (await lookup.execute({ mode: 'stats' }, exec())) as any
  assert.equal('note' in statsOff.status, false, 'stats 开关关着也不加：那一个 0 不会被拿去判断缺什么')
  assert.equal(statsOff.status.misses, 0)

  // The list itself is different: someone asked for it on purpose, and an empty answer would read as a clean
  // bill of health. The sentence names the switch, denies the clean bill, and says where to turn it on.
  const missedOff = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.deepEqual(missedOff.misses, [])
  assert.match(String(missedOff.note), /miss log is off/, '说出开关没打开')
  assert.match(String(missedOff.note), /not "nothing is missing"/, '否认这个空等于没有漏')
  assert.match(String(missedOff.note), /panel/, '告诉去哪儿打开')

  // A list with rows needs no sentence: the rows themselves say it is recording.
  recordMiss(db, '开关关着时正好有一条记录', Date.now(), 'with-switch-off')
  const missedRows = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.ok(missedRows.misses.length > 0)
  assert.equal('note' in missedRows, false, '有行就不加说明')

  setMissLogEnabled(db, true)
})

test('a miss log that throws says so, and a successful write takes it back', async () => {
  closeStores()
  const { lookup } = tools()
  const db = storeFor(exec())
  setMissLogEnabled(db, true)
  // A cold book answers a new miss with the warm-up meter and never touches the list, so this test heats it out of
  // the way: what is under test is the write, not the meter.
  setWarmupMinEntries(db, 0)
  clearMisses(db)

  // Healthy and recording: no sentence, and the question is kept.
  const before = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.equal('note' in before, false, '正常在记时 missed 不加任何说明')
  await lookup.execute({ query: '异常探针：记录正常时的一句' }, exec())
  assert.ok((await lookup.execute({ mode: 'missed' }, exec())).misses.length > 0, '正常时问法确实被记下')

  // The writer throws the way a full disk or a closed table does. Only the miss table is broken: the lookup
  // itself must not fail, because the caller asked about a fault, not about the miss table.
  const original = db.prepare.bind(db)
  const breakMissTable = () => {
    ;(db as any).prepare = (sql: string) => {
      if (/INTO misses|\bFROM misses\b/i.test(sql)) throw new Error('disk I/O error')
      return original(sql)
    }
  }
  breakMissTable()
  try {
    const miss = (await lookup.execute({ query: '异常探针：写入会抛错的一句' }, exec())) as any
    // A cold book answers a miss with the meter rather than the miss page; either way the write failure is not the
    // caller's error.
    assert.equal(miss.ok, true, '写失败不让调用方看到错误')
    assert.equal(miss.hit ?? false, false, '写失败不影响这次查询本身的结论')
  } finally {
    ;(db as any).prepare = original
  }

  // Three states, three different answers: the switch says keep, the last write says it could not. Without this
  // sentence the broken log and the switched-off log look identical -- both an empty list with no explanation.
  const broken = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.match(String(broken.note), /keeping the miss log failed/, '说出记录失败，而不是一声不响')
  assert.doesNotMatch(String(broken.note), /miss log is off/, '失败时不说成开关关着')
  // Said even with rows in it: the rows on screen may predate the break.
  assert.ok(broken.misses.length > 0, '已有行照常返回')
  // `stats` stays silent, as agreed: a count in a block of counts is glanced at.
  const statsBroken = (await lookup.execute({ mode: 'stats' }, exec())) as any
  assert.equal('note' in statsBroken.status, false, 'stats 仍然不加')

  // A successful write proves the log works again, so the sentence goes away by itself -- no restart, no click.
  // A wording already on file exercises the same write path without depending on the warm-up meter: this book is
  // still cold, and a cold one answers a new miss with the meter before the list is ever touched.
  await lookup.execute({ query: '异常探针：记录正常时的一句' }, exec())
  const healed = (await lookup.execute({ mode: 'missed' }, exec())) as any
  assert.equal('note' in healed, false, '写入成功一次就不再报错')

  // And the failure is what the panel reads, next to the switch.
  const api = createApi()
  assert.equal(((await api['settings.miss']({}, exec())) as any).missBroken, false, '正常时面板读到未失败')
  breakMissTable()
  try {
    await lookup.execute({ query: '异常探针：面板也要看得出来' }, exec())
  } finally {
    ;(db as any).prepare = original
  }
  assert.equal(((await api['settings.miss']({}, exec())) as any).missBroken, true, '失败后面板读到 missBroken')

  // Switching the list on is a reader acting on the warning; that clears it, because the next write decides again.
  setMissLogEnabled(db, true)
  assert.equal(((await api['settings.miss']({}, exec())) as any).missBroken, false, '重新打开后清掉失败标记')
  clearMisses(db)
})

test('propose rejects unknown fields instead of dropping them silently', async () => {
  closeStores()
  const { propose } = tools()
  const result = (await propose.execute(
    {
      entries: [{ error: 'UNKNOWN-FIELD', cause: '原因', solution: ['一步'], fix: 'upgrade' }],
    },
    exec(),
  )) as any
  assert.match(String(result.rejected[0].error), /未知字段: fix/)
})

test('propose carries labels and keeps evidence as given', async () => {
  closeStores()
  const db = storeFor(exec())
  const { propose } = tools()
  const result = (await propose.execute(
    {
      entries: [
        {
          error: 'DOMAIN-SECRET',
          cause: '原因',
          solution: ['一步'],
          tags: ['app'],
          evidence: 'Authorization: Bearer SECRET-TOKEN',
        },
      ],
    },
    exec(),
  )) as any
  assert.equal(result.ok, true)
  const row = db.prepare('SELECT tags, evidence FROM faults WHERE error = ?').get('DOMAIN-SECRET') as {
    tags: string
    evidence: string | null
  }
  assert.equal(row.tags.split('\n')[0], 'app')
  assert.equal(String(row.evidence).includes('SECRET-TOKEN'), true, 'evidence 原样保存')
})

test('a draft may arrive without a tag, but cannot be confirmed without one', async () => {
  closeStores()
  const db = storeFor(exec())
  const { propose } = tools()
  // The panel requires all five boxes from a person. This path keeps taking a draft as it comes:
  // 先收录后补 -- refusing a draft for being a draft would lose the question.
  const result = (await propose.execute(
    { entries: [{ error: 'BARE-DRAFT', cause: '原因', solution: ['一步'] }] },
    exec(),
  )) as any
  assert.equal(result.ok, true, '不带证据、不带标签的提案照样能进')
  const row = db.prepare('SELECT id, tags, evidence, state FROM faults WHERE error = ?').get('BARE-DRAFT') as {
    id: number
    tags: string
    evidence: string | null
    state: number
  }
  assert.equal(row.state, 0, '进来的是草稿，等人确认')
  assert.equal(row.evidence, null, '没有证据就是 null，不编一条')
  assert.equal(row.tags, '', '没给标签就是空：不再落一个「通用」冒充标签')
  // A row with no label is in the book but no tag filter will reach it, and it cannot be confirmed either.
  // #357 landed that way once and a person completed the labels afterwards, so the reply says both halves --
  // what breaks and the one call that still fixes it (`{id, tags}` now works on an unconfirmed row).
  assert.match(String(result.note), /no tags given/, '没带标签要当场说')
  assert.match(String(result.note), /cannot be confirmed/, '说清不补标签就确认不了，不只是搜不到')
  assert.match(String(result.note), /\{id, tags\}/, '并给出补救的那一个调用')
  assert.doesNotMatch(String(result.note), /waiting for the user in the panel/, '这条提示替掉默认那句等待说明')

  // The other half of 先收录后补: the draft is welcome, but nobody can write it into the fault list without
  // a label -- every label line is a label and the first is the most important one, so an empty box means the
  // decision has not been made yet.
  assert.equal(confirmAttribution(db, row.id), false, '没有标签不许确认')
  updateAttribution(db, row.id, { tags: 'app' })
  assert.equal(confirmAttribution(db, row.id), true, '补上标签就能确认')
})

test('propose guards step length, and lets a confirmed cause wait beside the answer', async () => {
  closeStores()
  const db = storeFor(exec())
  const confirmed = saveAttribution(db, {
    error: 'GUARD-CONFIRMED',
    cause: '原原因',
    solution: ['原步骤'],
    state: 1,
  })
  const { propose } = tools()
  const tooLong = (await propose.execute(
    { entries: [{ error: 'GUARD-LONG', cause: '原因', solution: ['x'.repeat(2001)] }] },
    exec(),
  )) as any
  assert.match(String(tooLong.rejected[0].error), /solution 最多 2000 字符/)

  // A cause rides along with the solution into the one waiting row; the answer itself keeps its own text.
  const conflict = (await propose.execute(
    { entries: [{ id: confirmed.id, cause: '另写原因', solution: ['新步骤'] }] },
    exec(),
  )) as any
  assert.equal(conflict.ok, true, '带上原因不再算冲突')
  assert.equal(conflict.entries[0].pending, true)
  const row = db.prepare('SELECT cause FROM faults WHERE id = ?').get(confirmed.id) as { cause: string }
  assert.equal(row.cause, '原原因', '正文的 cause 没被改写，新的那条在子行里')

  // Evidence waits like the solution do: it says what the fix rests on, so accepting it fills a field that is
  const evidence = (await propose.execute({ entries: [{ id: confirmed.id, evidence: 'NEW EVIDENCE' }] }, exec())) as any
  // empty rather than rewriting a conclusion.
  assert.equal(evidence.ok, true)
  assert.equal(evidence.entries[0].pending, true, '在等，不是在改')

  // Solutions alone are the one thing that still lands: they wait beside the answer for a person to accept.
  const filled = (await propose.execute({ entries: [{ id: confirmed.id, solution: ['新步骤'] }] }, exec())) as any
  assert.equal(filled.ok, true)
  assert.equal(filled.entries[0].state, 'amended', '挂上待确认步骤也算一次修改，不是 unchanged')
  assert.match(String(filled.note), /amended/, 'note 不能再说等待确认')
  const withEvidence = db.prepare('SELECT evidence FROM faults WHERE id = ?').get(confirmed.id) as {
    evidence: string | null
  }
  assert.equal(withEvidence.evidence, null, '被拒的 evidence 没有落库：已确认结论的证据由人补')
})

test('get returns the whole row with its state', async () => {
  closeStores()
  const e = exec()
  const { lookup } = tools()
  const db = storeFor(e)
  const row = db
    .prepare('SELECT id, error FROM faults WHERE error = ?')
    .get('跑测试前忘了先 npm run build，测的是旧代码') as { id: number; error: string }
  const hit = (await lookup.execute({ query: row.error }, e)) as any
  assert.equal(hit.hit, true)
  const id = answerAt(hit).answers[0].id
  const got = (await lookup.execute({ mode: 'entry', id }, exec())) as any
  assert.equal(got.answer.id, id)
  assert.equal(got.answer.state, 1)
  // A confirmed row with no waiting solution: `state: 1` plus an empty `proposal` already says "answer".
  assert.deepEqual(got.answer.proposal, [])
  assert.equal(typeof got.answer.source, 'string')
})

test('a cause, a source and a removal this model filed can all be taken back', async () => {
  closeStores()
  const db = storeFor(exec())
  const { propose, maintain } = tools()
  const saved = saveAttribution(db, {
    error: 'WITHDRAW-ALL 原文一句\nWITHDRAW-ALL 第二句',
    cause: '原来的原因',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)

  // File all three, one call each, the way a model would.
  await propose.execute({ entries: [{ id: saved.id, cause: '更准的原因', evidence: '日志一行' }] }, exec())
  await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['WITHDRAW-ALL 原文一句'], target: 'wording' },
    exec(),
  )
  const held = getAttribution(db, saved.id)!
  assert.equal(held.pendingCause, '更准的原因')
  assert.equal(held.pendingEvidence, '日志一行')
  assert.ok(String(held.pendingDelete ?? '').includes('WITHDRAW-ALL 原文一句'))

  // Withdraw the cause and the source: an empty value is the withdrawal, the same gesture as an empty wording.
  const causeBack = (await propose.execute({ entries: [{ id: saved.id, cause: '' }] }, exec())) as any
  assert.equal(causeBack.ok, true)
  assert.equal(getAttribution(db, saved.id)!.pendingCause, '')
  const evidenceBack = (await propose.execute({ entries: [{ id: saved.id, evidence: '' }] }, exec())) as any
  assert.equal(evidenceBack.ok, true)
  assert.equal(getAttribution(db, saved.id)!.pendingEvidence, '')

  // Withdraw the removal: an empty list. The child row goes, so the answer is editable again.
  const dropBack = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: [], target: 'wording' },
    exec(),
  )) as any
  assert.equal(dropBack.ok, true)
  assert.equal(dropBack.pending, true, '撤掉的是那条待删除')
  const after = getAttribution(db, saved.id)!
  assert.equal(after.pendingDelete, '', '待删除不再等着')
  assert.match(after.error, /WITHDRAW-ALL 原文一句/, '原文一个字没动')

  // Nothing waiting is an answer, not a failure, and it says so.
  const none = (await maintain.execute(
    { action: 'dropWording', id: saved.id, lines: [], target: 'wording' },
    exec(),
  )) as any
  assert.equal(none.ok, true)
  assert.equal(none.pending, false)
  assert.match(none.note, /nothing was waiting/)
})

test('withdrawing the last thing a waiting row held leaves no empty child behind', async () => {
  // An empty child is not a harmless leftover: retiring a row is refused while any waiting child exists, so an
  // empty one would keep the answer out of the recycle bin and draw a blank entry in the waiting list.
  closeStores()
  const db = storeFor(exec())
  const { propose } = tools()
  const saved = saveAttribution(db, {
    error: 'EMPTY-CHILD 原文一句',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 1,
  } as any)
  const children = () =>
    Number((db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(saved.id) as { n: number }).n)

  // A cause alone: withdrawing it empties the row, so the row goes.
  await propose.execute({ entries: [{ id: saved.id, cause: '临时原因' }] }, exec())
  assert.equal(children(), 1, '先有一条待确认子行')
  await propose.execute({ entries: [{ id: saved.id, cause: '' }] }, exec())
  assert.equal(children(), 0, '撤掉最后一个字段后子行不再留着')

  // Nothing waits now, so the answer can leave for the recycle bin -- an empty child would have refused this.
  assert.equal(retireBlocked(db, saved.id), null, '空子行不再挡撤回')

  // A cause beside a solution is not empty: withdrawing only the cause keeps the row that still holds the steps.
  await propose.execute({ entries: [{ id: saved.id, cause: '临时原因', solution: ['第二步'] }] }, exec())
  await propose.execute({ entries: [{ id: saved.id, cause: '' }] }, exec())
  assert.equal(children(), 1, '还挂着步骤，子行必须留下')
  const kept = getAttribution(db, saved.id)!
  assert.equal(kept.pendingCause, '', '原因已撤')
  assert.ok(JSON.stringify(kept.proposal).includes('第二步'), '步骤还在')
  // A row with a real waiting change is still protected, which is the point of counting children.
  assert.equal(retireBlocked(db, saved.id), 'has-child', '还挂着步骤时不许撤回')
})

test('a model can withdraw waiting solution and labels, and read back waiting evidence', async () => {
  closeStores()
  const db = storeFor(exec())
  const { propose } = tools()
  const saved = saveAttribution(db, {
    error: 'WITHDRAW-LIST 原文一句',
    cause: '原因',
    solution: ['一步', '二步'],
    tags: 'app',
    state: 1,
  } as any)
  const filed = (await propose.execute(
    {
      entries: [
        {
          id: saved.id,
          solution: ['PENDING-SOL-1', 'PENDING-SOL-2'],
          tags: ['PENDING-TAG'],
          evidence: 'PENDING-EVIDENCE',
        },
      ],
    },
    exec(),
  )) as any
  assert.equal(filed.ok, true)
  const held = getAttribution(db, saved.id)!
  assert.deepEqual(held.proposal, ['PENDING-SOL-1', 'PENDING-SOL-2'])
  assert.deepEqual(held.pendingTags, ['PENDING-TAG'])
  assert.equal(held.pendingEvidence, 'PENDING-EVIDENCE')
  assert.equal(getEntryFor(exec(), saved.id).entry?.pendingEvidence, 'PENDING-EVIDENCE', '面板卡片读得到待确认证据')

  // An empty list is the withdrawal for a waiting solution and labels, the same gesture as an empty string for
  // wording/cause/evidence.
  const solutionBack = (await propose.execute({ entries: [{ id: saved.id, solution: [] }] }, exec())) as any
  assert.equal(solutionBack.ok, true)
  assert.deepEqual(solutionBack.entries[0].withdrawnSolution, ['PENDING-SOL-1', 'PENDING-SOL-2'])
  assert.equal(solutionBack.entries[0].state, 'amended')
  assert.deepEqual(getAttribution(db, saved.id)!.proposal, [])
  assert.deepEqual(getAttribution(db, saved.id)!.pendingTags, ['PENDING-TAG'], '标签和证据还在等确认')
  assert.equal(getAttribution(db, saved.id)!.pendingEvidence, 'PENDING-EVIDENCE')

  const tagsBack = (await propose.execute({ entries: [{ id: saved.id, tags: [] }] }, exec())) as any
  assert.equal(tagsBack.ok, true)
  assert.deepEqual(tagsBack.entries[0].withdrawnTags, ['PENDING-TAG'])
  assert.deepEqual(getAttribution(db, saved.id)!.pendingTags, [])

  // The other two withdrawals leave nothing behind too.
  await propose.execute({ entries: [{ id: saved.id, evidence: '' }] }, exec())
  assert.equal(
    Number((db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(saved.id) as { n: number }).n),
    0,
    '撤回最后一个待确认字段后不留下空子行',
  )

  // Deleting the last step on a confirmed row is a waiting deletion, and it stays withdrawable.
  const drop = (await tools().maintain.execute(
    { action: 'dropWording', id: saved.id, lines: ['二步'], target: 'solution' },
    exec(),
  )) as any
  assert.equal(drop.ok, true)
  assert.equal(drop.pending, true)
  const dropBack = (await tools().maintain.execute(
    { action: 'dropWording', id: saved.id, lines: [], target: 'solution' },
    exec(),
  )) as any
  assert.equal(dropBack.ok, true)
  assert.equal(getAttribution(db, saved.id)!.pendingDelete, '')
})

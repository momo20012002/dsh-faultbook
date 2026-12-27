import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { openDatabase } from '../src/db/schema.ts'
import { DatabaseSync } from 'node:sqlite'
import { ftsPhrase, queryAttribution } from '../src/db/query.ts'
import { saveAttribution } from '../src/db/save.ts'
import {
  confirmAttribution,
  deleteAttribution,
  updateAttribution,
  acceptProposal,
  rejectProposal,
  rejectAttribution,
} from '../src/db/approve.ts'
import { setPendingRemedy } from '../src/db/pending-changes.ts'
import { listAttributions, getAttribution } from '../src/db/entries.ts'
import { flushHits } from '../src/db/hits.ts'
import { loadSeed, reloadSeed, type SeedPack } from './support/seed-loader.ts'

const here = dirname(fileURLToPath(import.meta.url))
const seed = JSON.parse(readFileSync(join(here, 'fixtures', 'seed.json'), 'utf8')) as SeedPack
// Every pack the store loads, or a test would fail for a row that merely lives in another file.
const packs = [seed]

function fresh() {
  const db = openDatabase(':memory:')
  for (const pack of packs) loadSeed(db, pack)
  return db
}

test('an exact error hits, and the hit is counted', () => {
  const db = fresh()
  const first = queryAttribution(db, { error: 'esbuild 产物搜不到中文' })
  assert.equal(first.hit, true)
  assert.equal(first.entries[0].error, 'esbuild 产物搜不到中文')
  assert.equal(first.entries[0].state, 1)
  assert.ok(Array.isArray(first.entries[0].solution))
  const second = queryAttribution(db, { error: 'esbuild 产物搜不到中文' })
  assert.equal(second.entries[0].hit_count, first.entries[0].hit_count + 1)
})

test('a bare identifier from a seed row hits on its own, and a date does not', () => {
  const db = fresh()
  const line = seed.entries
    .find((e) => e.code === 'DSH007')!
    .error.split('\n')
    .pop()!
  assert.equal(queryAttribution(db, { error: line }).hit, true, '报错中的代码行本身就是种子的一条原文')
  assert.equal(queryAttribution(db, { error: line }).match, 'exact')
  assert.equal(queryAttribution(db, { error: 'esbuild 产物搜不到中文' }).hit, true)
  assert.equal(queryAttribution(db, { error: '20261018' }).hit, false, '日期不应当当成错误码')
})

test('one row can hold several wordings, and any whole line answers it', () => {
  const db = fresh()
  const saved = saveAttribution(db, {
    error: 'ZETA-9001 签名文件不存在\nZETA-9001 安装时找不到签名文件',
    cause: '签名缺失',
    solution: ['重新签名后再装'],
    state: 1,
    tags: 'dsh',
  })

  for (const wording of ['ZETA-9001 签名文件不存在', 'ZETA-9001 安装时找不到签名文件']) {
    const found = queryAttribution(db, { error: wording })
    assert.equal(found.hit, true, wording + ' 应当命中')
    assert.equal(found.match, 'exact', wording + ' 应当按整行精确命中')
    assert.equal(found.entries[0].id, saved.id)
  }

  // A variant that is already a line of the row joins it rather than opening a twin.
  const again = saveAttribution(db, {
    error: 'ZETA-9001 安装时找不到签名文件',
    cause: '签名缺失',
    solution: ['重新签名后再装'],
    state: 1,
    tags: 'dsh',
  })
  assert.equal(again.merged, true)
  assert.equal(again.id, saved.id)
})

test('a repeat hit is summed in memory instead of writing the file again', () => {
  const db = fresh()
  const error = 'esbuild 产物搜不到中文'
  const row = () => listAttributions(db, 1).find((r) => r.error === error)!
  queryAttribution(db, { error })
  const afterFirst = row()
  queryAttribution(db, { error })
  assert.equal(row().hit_count, afterFirst.hit_count, '窗口内的重复命中先记在内存里,不再动文件')
  flushHits(db)
  assert.equal(row().hit_count, afterFirst.hit_count + 1, '结算时补上这一次')
})

test('an exact error returns one entry, and only that one is counted', () => {
  const db = fresh()
  const r = queryAttribution(db, { error: 'esbuild 产物搜不到中文' })
  assert.equal(r.hit, true)
  assert.equal(r.entries.length, 1, '精确命中只回 1 条,免得模型白读')
  // 录入本身就是第一次使用(计数从 1 起),这次查询再加 1。
  assert.equal(r.entries[0].hit_count, 2)
})

test('a error full of FTS5 syntax does not blow up', () => {
  const db = fresh()
  const r = queryAttribution(db, { text: "Identifier 'xxx' has already been declared" })
  assert.equal(r.hit, true)
  assert.match(r.entries[0].error, /Identifier/)
})

test('a two-character Chinese word still finds its entry through LIKE', () => {
  const db = fresh()
  // This word appears in several rows across both packs, and the LIKE pass returns at most three. Which of
  // those three sorts first is not this test's subject: `updated_at` holds seconds, so when the packs were
  // loaded a second apart the `updated_at DESC` tie-break decides it. Narrowing to the pack the row lives in
  // leaves two matches, both of which fit in the page, so the assertion below only claims what the test is
  // for — the word reaches the row through LIKE at all.
  const r = queryAttribution(db, { text: '缓存', tags: ['dsh'] })
  assert.equal(r.hit, true)
  assert.equal(r.match, 'like')
  assert.ok(
    r.entries.some((entry) => (entry.error + entry.cause + entry.solution.join('')).includes('缓存')),
    'the row carrying the word is among the LIKE hits',
  )
})

test('noise and one-letter queries do not hit', () => {
  const db = fresh()
  for (const q of ['*', 'AND', '(', 'a', '的', '错', 'er']) {
    assert.equal(queryAttribution(db, { error: q }).hit, false, `${q} 不该命中`)
  }
  assert.equal(queryAttribution(db, { error: '缓存' }).hit, true, '两字中文仍可命中')
})

test('an empty query returns nothing, not the whole table', () => {
  const db = fresh()
  assert.deepEqual(queryAttribution(db, {}), { hit: false, entries: [], match: 'none' })
  assert.deepEqual(queryAttribution(db, { error: '   ', text: '' }), { hit: false, entries: [], match: 'none' })
})
test('a LIKE wildcard in the query is taken literally', () => {
  const db = fresh()
  // `%` appears nowhere in the pack: taken as a wildcard it would match every row.
  assert.equal(queryAttribution(db, { error: '%' }).hit, false)
  // `_` does appear, in several triggers. As a wildcard it would match every row, so the property to
  // check is that each hit really contains one and that the whole pack did not come back.
  const underscore = queryAttribution(db, { error: '_' })
  assert.equal(underscore.hit, true)
  assert.ok(underscore.entries.length > 0)
  // 步骤也参与匹配，所以下划线出现在这三处任一处都算真命中。
  assert.ok(
    underscore.entries.every((e) => (e.error + ' ' + e.cause + ' ' + e.solution.join(' ')).includes('_')),
    '只应命中真的含下划线的条目(触发特征/根因/步骤)',
  )
  assert.ok(underscore.entries.length < seed.entries.length, '返回全部就说明下划线被当成了通配符')
})

test('a saved suggestion stays invisible until a human confirms it', () => {
  const db = fresh()
  const { id } = saveAttribution(db, {
    error: 'PKG-9999',
    cause: '依赖版本冲突',
    solution: ['先 pnpm update'],
    tags: 'app',
  })
  assert.equal(queryAttribution(db, { error: 'PKG-9999' }).hit, false)
  assert.equal(listAttributions(db, 0).length, 1)
  confirmAttribution(db, id)
  const after = queryAttribution(db, { error: 'PKG-9999' })
  assert.equal(after.hit, true)
  assert.equal(after.entries[0].state, 1)
  deleteAttribution(db, id)
  assert.equal(queryAttribution(db, { error: 'PKG-9999' }).hit, false)
  assert.equal(listAttributions(db, 0).length, 0)
})

test('a repeated error gains the new solution instead of a second row', () => {
  const db = fresh()
  const first = saveAttribution(db, {
    error: 'PKG-5555',
    cause: '依赖损坏',
    solution: ['删 node_modules', '重装'],
    tags: 'app',
  })
  assert.equal(first.merged, false)
  const again = saveAttribution(db, {
    error: 'PKG-5555',
    cause: '依赖损坏',
    solution: ['重装', '再 pnpm install'],
    tags: 'app',
  })
  assert.equal(again.merged, true)
  assert.equal(again.id, first.id)
  const rows = listAttributions(db, 0).filter((r) => r.error === 'PKG-5555')
  assert.equal(rows.length, 1, '同一触发特征不应出现第二行')
  assert.deepEqual(rows[0].solution, ['删 node_modules', '重装', '再 pnpm install'])
  assert.ok(rows[0].cause.includes('依赖损坏'), '根因保留原句')
})

test('an edit replaces what it is given and refuses a error clash', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'EDIT-1', cause: '原诊断', solution: ['旧步骤'], tags: 'app' })
  const ok = updateAttribution(db, id, { cause: '新诊断', solution: ['新步骤一', '新步骤二'] })
  assert.equal(ok.ok, true)
  const row = listAttributions(db, 0).find((r) => r.id === id)!
  assert.equal(row.cause, '新诊断', '编辑是替换,不是追加')
  assert.deepEqual(row.solution, ['新步骤一', '新步骤二'])
  // 换成一条已经存在的触发特征必须被挡住
  const clash = updateAttribution(db, id, { error: 'esbuild 产物搜不到中文' })
  assert.equal(clash.ok, false)
  assert.match(String(clash.error), /同一原始错误/)
  assert.equal(updateAttribution(db, 999999, { cause: 'x' }).ok, false)
})

test('the label text is written whole: an update never rebuilds it from two words', () => {
  const db = fresh()
  const { id } = saveAttribution(db, {
    error: 'API-1',
    cause: '某版本前提',
    solution: ['步骤'],
    tags: 'app',
  })
  const row = listAttributions(db, 0).find((r) => r.id === id)!
  assert.equal(row.tags, 'app', '只给了分类，就只有一个标签')
  // The whole text goes in, so every label line survives the edit.
  assert.equal(updateAttribution(db, id, { tags: 'app\n版本:API21\n工具:PowerShell' }).ok, true)
  const after = listAttributions(db, 0).find((r) => r.id === id)!
  assert.equal(after.tags, 'app\n版本:API21\n工具:PowerShell')
  // An edit that says nothing about labels leaves the text exactly as it was.
  assert.equal(updateAttribution(db, id, { cause: '改了根因' }).ok, true)
  assert.equal(listAttributions(db, 0).find((r) => r.id === id)!.tags, after.tags, '没有隐式重建')
})

test('natural phrasing still finds the row it is describing', () => {
  const db = fresh()
  // The stored sentence keeps its particles; a person retyping it drops them.
  const stored = listAttributions(db, 1).find((r) => r.error === '重建 lib/client.js 后宿主仍服务旧 bundle')!
  assert.ok(stored, '种子里应有这条')
  const natural = '重新构建之后客户端脚本还是旧的缓存内容'
  const hit = queryAttribution(db, { text: natural })
  assert.equal(hit.hit, true, '相近说法应当仍能命中该种子')
  assert.equal(hit.entries[0].id, stored.id)
  // Unrelated prose is not a match.
  const stray = queryAttribution(db, { text: '今天天气晴朗适合出门散步看风景二十个字' })
  assert.equal(stray.hit, false, '只共用一个片段不应命中')
})

test('a word shared with one row is not a match for an unrelated string', () => {
  const db = fresh()
  // 两个片段重叠地打在同一个词（Promise）上时必须只算一次证据。
  const r = queryAttribution(db, { error: 'PROMISE-1' })
  assert.equal(r.hit, false, '库里没有这条，不应因为别处有 Promise 就命中')
})

test('a query result carries the first hit and the api level', () => {
  const db = fresh()
  const { id } = saveAttribution(db, {
    error: 'CARRY-1',
    cause: '带版本',
    solution: ['一步'],
    tags: 'app\n版本:API14',
  })
  confirmAttribution(db, id)
  const r = queryAttribution(db, { error: 'CARRY-1' })
  assert.equal(r.hit, true)
  assert.equal(r.entries[0].tags, 'app\n版本:API14', '模型侧必须看到完整的标签文本')
})

test('a seed entry keeps the source it came with', () => {
  const db = fresh()
  const rows = listAttributions(db, 1)
  const missing = rows.filter((r) => !r.source)
  assert.equal(missing.length, 0, '种子里的每条都必须带来源')
})

test('an edit keeps omitted fields and refuses emptying the cause or the solution', () => {
  const db = fresh()
  const { id } = saveAttribution(db, {
    error: 'CLEAR-1',
    cause: '写错了',
    solution: ['一', '二'],
    tags: 'app',
  })
  confirmAttribution(db, id)
  // 只给 solution：cause 必须原样保留
  assert.equal(updateAttribution(db, id, { solution: ['一'] }).ok, true)
  let row = listAttributions(db, 1).find((r) => r.id === id)!
  assert.equal(row.cause, '写错了', '没提到的字段不该被动')
  assert.deepEqual(row.solution, ['一'])
  // 清空根因或步骤会让已确认结论变成空壳，必须拒绝
  assert.equal(updateAttribution(db, id, { cause: '   ' }).ok, false)
  assert.equal(updateAttribution(db, id, { solution: [] }).ok, false)
  row = listAttributions(db, 1).find((r) => r.id === id)!
  assert.equal(row.cause, '写错了')
  assert.deepEqual(row.solution, ['一'])
})

test('merging into an empty cause does not leave a blank first line', () => {
  const db = fresh()
  // A row nobody has confirmed is still being written, so a save merges into it in place.
  const { id } = saveAttribution(db, { error: 'MERGE-EMPTY', cause: '先写的', solution: ['一'], tags: 'app' })
  db.prepare('UPDATE faults SET cause = ? WHERE id = ?').run('', id)
  const merged = saveAttribution(db, { error: 'MERGE-EMPTY', cause: '后补的', solution: ['二'], tags: 'app' })
  assert.equal(merged.merged, true)
  const row = listAttributions(db, 0).find((r) => r.id === id)!
  assert.equal(row.cause, '后补的', '空根因上追加不该留下开头的换行')
  assert.equal(row.cause.startsWith('\n'), false)
})

test('solution for a confirmed row wait beside it instead of editing it', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'PROPOSE-1', cause: '根因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  // The model comes back with another step for a row a person already confirmed.
  const again = saveAttribution(db, {
    error: 'PROPOSE-1',
    cause: '根因',
    solution: ['一', '二'],
    tags: 'app',
  })
  assert.equal(again.merged, true)
  assert.equal(again.proposed, 1, '只有新步骤挂成增量')
  const pendingRow = listAttributions(db, 1).find((r) => r.id === id)!
  assert.deepEqual(pendingRow.solution, ['一'], '已确认的解决方案不动')
  assert.deepEqual(pendingRow.proposal, ['二'], '新步骤挂在该行上等复核')
  // The same step offered twice is not queued twice.
  assert.equal(saveAttribution(db, { error: 'PROPOSE-1', cause: '根因', solution: ['二'], tags: 'app' }).proposed, 0)

  // The pending list is what needs a person, so the row shows up there while it carries an increment.
  assert.ok(listAttributions(db, 0).some((r) => r.id === id && r.state === 1))
  acceptProposal(db, id)
  const accepted = listAttributions(db, 1).find((r) => r.id === id)!
  assert.deepEqual(accepted.solution, ['一', '二'], '接受后增量进入解决方案')
  assert.deepEqual(accepted.proposal, [])
  assert.equal(
    listAttributions(db, 0).some((r) => r.id === id),
    false,
    '没有增量就不再出现在待确认列表',
  )
})

test('a second cause waits beside a confirmed answer instead of rewriting it', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'CAUSE-WAIT-1', cause: '原原因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  // A model comes back with a different diagnosis for the row a person confirmed. A conclusion is not an
  // addition: the row keeps reading the way the person left it, and the new text waits.
  saveAttribution(db, { error: 'CAUSE-WAIT-1', cause: '另一个原因', solution: ['一'], tags: 'app' })
  const waiting = listAttributions(db, 1).find((r) => r.id === id)!
  assert.equal(waiting.cause, '原原因', '已确认的原因不被机器改写')
  assert.equal(waiting.pendingCause, '另一个原因', '新原因挂在该行上等复核')

  // Accepting is the "覆盖" the person asked for: the row now reads the new diagnosis.
  acceptProposal(db, id)
  const accepted = listAttributions(db, 1).find((r) => r.id === id)!
  assert.equal(accepted.cause, '另一个原因', '采纳后原因换成新的那一条')
  assert.equal(accepted.pendingCause, '', '采纳后没有待确认的原因')

  // Discarding keeps the confirmed one, which is the other half of the choice.
  saveAttribution(db, { error: 'CAUSE-WAIT-1', cause: '第三个原因', solution: ['一'], tags: 'app' })
  rejectProposal(db, id)
  const kept = listAttributions(db, 1).find((r) => r.id === id)!
  assert.equal(kept.cause, '另一个原因', '放弃后原因保持原样')
  assert.equal(kept.pendingCause, '')

  // The same cause arriving again is not a change, and neither is one already waiting: a queue that grows on
  // repetition would ask a person to decide about the same sentence twice.
  assert.equal(
    saveAttribution(db, { error: 'CAUSE-WAIT-1', cause: '另一个原因', solution: ['一'], tags: 'app' }).changed,
    false,
  )
})

test('the waiting list shows an increment as its own row, so 保存 arrives with the child id', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'CHILD-SAVE-1', cause: '根因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  saveAttribution(db, { error: 'CHILD-SAVE-1', cause: '根因', solution: ['一', '二'], tags: 'app' })
  // The child is what the panel lists while it waits; its tags are empty on purpose (it carries only the
  // increment), which used to fail the "no label, no confirmation" rule and made 保存 skip it without saying
  // which row. A child id has to mean "confirm the answer it belongs to".
  const child = db.prepare('SELECT id, tags FROM faults WHERE parent_id = ? AND state = 2').get(id) as {
    id: number
    tags: string
  }
  assert.equal(child.tags, '', '子行只装新增步骤，不带标签')
  assert.equal(confirmAttribution(db, child.id), true, '传子行 id 也能确认')

  const accepted = listAttributions(db, 1).find((r) => r.id === id)!
  assert.deepEqual(accepted.solution, ['一', '二'], '子行的步骤并进父条目')
  assert.deepEqual(accepted.proposal, [], '父条目不再挂着改动')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(id) as { n: number }).n,
    0,
    '并进去之后子行删除',
  )
})

test('a batch confirm keeps one transaction, even for a row with an increment', () => {
  // `entries.confirm` wraps the whole batch in BEGIN. A child row is accepted through `acceptProposal`, which
  // used to open a second transaction of its own: SQLite refused it, the batch rolled back as a unit, and 保存
  // looked like a dead button while the panel held the only copy of the reason. The batch is the one owner.
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'BATCH-TX-1', cause: '根因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  saveAttribution(db, { error: 'BATCH-TX-1', cause: '根因', solution: ['一', '二'], tags: 'app' })
  const other = saveAttribution(db, { error: 'BATCH-TX-2', cause: '另一个根因', solution: ['甲'], tags: 'app' })
    .id as number

  db.exec('BEGIN')
  try {
    assert.equal(confirmAttribution(db, other), true, '普通草稿照常确认')
    assert.equal(confirmAttribution(db, id), true, '带增量的行也能在同一个事务里确认')
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  assert.deepEqual(listAttributions(db, 1).find((r) => r.id === id)!.solution, ['一', '二'], '步骤并进去了')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(id) as { n: number }).n,
    0,
    '子行删除',
  )
})

test('a person who writes the solution ends the waiting proposal', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'TAKEOVER-1', cause: '根因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  saveAttribution(db, { error: 'TAKEOVER-1', cause: '根因', solution: ['模型提的'], tags: 'app' })
  assert.deepEqual(listAttributions(db, 1).find((r) => r.id === id)!.proposal, ['模型提的'])

  // The person writes the solution themselves: that act answers the proposal.
  updateAttribution(db, id, { solution: ['人写的'] })
  const row = listAttributions(db, 1).find((r) => r.id === id)!
  assert.deepEqual(row.solution, ['人写的'])
  assert.deepEqual(row.proposal, [], '人工编辑后增量作废,之后保存不该把它塞回来')
})

test('discarding a confirmed row drops the increment, not the row', () => {
  const db = fresh()
  const { id } = saveAttribution(db, { error: 'PROPOSE-2', cause: '根因', solution: ['一'], tags: 'app' })
  confirmAttribution(db, id)
  saveAttribution(db, { error: 'PROPOSE-2', cause: '根因', solution: ['二'], tags: 'app' })
  rejectAttribution(db, id)
  const row = listAttributions(db, 1).find((r) => r.id === id)
  assert.ok(row, '丢弃增量不删掉已确认的那条')
  assert.deepEqual(row!.solution, ['一'])
  assert.deepEqual(row!.proposal, [])
})

test('re-importing the same seed pack inserts nothing', () => {
  const db = fresh()
  const again = loadSeed(db, seed)
  assert.deepEqual(again, { inserted: 0, skipped: seed.entries.length })
  // The table holds every pack, not just the one re-imported here.
  assert.equal(
    listAttributions(db, 1).length,
    packs.reduce((n, p) => n + p.entries.length, 0),
  )
  // Nothing was inserted, so the index was not rebuilt -- it still has to answer from the rows already there.
  assert.equal(queryAttribution(db, { text: '报错' }).hit, true)
})

test('editing a row keeps the index in step with it', () => {
  const db = fresh()
  assert.equal(queryAttribution(db, { text: 'esbuild' }).hit, true)
  db.prepare("UPDATE faults SET cause = '打包配置漏了压缩映射' WHERE error = 'esbuild 产物搜不到中文'").run()
  assert.equal(queryAttribution(db, { text: '压缩映射' }).hit, true)
  assert.equal(queryAttribution(db, { text: '未绑定词XYZ' }).hit, false)
})

test('a saved row reaches the full-text index as soon as it exists', () => {
  // A query for it can be answered from the exact-error pass, so this asks the index itself:
  // without the insert error the row would be in the table and missing from the index.
  const db = fresh()
  const { id } = saveAttribution(db, {
    error: 'PKG-7777',
    cause: '依赖缓存损坏',
    solution: ['删掉 node_modules 重装'],
    tags: 'app',
  })
  const inIndex = db.prepare('SELECT rowid FROM faults_fts WHERE faults_fts MATCH ?').all(ftsPhrase('依赖缓存损坏'))
  assert.equal(inIndex.length, 1)
  confirmAttribution(db, id)
  assert.equal(queryAttribution(db, { text: '缓存损坏' }).hit, true)
})

test('a match says how it was reached, so a guess is never relayed as a fact', () => {
  const db = fresh()
  // A bare device number with no official table on file is matched by its own error, so the exact pass
  // answers; importing the table is what would make it a code match.
  assert.equal(queryAttribution(db, { error: 'esbuild 产物搜不到中文' }).match, 'exact')
  assert.equal(queryAttribution(db, { error: '重建 lib/client.js 后宿主仍服务旧 bundle' }).match, 'exact')
  // A loosely reworded query reaches the row through fuzzy rather than exact.
  const reworded = queryAttribution(db, { error: '重新构建之后客户端脚本还是旧的缓存内容' })
  assert.equal(reworded.hit, true)
  assert.equal(reworded.match, 'fuzzy')
  assert.equal(reworded.entries[0].error, '重建 lib/client.js 后宿主仍服务旧 bundle')
  // Nothing on record stays nothing: no window may manufacture a hit out of an unrelated sentence.
  assert.equal(queryAttribution(db, { error: '今天天气不错适合出去走走看看风景' }).match, 'none')
  assert.equal(queryAttribution(db, { error: '今天天气不错' }).match, 'none')
})

test('a fuzzy hit is labelled in what the tool hands back', () => {
  const db = fresh()
  const stored = db
    .prepare("SELECT error FROM faults WHERE error = '重建 lib/client.js 后宿主仍服务旧 bundle'")
    .get() as {
    error: string
  }
  assert.ok(stored, 'the seed carries the rephrasing example')
  const found = queryAttribution(db, { error: '重新构建之后客户端脚本还是旧的缓存内容' })
  assert.equal(found.match, 'fuzzy')
})

test('a pasted log line gets a miss rather than a guess', () => {
  const db = fresh()
  // A whole line off a device: dozens of four-character windows, most of them words half the table holds
  // ("erro", "t: "), so the window pass would answer with three unrelated rows.
  const log = 'WARN: request took 1200ms while the cache was rebuilt, retrying with the same payload at 13:40:12'
  const r = queryAttribution(db, { error: log })
  assert.notEqual(r.match, 'fuzzy', '日志整行不该靠四字窗口给出答案')
  assert.equal(r.hit, false)
})

test('a saved row is found by its wording', () => {
  const db = fresh()
  const wording = "Cannot read properties of undefined (reading 'type')"
  saveAttribution(db, {
    error: wording,
    cause: '断言越界',
    solution: ['按实际结构改断言'],
    tags: '通用',
    state: 1,
  })
  assert.equal(queryAttribution(db, { error: wording }).hit, true)
  const symptom = saveAttribution(db, {
    error: '嵌套对象属性改了界面不刷新',
    cause: '根因',
    solution: ['步骤'],
    tags: '通用',
    state: 0,
  })
  const again = saveAttribution(db, {
    error: '嵌套对象属性改了界面不刷新',
    cause: '根因',
    solution: ['步骤'],
    tags: '通用',
    state: 0,
  })
  assert.equal(again.id, symptom.id, '同样的措辞仍落到同一行')
})

test('reloading a pack rewrites its rows, keeps their history and adds the ones it gained', () => {
  const db = fresh()
  const target = 'esbuild 产物搜不到中文'
  const before = listAttributions(db, 1).find((r) => r.error === target)
  assert.ok(before, 'the seed carries the row this test rewrites')
  // A person corrected the row by hand, and the model has used it twice.
  db.prepare("UPDATE faults SET cause = '手改过的根因', hit_count = 9 WHERE id = ?").run(before.id)

  const rewritten: SeedPack = {
    domain: seed.domain,
    entries: [
      {
        error: before.error,
        cause: '种子里的新根因',
        solution: ['新步骤一', '新步骤二'],
      },
      // A row this build gained: reloading has to insert it, or a pack could only ever change wording.
      { error: 'RELOAD-NEW-1', cause: '新增的根因', solution: ['新增的步骤'] },
    ],
  }
  assert.deepEqual(reloadSeed(db, rewritten), { updated: 1, inserted: 1 })

  const after = listAttributions(db, 1).find((r) => r.error === target)
  assert.equal(after?.cause, '种子里的新根因', 'the pack rewrites the wording')
  assert.deepEqual(after?.solution, ['新步骤一', '新步骤二'])
  assert.equal(after?.hit_count, 9, 'usage history survives a reload')
  assert.ok(
    listAttributions(db, 1).some((r) => r.error === 'RELOAD-NEW-1'),
    'the row the pack gained is inserted',
  )

  // Rewriting moved the row through its own index, so a lookup still finds the new wording.
  const found = queryAttribution(db, { error: '种子里的新根因' })
  assert.equal(found.hit, true)
  assert.equal(found.entries[0].error, target)
})

test('a pack may import rows as unconfirmed, so a batch of new findings waits for a human', () => {
  const db = fresh()
  const before = listAttributions(db, 0).length
  const batch: SeedPack = {
    domain: 'app',
    entries: [{ error: 'BATCH-1', cause: '待核实的根因', solution: ['待核实的步骤'], verified: false }],
  }
  assert.deepEqual(loadSeed(db, batch), { inserted: 1, skipped: 0 })
  assert.equal(listAttributions(db, 0).length, before + 1, '未确认的包条目必须进待确认列表')
  assert.equal(queryAttribution(db, { error: 'BATCH-1' }).hit, false, '未确认的行不能被查询当成结论返回')
  // 确认之后就变成正常条目 ✓ 同一包再导一次不会重复插
  confirmAttribution(db, listAttributions(db, 0)[0].id)
  assert.equal(queryAttribution(db, { error: 'BATCH-1' }).hit, true)
  assert.deepEqual(loadSeed(db, batch), { inserted: 0, skipped: 1 })
})

test('splitting a domain across packs relabels instead of answering a error twice', () => {
  const db = openDatabase(':memory:')
  // 老库：单一域 app 下已经入库的那条
  const before: SeedPack = {
    domain: 'app',
    entries: [{ error: 'SPLIT-1', cause: '根因', solution: ['步骤'] }],
  }
  loadSeed(db, before)
  assert.equal(listAttributions(db, 1).length, 1)
  // 拆包之后：同一个条目改归 build，并声明它从 app 迁来
  const after: SeedPack = {
    domain: 'build',
    fromDomain: 'app',
    entries: [{ error: 'SPLIT-1', cause: '根因', solution: ['步骤'] }],
  }
  assert.deepEqual(loadSeed(db, after), { inserted: 1, skipped: 0 })
  const rows = listAttributions(db, 1)
  assert.equal(rows.length, 1, '迁域不是新增：表里必须仍只有这一条')
  assert.equal(String(rows[0].tags).split('\n')[0], 'build', '标签要跟到新包')
  assert.equal(rows[0].cause, '根因', '迁域不该动内容')
  // 幂等：再装一次什么都不做
  assert.deepEqual(loadSeed(db, after), { inserted: 0, skipped: 1 })
  assert.equal(listAttributions(db, 1).length, 1)
  // 反向：没有 fromDomain 的包不许乱改别人的域
  const other: SeedPack = {
    domain: 'ci',
    entries: [{ error: 'SPLIT-1', cause: '根因', solution: ['步骤'] }],
  }
  loadSeed(db, other)
  assert.equal(
    listAttributions(db, 1).filter((r) => r.error === 'SPLIT-1').length,
    1,
    '措辞是唯一标识：没有声明迁域的包不能给同一条另开一行',
  )
})

test('a normalised error renames the stored row instead of leaving two spellings of one fault', () => {
  const db = openDatabase(':memory:')
  const oldPack: SeedPack = {
    domain: 'app',
    entries: [{ error: 'error: no signature file.', cause: 'd', solution: [] }],
  }
  loadSeed(db, oldPack)
  assert.equal(listAttributions(db, 1).length, 1)
  const newPack: SeedPack = {
    domain: 'app',
    entries: [
      {
        error: 'error: no signature file',
        cause: 'd',
        solution: [],
        was: 'error: no signature file.',
      },
    ],
  }
  // 改名之后 exists 查得到新写法，所以这一条按「跳过」计数——重点是表里仍然只有一行。
  assert.deepEqual(loadSeed(db, newPack), { inserted: 0, skipped: 1 })
  const rows = listAttributions(db, 1)
  assert.equal(rows.length, 1, '同一故障不许留下两种写法')
  assert.equal(rows[0].error, 'error: no signature file')
  // 索引跟着改名走：按新写法查得到
  assert.equal(queryAttribution(db, { error: 'error: no signature file' }).hit, true)
  // 幂等：再装一次什么都不做
  assert.deepEqual(loadSeed(db, newPack), { inserted: 0, skipped: 1 })
  assert.equal(listAttributions(db, 1).length, 1)
})

test('a batch of waiting rows confirms in one call', () => {
  const db = fresh()
  const ids: number[] = []
  for (let i = 0; i < 3; i += 1)
    ids.push(
      saveAttribution(db, {
        error: `BATCH-C-${i}`,
        cause: '等确认',
        solution: ['一步'],
        tags: 'app',
        state: 0,
      }).id,
    )
  for (const id of ids) confirmAttribution(db, id)
  assert.equal(listAttributions(db, 0).filter((r) => ids.includes(r.id)).length, 0)
})

test('a fault described in other words is still found, and labelled as a guess', () => {
  const db = fresh()
  const saved = saveAttribution(db, {
    error: '键盘弹出来把输入框挡住了',
    cause: '软键盘弹出时没有调整页面，输入框被盖住',
    solution: ['把输入框放进 scroll 容器'],
    tags: 'app',
    state: 1,
  })
  const usage = () => db.prepare('SELECT hit_count FROM faults WHERE id = ?').get(saved.id)
  const before = usage()
  const found = queryAttribution(db, { text: '键盘遮挡' })
  assert.equal(found.hit, true, '同义说法能找到那一条')
  assert.equal(found.match, 'fuzzy', '它是推测,不是原文命中')
  assert.equal(found.entries[0].id, saved.id)
  // A candidate is not a use: the row was offered, not acted on, so its count stays.
  assert.deepEqual(usage(), before, '猜出来的候选不加命中数')
})

const legacyDir = mkdtempSync(join(tmpdir(), 'faultbook-migrate-'))
after(() => {
  try {
    rmSync(legacyDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    /* windows may hold it */
  }
})

test('a file from before the current revision is refused instead of being migrated', () => {
  const file = join(legacyDir, 'post-v38.db')
  const first = openDatabase(file)
  first.exec("INSERT INTO faults (error, cause, solution, tags, state) VALUES ('V39-1', 'd', '[]', 'app', 1)")
  first.exec('PRAGMA user_version = 38')
  first.close()

  assert.throws(() => openDatabase(file), /这本故障手册是第 38 版，当前只支持第 1 版/)
  const reopened = new DatabaseSync(file, { readOnly: true })
  try {
    const row = reopened.prepare('SELECT error FROM faults').get() as { error: string }
    assert.equal(row.error, 'V39-1', '数据还在')
    assert.equal(Number((reopened.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 38)
  } finally {
    reopened.close()
  }
})

test('a solution cell that is not valid JSON reads as "no solution" instead of throwing', () => {
  const db = fresh()
  const saved = saveAttribution(db, {
    error: 'BAD-STEPS 一格坏数据不该让整页读不出来',
    cause: '原因',
    solution: ['一步'],
    state: 1,
  })
  // What a hand-edited snapshot or a broken import can leave behind: the column is text, not a validated type.
  db.prepare("UPDATE faults SET solution = 'not json' WHERE id = ?").run(saved.id)
  // The same kind of damage on the child row, which is where a waiting increment lives since v41.
  const child = saveAttribution(db, {
    error: 'BAD-STEPS-CHILD 子行坏数据',
    cause: '原因',
    solution: ['一步'],
    state: 1,
  })
  setPendingRemedy(db, Number(child.id), ['待复核一步'])
  db.prepare('UPDATE faults SET solution = \'{"half":\' WHERE parent_id = ?').run(child.id)
  assert.deepEqual(getAttribution(db, saved.id)?.solution, [], '坏 JSON 读成没有步骤')
  assert.deepEqual(getAttribution(db, child.id)?.proposal, [], '挂起的步骤同理')
  assert.doesNotThrow(() => listAttributions(db, 1), '列表读同一列，不该因为一格坏数据整页失败')
})

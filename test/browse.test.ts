import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { browseAttributions } from '../src/db/browse.ts'
import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { confirmAttribution, updateAttribution } from '../src/db/approve.ts'
import { setPendingRemedy, setPendingDelete } from '../src/db/pending-changes.ts'
import { listSummary } from '../src/db/tally.ts'
import { closeStores } from '../src/book/store.ts'

const dir = mkdtempSync(join(tmpdir(), 'faultbook-browse-'))
after(() => {
  closeStores()
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    /* windows may hold it */
  }
})

function table() {
  const db = openDatabase(join(dir, `browse-${Math.random().toString(36).slice(2)}.db`))
  for (let i = 0; i < 25; i += 1) {
    saveAttribution(db, {
      error: `TRIGGER-${String(i).padStart(2, '0')}`,
      cause: i === 7 ? '带百分号 % 的诊断' : `原因 ${i}`,
      solution: i === 7 ? ['先看签名证书'] : [`第一步 ${i}`],
      tags: i % 2 === 0 ? 'build' : 'app',
      state: 1,
    })
  }
  return db
}

test('one page comes back, and the counts describe the whole table', () => {
  const db = table()
  const first = browseAttributions(db, {
    state: 1,
    text: '',
    tags: [],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.equal(first.rows.length, 10, '只回一页')
  assert.equal(first.total, 25)
  assert.equal(first.all, 25)
  assert.equal(first.pages, 3)

  const last = browseAttributions(db, {
    state: 1,
    text: '',
    tags: [],
    scope: 'all',
    page: 2,
    pageSize: 10,
  })
  assert.equal(last.rows.length, 5)
  const beyond = browseAttributions(db, {
    state: 1,
    text: '',
    tags: [],
    scope: 'all',
    page: 99,
    pageSize: 10,
  })
  assert.equal(beyond.page, 2, '越界的页夹到最后一页')
  assert.equal(beyond.rows.length, 5)
})

test('the narrowing runs in SQL, and a literal percent is not a wildcard', () => {
  const db = table()
  const solution = browseAttributions(db, {
    state: 1,
    text: '签名证书',
    tags: [],
    scope: 'solution',
    page: 0,
    pageSize: 10,
  })
  assert.equal(solution.total, 1, '按解决方案范围能筛到')

  const percent = browseAttributions(db, {
    state: 1,
    text: '%',
    tags: [],
    scope: 'cause',
    page: 0,
    pageSize: 10,
  })
  assert.equal(percent.total, 1, '写在筛选框里的 % 是字面量,不是任意匹配')

  const pack = browseAttributions(db, {
    state: 1,
    text: '',
    tags: ['build'],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.equal(pack.total, 13)
  assert.equal(pack.all, 25, '范围总数不受分类筛选影响')
})

test('the pack and the text narrow together instead of one hiding the other', () => {
  const db = table()
  // Row 7 is the only one whose solution say 签名证书, and it sits in the app pack.
  const app = browseAttributions(db, {
    state: 1,
    text: '签名证书',
    tags: ['app'],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.equal(app.total, 1, '同一分类里再按文本收窄,文本不能被丢掉')
  const build = browseAttributions(db, {
    state: 1,
    text: '签名证书',
    tags: ['build'],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.equal(build.total, 0, '分类不匹配时,文本也不该把它救回来')
  assert.equal(build.all, 25, '范围总数不受收窄影响')
})

test('a caller narrowing by a value does not have to know the key in front of it', () => {
  const db = table()
  // The labels carry a key (`环境:Windows`) because the key is what tells one dimension from another. A caller
  // who copied only the value must still narrow to the same rows.
  saveAttribution(db, {
    error: 'TAG-KEY-1',
    cause: '环境一',
    solution: ['一步'],
    tags: 'app\n环境:Windows',
    state: 1,
  })
  saveAttribution(db, {
    error: 'TAG-KEY-2',
    cause: '环境二',
    solution: ['一步'],
    tags: 'app\n环境:Linux',
    state: 1,
  })
  const ask = (label: string) =>
    browseAttributions(db, { state: 1, text: '', tags: [label], scope: 'all', page: 0, pageSize: 10 })

  assert.equal(ask('Windows').total, 1, '只写值也能收窄')
  assert.equal(ask('环境:Windows').total, 1, '写整行仍然一样')
  assert.equal(ask('Linux').total, 1)
  assert.equal(ask('环境').total, 2, '只写键就是所有带这个键的行')
})

test('several labels narrow together, and every one of them has to be on the row', () => {
  const db = table()
  saveAttribution(db, {
    error: 'BOTH-1',
    cause: '两个维度都有',
    solution: ['一步'],
    tags: 'app\n阶段:更新\n环境:Windows',
    state: 1,
  })
  saveAttribution(db, {
    error: 'ONE-1',
    cause: '只有一个维度',
    solution: ['一步'],
    tags: 'app\n阶段:更新',
    state: 1,
  })
  const ask = (tags: string[]) =>
    browseAttributions(db, { state: 1, text: '', tags, scope: 'all', page: 0, pageSize: 10 })

  assert.equal(ask(['阶段:更新']).total, 2, '一个标签命中的是两条')
  assert.equal(ask(['阶段:更新', '环境:Windows']).total, 1, '两个标签都在同一条才算')
  assert.equal(ask(['阶段:更新', '环境:Windows']).rows[0].error, 'BOTH-1')
  assert.equal(ask(['阶段:更新', '环境:Linux']).total, 0, '其中一个书里没有就是空')
  assert.equal(ask([]).total, 27, '不给标签就不收窄')

  // One key holding two values is still "both have to be there": the pairs a row really carries
  // (`关键字:Toggle` with `关键字:onChange`) are two facts about the same fault, not a choice.
  saveAttribution(db, {
    error: 'KEY-2',
    cause: '成对的关键字',
    solution: ['一步'],
    tags: 'app\n关键字:Toggle\n关键字:onChange',
    state: 1,
  })
  assert.equal(ask(['关键字:Toggle', '关键字:onChange']).total, 1)
  assert.equal(ask(['关键字:Toggle']).total, 1)
  assert.equal(ask(['关键字:Toggle', '关键字:onChange', '关键字:fileIo']).total, 0, '多要一个不存在的就没有')
})

test('the field picker narrows to one column, and 标签 reads both label columns as one', () => {
  const db = table()
  const ask = (text: string, scope: 'all' | 'tags' | 'error' | 'cause' | 'solution') =>
    browseAttributions(db, { state: 1, text, tags: [], scope, page: 0, pageSize: 10 })

  assert.equal(ask('TRIGGER-02', 'error').total, 1, '原始错误范围找得到措辞')
  assert.equal(ask('TRIGGER-02', 'cause').total, 0, '原始措辞不在原因里')
  assert.equal(ask('原因 8', 'cause').total, 1, '原因范围找得到原因')
  assert.equal(ask('原因 8', 'error').total, 0, '原因不在原始错误里')
  // The classification and the level are one capsule row on screen, so they are one field here. 标签 reads a
  // label as a name: the whole label, or the word a colon splits off it. A half of a version number is
  // neither, so it does not narrow anything.
  assert.equal(ask('app', 'tags').total, 12, '分类属于标签')
  saveAttribution(db, {
    error: 'TAGGED-1',
    cause: '带版本的诊断',
    solution: ['一步'],
    tags: 'build\n版本:API21',
    state: 1,
  })
  // The labels are spelled the way the real book spells them, `版本:API21`. 标签 reads a label as a name: the
  // whole label, or the word the colon splits off it. A half of the version is neither.
  assert.equal(ask('版本:API21', 'tags').total, 1, '整条标签命中')
  assert.equal(ask('api21', 'tags').total, 1, '冒号后面那个词也命中，大小写不影响')
  assert.equal(ask('API21', 'tags').total, 1, '大写同样命中')
  assert.equal(ask('21', 'tags').total, 0, '只写版本号不是标签')
  assert.equal(ask('版本', 'tags').total, 1, '按冒号前的词收窄')
  assert.equal(ask('app', 'error').total, 0, '标签不在原始错误里')
  // 全部 is the loose reading: it keeps the labels in the haystack as plain text, so a piece of a longer
  // label is still found there. This is what separates it from the 标签 scope above.
  assert.ok(ask('ap', 'all').total > 0, '全部范围仍按子串找标签')
  assert.equal(ask('ap', 'tags').total, 0, '标签范围里半截名字不算标签')
})

test('the order is insertion, newest first, and an edit never moves a row', () => {
  const db = table()
  const first = browseAttributions(db, { state: 1, text: '', tags: [], scope: 'all', page: 0, pageSize: 4 })
  assert.deepEqual(
    first.rows.map((row) => row.error),
    ['TRIGGER-24', 'TRIGGER-23', 'TRIGGER-22', 'TRIGGER-21'],
    '最后录入的排在最前',
  )

  // A row a person just corrected, or one that answered five times, used to be lifted to the top of the list
  // -- which pulled it out from under the pointer that was reading the next line.
  const edited = first.rows[3]
  db.prepare('UPDATE faults SET hit_count = hit_count + 5 WHERE id = ?').run(edited.id)
  const after = browseAttributions(db, { state: 1, text: '', tags: [], scope: 'all', page: 0, pageSize: 4 })
  assert.deepEqual(
    after.rows.map((row) => row.id),
    first.rows.map((row) => row.id),
    '命中与编辑都不改变顺序',
  )

  // A page past the end is clamped, and the last page is the remainder, oldest last.
  const beyond = browseAttributions(db, { state: 1, text: '', tags: [], scope: 'all', page: 99, pageSize: 10 })
  assert.equal(beyond.page, 2)
  assert.equal(beyond.rows.length, 5)
  assert.equal(beyond.rows[4].error, 'TRIGGER-00', '最旧的一条落在最后一页末尾')
})

test('the waiting list is a page of both kinds of waiting row', () => {
  const db = table()
  const pending = saveAttribution(db, {
    error: 'PENDING-1',
    cause: '等确认',
    solution: ['一步'],
    tags: 'app',
    state: 0,
  })
  saveAttribution(db, { error: 'PENDING-2', cause: '等确认', solution: ['一步'], tags: 'app', state: 0 })
  const proposed = saveAttribution(db, {
    error: 'TRIGGER-05',
    cause: '原因 5',
    solution: ['模型加的一步'],
    tags: 'app',
  })
  assert.equal(proposed.proposed, 1)
  confirmAttribution(db, pending.id)

  const waiting = browseAttributions(db, {
    state: 0,
    text: '',
    tags: [],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  const triggers = waiting.rows.map((r) => r.error).sort()
  assert.deepEqual(triggers, ['PENDING-2', 'TRIGGER-05'], '未确认的和带增量的都在,已确认的不在')
  assert.equal(waiting.rows.find((r) => r.error === 'TRIGGER-05')!.proposal, true, '带增量的行标出来')
})

/** A book of my own rows: the shared table() has 25 triggers that would blur these counts. */
function own() {
  return openDatabase(join(dir, `words-${Math.random().toString(36).slice(2)}.db`))
}

function addRow(db: ReturnType<typeof openDatabase>, error: string, cause: string, solution: string[]) {
  return saveAttribution(db, { error, cause, solution: solution, tags: 'app', state: 1 })
}

const symptom = '底部弹出来的面板，标题和页面上的数字叠在一起了'

function askWords(
  db: ReturnType<typeof openDatabase>,
  text: string,
  scope: 'all' | 'error' | 'cause' | 'solution' | 'tags' = 'all',
  pageSize = 10,
  page = 0,
) {
  return browseAttributions(db, { state: 1, text, tags: [], scope, page, pageSize })
}

test('a whole-string hit is exact: the word fallback never runs', () => {
  const db = own()
  const target = addRow(db, '底部浮层文字与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  const found = askWords(db, '底部浮层')
  assert.equal(found.total, 1)
  assert.equal(found.rows[0].id, target.id)
  assert.equal(found.loose, undefined, '精确结果不该带近似标记')
})

test('a sentence that matches no row as one string is found by its words', () => {
  const db = own()
  const target = addRow(db, '底部浮层文字与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  const weak = addRow(db, '页面标题字号偏小', '没有按设计稿', ['改字号'])
  const unaffected = addRow(db, '连接设备超时', '设备未授权', ['重新连接'])

  const found = askWords(db, symptom)
  assert.equal(found.loose, true, '面板必须能说明这是近似结果')
  assert.ok(found.total >= 2)
  assert.equal(found.rows[0].id, target.id, '命中片段更多的行排在前面')
  assert.ok(
    found.rows.some((row) => row.id === weak.id),
    '两个片段就够',
  )
  assert.ok(!found.rows.some((row) => row.id === unaffected.id), '一个片段都不沾的不算')
  assert.equal(found.all, 3, 'all 仍是收窄前的整本')
  assert.equal(found.pages, Math.ceil(found.total / found.pageSize))
})

test('a heavy hit count does not outrank a closer wording', () => {
  const db = own()
  const target = addRow(db, '底部浮层文字与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  const heavy = addRow(db, '页面数字相叠', '一条很早的老条目', ['旧步骤'])
  // The old row was found often; the new one never was. Closeness still decides: hit count only breaks ties.
  db.prepare('UPDATE faults SET hit_count = 40 WHERE id = ?').run(heavy.id)

  const found = askWords(db, symptom)
  assert.equal(found.loose, true)
  assert.deepEqual(
    found.rows.map((row) => row.id),
    [target.id, heavy.id],
    '命中片段多的新行排在命中次数高的老行前面',
  )
})

test('one shared piece is not enough to open the word fallback', () => {
  const db = own()
  addRow(db, '底部浮层文字与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  // The whole string matches nothing; only `文字` does, and one piece is a coincidence.
  const found = askWords(db, '文字错位')
  assert.equal(found.total, 0)
  assert.equal(found.loose, undefined)
})

test('the word fallback stays inside the chosen field', () => {
  const db = own()
  const inTrigger = addRow(db, '底部浮层标题与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  const inRemedy = addRow(db, '某条无关记录', '无关原因', ['调整底部浮层与页面标题的间距'])

  const triggerOnly = askWords(db, symptom, 'error')
  assert.equal(triggerOnly.loose, true)
  assert.deepEqual(
    triggerOnly.rows.map((row) => row.id),
    [inTrigger.id],
    '只在该字段里找',
  )

  const remedyOnly = askWords(db, symptom, 'solution')
  assert.deepEqual(
    remedyOnly.rows.map((row) => row.id),
    [inRemedy.id],
    '同一句话，换一栏',
  )
})

test('the fallback pages its own rows instead of the exact total', () => {
  const db = own()
  addRow(db, '底部浮层文字与页面数字叠在一起', '浮层缺底色', ['给浮层加底'])
  addRow(db, '页面标题字号偏小', '没有按设计稿', ['改字号'])
  const first = askWords(db, symptom, 'all', 1, 0)
  assert.equal(first.loose, true)
  assert.equal(first.total, 2)
  assert.equal(first.pages, 2)
  assert.equal(first.rows.length, 1)
  const second = askWords(db, symptom, 'all', 1, 1)
  assert.equal(second.page, 1)
  assert.equal(second.rows.length, 1)
  assert.notEqual(second.rows[0].id, first.rows[0].id)
})

test('the waiting list reads only the rows that carry an answer', () => {
  const db = own()
  const proposal = saveAttribution(db, {
    error: 'WAIT-1 有答案的提案',
    cause: '原因',
    solution: ['一步'],
    tags: 'app',
    state: 0,
  })
  const draft = saveAttribution(db, {
    error: 'WAIT-2 只有问题的草稿',
    cause: '待补充：从一条未命中的问法起草',
    solution: [],
    tags: 'app',
    state: 0,
  })
  const confirmed = addRow(db, 'WAIT-3 已确认但有增量', '原因', ['一步'])
  setPendingRemedy(db, Number(confirmed.id), ['增量'])

  const confirm = browseAttributions(db, {
    state: 0,
    stage: 'confirm',
    text: '',
    tags: [],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.deepEqual(
    confirm.rows.map((row) => row.id).sort((a: number, b: number) => a - b),
    [proposal.id, confirmed.id].sort((a: number, b: number) => a - b),
  )
  assert.ok(!confirm.rows.some((row) => row.id === draft.id), '没有答案的草稿不进待确认列表')
})

test('a draft that gains an answer enters the confirm read by itself, with no state change', () => {
  const db = own()
  const draft = saveAttribution(db, {
    error: 'WAIT-4 待补后补答案',
    cause: '待补充',
    solution: [],
    tags: 'app',
    state: 0,
  })
  const read = () =>
    browseAttributions(db, {
      state: 0,
      stage: 'confirm',
      text: '',
      tags: [],
      scope: 'all',
      page: 0,
      pageSize: 10,
    })
  assert.equal(read().rows.length, 0)
  // Both the panel and `propose` fill the same column: the row satisfies the confirm filter without any
  // status being moved.
  updateAttribution(db, draft.id, { cause: '根因', solution: ['一步'] })
  assert.deepEqual(
    read().rows.map((row) => row.id),
    [draft.id],
    '补上答案后自动进待确认',
  )
})

test('a deletion waiting on a confirmed row is listed and counted as pending', () => {
  const db = own()
  const row = addRow(db, 'DELETE-WAIT 原文一行', '原因', ['一步', '二步'])
  setPendingDelete(db, Number(row.id), 'solution', ['二步'])
  const read = browseAttributions(db, {
    state: 0,
    stage: 'confirm',
    text: '',
    tags: [],
    scope: 'all',
    page: 0,
    pageSize: 10,
  })
  assert.deepEqual(
    read.rows.map((entry) => entry.id),
    [row.id],
    '只有待确认删除、没有待确认新增的行也要出现在待确认列表',
  )
  assert.equal(read.rows[0].proposal, false, '它带的不是新增方案')
  assert.equal(listSummary(db).pending, 1, '待确认数量把待删除也算上')
})

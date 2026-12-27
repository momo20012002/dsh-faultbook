/**
 * Direct tests for queryContained: the pass that answers a pasted log with a stored wording inside it.
 *
 * The contract this layer implements:
 *   - both sides are read line by line, and event wrappers (error:/failed:/报错：/安装失败：) are stripped from
 *     each line; brackets are kept, so [Empty] is still [Empty];
 *   - a stored line must be at least 8 characters, unless it is a status marker ([Empty], <None>, No devices);
 *   - a marker or a single generic word also needs a content token shared with the row's cause, so a
 *     question that merely quotes Unauthorized does not answer;
 *   - a question about a wording is not a report of it: the contained pass stays out of questions;
 *   - ranking uses the length of the matched line, not the whole error, so a long unauthorized line wins
 *     over a 12-character generic word;
 *   - a contained match is not a use: it never increments hit_count.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { setWarmupMinEntries } from '../src/book/store.ts'
import { openDatabase } from '../src/db/schema.ts'
import { queryAttribution } from '../src/db/query.ts'
import { queryContained } from '../src/db/contained.ts'
import { saveAttribution } from '../src/db/save.ts'
import { retireAttribution } from '../src/db/retire.ts'

// These fixtures are smaller than the cold-start threshold; test the contained contract, not warming.
setWarmupMinEntries(openDatabase(':memory:'), 0)

interface AddOptions {
  readonly tags?: string
  readonly state?: number
  readonly cause?: string
}

function add(db: ReturnType<typeof openDatabase>, error: string, options: AddOptions = {}) {
  return saveAttribution(db, {
    error,
    cause: options.cause ?? '原因',
    solution: ['一步'],
    tags: options.tags ?? 'app',
    state: options.state ?? 1,
  })
}

function hitCount(db: ReturnType<typeof openDatabase>, id: number): number {
  return Number((db.prepare('SELECT hit_count FROM faults WHERE id = ?').get(id) as { hit_count: number }).hit_count)
}

test('a stored wording inside a pasted log is a contained hit, and does not count as a use', () => {
  const db = openDatabase(':memory:')
  const saved = add(db, 'error: no signature file for the bundle')
  const before = hitCount(db, saved.id)

  const found = queryContained(db, 'Failure while installing: error: no signature file for the bundle, see log')

  assert.equal(found.hit, true)
  assert.equal(found.match, 'phrase', 'a contained match reports itself as a phrase match')
  assert.equal(found.entries.length, 1)
  assert.equal(found.entries[0].error, 'error: no signature file for the bundle')
  assert.equal(hitCount(db, saved.id), before, 'a contained match never bumps hit_count')
})

test('the eight-character floor applies to the query and to the stored wording', () => {
  const db = openDatabase(':memory:')
  add(db, 'ABCD EFGH')
  add(db, 'SEVEN77')

  // Nine characters over two words is enough.
  assert.equal(queryContained(db, 'ABCD EFGH').hit, true)
  // A query that does not contain the wording is not a match.
  assert.equal(queryContained(db, 'XABCDEFG').hit, false)
  // A seven-character query is below the query floor.
  assert.equal(queryContained(db, 'abcdefg').hit, false)
  // A seven-character stored wording is skipped even when the query is long enough.
  assert.equal(queryContained(db, 'aa SEVEN77 bb').hit, false)
})

test('both sides are read line by line', () => {
  const db = openDatabase(':memory:')
  add(db, 'ONE 签名失败\nTWO 安装被拒')

  assert.equal(queryContained(db, 'logs: ONE 签名失败').hit, true, 'one stored line is enough')
  assert.equal(queryContained(db, 'TWO 安装被拒 happened first').hit, true, 'any stored line may answer')

  const whole = queryContained(db, 'logs:\nONE 签名失败\nTWO 安装被拒\nend')
  assert.equal(whole.hit, true)
  assert.equal(whole.entries[0].error, 'ONE 签名失败\nTWO 安装被拒')
})

test('normality applies to long lines too', () => {
  const db = openDatabase(':memory:')
  add(db, 'error: no signature file for the bundle', { cause: '没有签名块' })
  add(db, '进程启动失败，没有日志', { cause: '启动阶段直接退出' })

  assert.equal(queryContained(db, 'error: no signature file for the bundle').hit, true)
  for (const asked of [
    'error: no signature file for the bundle 是正常的',
    'error: no signature file for the bundle 不是故障',
  ]) {
    assert.equal(queryContained(db, asked).hit, false, asked + ' calls the fault expected')
  }
  // A normal-mode context is not a claim that the fault is expected.
  assert.equal(queryContained(db, '日志: 正常模式下进程启动失败，没有日志').hit, true)
  assert.equal(queryContained(db, '正常流程下进程启动失败，没有日志').hit, true)
  db.close()
})

test('a question about a wording is not a report of it', () => {
  const db = openDatabase(':memory:')
  add(db, 'error: no signature file')
  add(db, 'Connect server failed')
  add(db, '设备怎么都连不上')
  add(db, '怎么也不刷新界面')
  add(db, '怎样都连不上设备')

  // Terminal question forms and sentence-initial interrogatives stay out of contained.
  assert.equal(queryContained(db, 'error: no signature file 这个提示在别的工具里也会出现吗').hit, false)
  assert.equal(queryContained(db, 'Unauthorized 和 Connect server failed 是两个不同的问题吗').hit, false)
  assert.equal(queryContained(db, 'Connect server failed 该怎么办？').hit, false)
  assert.equal(queryContained(db, '如何修复 Connect server failed').hit, false)
  assert.equal(queryContained(db, '为什么设备连不上').hit, false)
  assert.equal(queryContained(db, '怎么办，怎么都连不上设备').hit, false)
  assert.equal(queryContained(db, '怎么修复 error: no signature file').hit, false)
  assert.equal(queryContained(db, '怎样修复 error: no signature file').hit, false)
  assert.equal(queryContained(db, '怎么回事，Connect server failed').hit, false)
  assert.equal(queryContained(db, '怎么处理 Connect server failed').hit, false)
  assert.equal(queryContained(db, '咋解决 Connect server failed').hit, false)

  // An interrogative in the middle of a log line is the symptom, not a question about the table.
  assert.equal(queryContained(db, '日志: 设备怎么都连不上').hit, true)
  assert.equal(queryContained(db, '设备怎么都连不上').hit, true)
  // Bare 怎么/怎样 no longer mark a question; these are statements.
  assert.equal(queryContained(db, '怎么也不刷新界面').hit, true)
  assert.equal(queryContained(db, '怎样都连不上设备').hit, true)

  // The guard is contained-only: the raw passes still answer a wording they match.
  assert.equal(queryAttribution(db, { error: 'Connect server failed' }).match, 'exact')
})

test('怎么都/怎么老是/怎么总是/怎么一直 open a statement, not a question', () => {
  const db = openDatabase(':memory:')
  for (const line of ['怎么都连不上设备', '怎么老是连不上设备', '怎么总是连不上设备', '怎么一直连不上设备']) {
    add(db, line)
    assert.equal(queryContained(db, line).hit, true, line + ' is a statement about the symptom')
  }
  db.close()
})

test('domain narrows the contained pass', () => {
  const db = openDatabase(':memory:')
  // Deliberately different faults: saveAttribution merges two wordings of the same fault into one row.
  add(db, 'APP-DOMAIN 签名文件缺失', { tags: 'app' })
  add(db, 'BUILD-DOMAIN 证书链过期，重新打包', { tags: 'build' })

  const input = '日志: APP-DOMAIN 签名文件缺失 / BUILD-DOMAIN 证书链过期，重新打包 结束'
  assert.equal(queryContained(db, input).entries.length, 2)

  const build = queryContained(db, input, ['build'])
  assert.equal(build.entries.length, 1)
  assert.equal(build.entries[0].error, 'BUILD-DOMAIN 证书链过期，重新打包')
})

test('retired and unconfirmed rows never answer a contained query', () => {
  const db = openDatabase(':memory:')
  const retired = add(db, 'RETIRED-ROW 签名缺失')
  retireAttribution(db, retired.id)
  add(db, 'PENDING-ROW 签名缺失', { state: 0 })
  add(db, 'CONFIRMED-ROW 签名缺失')

  assert.equal(queryContained(db, '日志 RETIRED-ROW 签名缺失 结束').hit, false, 'retiring sets state=0')
  assert.equal(queryContained(db, '日志 PENDING-ROW 签名缺失 结束').hit, false)
  assert.equal(
    queryContained(db, '日志 CONFIRMED-ROW 签名缺失 结束').hit,
    true,
    'the control row proves the input would hit',
  )
})

test('an empty or too-short query is a miss', () => {
  const db = openDatabase(':memory:')
  add(db, 'LONG-ENOUGH 签名失败')

  for (const asked of ['', '短', '1234567']) {
    const found = queryContained(db, asked)
    assert.equal(found.hit, false, JSON.stringify(asked) + ' should be below the floor')
    assert.deepEqual(found.entries, [])
  }
})

test('ASCII case does not matter', () => {
  const db = openDatabase(':memory:')
  add(db, 'UNAUTHORIZED SIGNAL')
  assert.equal(queryContained(db, 'x unauthorized signal y').hit, true)
})

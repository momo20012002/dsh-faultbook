import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'

/**
 * The same fault in more words joins its row instead of opening a twin.
 *
 * The model writes a sentence; the row may hold the short phrase the reader typed first. Containment of the
 * shorter wording in the longer one is what tells them apart from a genuinely different fault that merely
 * shares a word.
 */
test('a longer wording of a stored fault joins it, a different fault does not', () => {
  const db = openDatabase(':memory:')
  const saved = saveAttribution(db, {
    error: '依赖版本冲突',
    cause: '锁文件与 registry 不一致',
    solution: ['清锁'],
    state: 1,
  })
  const same = saveAttribution(db, {
    error: '依赖版本冲突导致安装失败',
    cause: '锁文件与 registry 不一致',
    solution: ['清锁'],
    state: 0,
  })
  assert.equal(same.id, saved.id, '同一故障的长句落回原行')
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n), 1)

  const other = saveAttribution(db, { error: '签名不一致', cause: '证书不对', solution: ['重签'], state: 0 })
  assert.notEqual(other.id, saved.id, '另一个故障仍开自己的行')
  assert.equal(Number((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n), 2)
})

/**
 * A number is not an identity, whatever it looks like.
 *
 * There used to be a layer that inherited a row through a device number in the error text -- narrowed to the
 * 8/9-prefixed range and to a number exactly one row carried. It was removed: the digits a fault mentions are
 * usually a path, a port, a request id or a build number, and the range was one platform's convention. Two
 * wordings that share a number are now simply two wordings, and a repeat is caught by the wording itself.
 */
test('a shared number does not merge two rows by itself', () => {
  const db = openDatabase(':memory:')
  saveAttribution(db, { error: 'error 123456 while parsing profile', cause: 'A', solution: ['a'], state: 1 })
  saveAttribution(db, { error: 'upload failed with 123456 at step 2', cause: 'B', solution: ['b'], state: 1 })
  assert.equal(
    Number((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n),
    2,
    '两条互不相干的行都在',
  )

  // The same device-range number in two sentences: still two rows, because the sentences differ.
  saveAttribution(db, { error: 'install refused, code 9568421', cause: 'C', solution: ['c'], state: 1 })
  saveAttribution(db, { error: 'install failed at device, code 9568421', cause: 'C', solution: ['c'], state: 1 })
  assert.equal(
    Number((db.prepare("SELECT count(*) AS n FROM faults WHERE error LIKE '%9568421%'").get() as { n: number }).n),
    2,
    '同一个编号不再把两句话并成一行',
  )

  // It also never picks one of several rows already carrying the number: the new wording opens its own row.
  db.prepare(
    "INSERT INTO faults (error, cause, solution, tags, state) VALUES ('alpha 8567777 failed', 'E', '[\"e\"]', '通用', 1)",
  ).run()
  db.prepare(
    "INSERT INTO faults (error, cause, solution, tags, state) VALUES ('beta 8567777 failed', 'F', '[\"f\"]', '通用', 1)",
  ).run()
  saveAttribution(db, { error: 'gamma 8567777 failed', cause: 'G', solution: ['g'], state: 1 })
  const gamma = db.prepare("SELECT id FROM faults WHERE error = 'gamma 8567777 failed'").get() as
    { id: number } | undefined
  assert.ok(gamma, '没有随便挑一条并进去')
  assert.equal(
    Number((db.prepare("SELECT count(*) AS n FROM faults WHERE error LIKE '%8567777%'").get() as { n: number }).n),
    3,
  )
})

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { queryAttribution } from '../src/db/query.ts'
import { maskedText } from '../src/domain/text.ts'

/**
 * A query that arrives the way a terminal prints it still reaches the row that names the fault.
 *
 * This is the retrieval half of the identity work: the row is stored under one code, but a caller pastes a
 * line with a UDID, a path or a wrapper word around it. The masked retry in `answerLookup` is exercised
 * here through the query it runs.
 */
test('a query with run-specific parts still reaches the bare wording', () => {
  const db = openDatabase(':memory:')
  const row = saveAttribution(db, {
    error: '依赖版本冲突',
    cause: '锁文件与 registry 不一致',
    solution: ['删 oh-package-lock.json'],
    state: 1,
  })
  const keyboard = saveAttribution(db, {
    error: '键盘遮挡输入框',
    cause: '输入框没有设置避让',
    solution: ['用 scroll'],
    state: 1,
  })

  for (const asked of ['依赖版本冲突，UDID 3f2b9c7e1a', '依赖版本冲突 (D:/work/proj/build)', '报错：依赖版本冲突。']) {
    const hits = queryAttribution(db, { error: maskedText(asked) })
    assert.equal(hits.hit, true, asked)
    assert.equal(hits.entries[0].id, row.id, asked)
  }
  // The same treatment for a Chinese symptom, and for the id label itself.
  const pasted = queryAttribution(db, { error: maskedText('键盘遮挡输入框 UDID 9f8e7d6c5b') })
  assert.equal(pasted.hit, true)
  assert.equal(pasted.entries[0].id, keyboard.id)
})

/** A question about something else is not answered by the nearest row. */
test('an unrelated question stays a miss', () => {
  const db = openDatabase(':memory:')
  saveAttribution(db, { error: '依赖版本冲突', cause: '锁文件不一致', solution: ['清锁'], state: 1 })
  saveAttribution(db, { error: '键盘遮挡输入框', cause: '没有避让', solution: ['用 scroll'], state: 1 })

  for (const asked of ['网络请求超时', '权限被拒绝', '编译产物签名失败']) {
    assert.equal(queryAttribution(db, { error: asked }).hit, false, asked)
  }
})

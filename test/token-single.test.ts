/**
 * The one-word token pass: a long Chinese description with a year tacked on.
 *
 * `questionTerms` cuts on whitespace and punctuation, so a sentence written without either is one word. The
 * floor above the token pass already lets a single long Chinese sentence through; these tests pin that the
 * second floor agrees with it, and that the exception stays narrow — a row sharing one or two character pairs
 * with an unrelated sentence must not be answered.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { queryAttribution } from '../src/db/query.ts'
import { answerLookup } from '../src/app/lookup.ts'
import { setWarmupMinEntries } from '../src/book/store.ts'

setWarmupMinEntries(openDatabase(':memory:'), 0)

// These fixtures are smaller than the cold-start threshold; test the token contract, not warming.

const RETIRED = '面板里撤回时间显示成 1970-01-22 02:10'

function dbWith(rows: string[]): ReturnType<typeof openDatabase> {
  const db = openDatabase(':memory:')
  for (const error of rows) {
    saveAttribution(db, {
      error,
      cause: '库里 `retired_at` 是秒级时间戳，直接传给按毫秒解释的 `new Date(x)`',
      solution: ['乘以 1000 后再格式化'],
      tags: 'app',
      state: 1,
    })
  }
  return db
}

test('a long sentence with a bare number and 年 still reaches its row, through the token pass', () => {
  const db = dbWith([RETIRED])
  // `1970` is a bare number and `年` is one character, so both are dropped; what is left is one 10-character
  // Chinese block, which is exactly the case the floor above allows.
  const found = queryAttribution(db, { error: '面板里撤回时间显示成 1970 年', countHits: false })
  assert.equal(found.hit, true)
  assert.equal(found.match, 'token')
  assert.equal(found.entries[0].error, RETIRED)
  db.close()
})

test('the same description with nothing on file is not answered', () => {
  const db = dbWith(['键盘弹出来把输入框挡住了'])
  const found = queryAttribution(db, { error: '面板里撤回时间显示成 1970 年', countHits: false })
  assert.equal(found.hit, false)
  db.close()
})

test('one shared character pair is not agreement about the fault', () => {
  const db = dbWith(['撤回操作之后列表没有刷新'])
  const found = queryAttribution(db, { error: '面板里撤回时间显示成 1970 年', countHits: false })
  // A guess may still be offered as a pointer; it must never answer.
  assert.notEqual(found.match, 'token')
  const tool = answerLookup(db, '面板里撤回时间显示成 1970 年', { record: false, count: false }) as {
    hit: boolean
  }
  assert.equal(tool.hit, false)
  db.close()
})

test('half a sentence of a different fault is still not an answer', () => {
  const db = dbWith(['时间显示成乱码之后无法提交'])
  const found = queryAttribution(db, { error: '面板里撤回时间显示成 1970 年', countHits: false })
  assert.notEqual(found.match, 'token')
  const tool = answerLookup(db, '面板里撤回时间显示成 1970 年', { record: false, count: false }) as {
    hit: boolean
  }
  assert.equal(tool.hit, false, 'a row carrying only part of the sentence is a guess at most')
  db.close()
})

test('the two shorter forms keep the channels they had', () => {
  const db = dbWith([RETIRED])
  const phrase = queryAttribution(db, { error: '撤回时间显示成 1970', countHits: false })
  assert.equal(phrase.hit, true)
  assert.equal(phrase.match, 'phrase')
  const exact = queryAttribution(db, { error: RETIRED, countHits: false })
  assert.equal(exact.hit, true)
  assert.equal(exact.match, 'exact')
  db.close()
})

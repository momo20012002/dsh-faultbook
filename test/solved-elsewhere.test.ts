/**
 * A hit carries one rule about what to do when it does not solve the problem.
 *
 * The rule is a note on the answer, not a tool description: a description is paid on every turn, while a note is
 * paid only on a hit -- and this rule only matters to a caller that has just read an answer.
 *
 * What it has to say, both halves in the same sentence:
 *   - the caller solved it itself, so the fix exists and belongs in the book;
 *   - it goes in as a new row, never as `{id,error}` on this one, because that call only adds a wording and the
 *     new cause and solution would be lost -- and the wrong answer would then be easier to hit.
 *
 * And "solved" is three checkable things, not a feeling: the solution were run, the original error is gone, and it
 * was seen in this session. A caller that guessed "this looks right" once attached a sentence to a row that
 * never worked, which is what the three clauses are meant to stop.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setWarmupMinEntries } from '../src/book/store.ts'
import { openDatabase } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'

import { answerLookup } from '../src/app/lookup.ts'
import { SOLVED_ELSEWHERE_NOTE } from '../src/app/answers.ts'

setWarmupMinEntries(openDatabase(':memory:'), 0)

const WORDING = 'error: INSTALL_PARSE_FAILED_USESDK_ERROR the module uses a newer SDK'

test('a hit tells the caller to add a new row, never to attach the wording to this one', () => {
  // Both halves matter: without "add a row" the caller has nowhere to put the fix it found, and without
  // "never {id,error}" it uses the one call that would lose it.
  assert.match(SOLVED_ELSEWHERE_NOTE, /add a row/, '说清解法要新建一条')
  assert.match(SOLVED_ELSEWHERE_NOTE, /\{id,error\}/, '点名不许用的那个调用')
  assert.match(SOLVED_ELSEWHERE_NOTE, /loses solution/, '说清为什么：追加存不下原因与步骤')
  // Three clauses, each answerable from what happened: ran it, the error is gone, it was seen here.
  assert.match(SOLVED_ELSEWHERE_NOTE, /solution run/, '第一条：按步骤做了')
  assert.match(SOLVED_ELSEWHERE_NOTE, /error gone/, '第二条：原报错消失')
  assert.match(SOLVED_ELSEWHERE_NOTE, /seen$/, '第三条：是实际看见的，不是推断')
})

test('the rule rides on every hit, and on nothing that is not a hit', () => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'faultbook-solved-')), 'faultbook.db'))
  saveAttribution(db, {
    error: WORDING,
    cause: 'app.json5 的 compatibleSdkVersion 高于设备 API 版本，安装时被拒绝。',
    solution: ['打开 AppScope/app.json5', '把 compatibleSdkVersion 降到设备 API 以下', '重新打包安装'],
    tags: 'app\nAPI 20',
    state: 1,
  })

  const hit = answerLookup(db, WORDING, { record: false, count: false }) as Record<string, unknown>
  assert.equal(hit.hit, true)
  // The note sits on the answer body, beside the fix: a caller reads it after the answer, not before.
  assert.equal(hit.solvedElsewhere, SOLVED_ELSEWHERE_NOTE, '命中时带上这条规则')

  const miss = answerLookup(db, 'error: something nobody has written down yet at all', {
    record: false,
    count: false,
  }) as Record<string, unknown>
  assert.equal(miss.hit, false)
  assert.equal('solvedElsewhere' in miss, false, '没命中就没有答案可谈，不带这条')
  db.close()
})

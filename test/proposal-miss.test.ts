/**
 * A proposal answers its question, so the question leaves the miss list.
 *
 * The miss list is "questions the book cannot answer". A row with solution is found by `lookup`'s `proposed` branch,
 * which returns before the miss is ever noted again -- so a miss left behind would be invisible to the caller and
 * impossible to clear: dead data that also showed the same fault in both lists.
 *
 * A row with no solution is a draft, and a draft is still "nothing on record": deleting its question would hide the
 * fault from the miss list and from the confirmed list at once, so that one keeps its question.
 *
 * These run the real propose -> save chain, not a stubbed one: the bug lived in which branch of the write path
 * ran, and a string assertion over source would have passed on the broken code too.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { closeStores, setMissLogEnabled, setWarmupMinEntries, storeFor } from '../src/book/store.ts'
import { listMisses } from '../src/db/miss.ts'
import { runProposal } from '../src/app/propose.ts'
import { answerLookup } from '../src/app/lookup.ts'

const QUESTION = 'error: PROPOSAL-MISS-1 the toolchain refused this build with no reason given'

function workspace(): { dir: string; exec: unknown } {
  const dir = mkdtempSync(join(tmpdir(), 'faultbook-proposal-miss-'))
  const exec = { agent: { session: { header: { cwd: dir } } } }
  // These fixtures are smaller than the cold-start threshold; test the miss bookkeeping, not warming.
  setWarmupMinEntries(storeFor(exec), 0)
  setMissLogEnabled(storeFor(exec), true)
  return { dir, exec }
}

function missesFor(exec: unknown): string[] {
  return listMisses(storeFor(exec), 200).map((row) => String(row.asked))
}

/**
 * The question gets into the list the way a real one does -- by a lookup that found nothing -- not by
 * `recordMiss` by hand. The list's key is the masked wording while its sample is the wording as asked, so a hand-made
 * row would carry the wrong key and quietly never match the cleanup.
 */
function askAndMiss(exec: unknown): void {
  const answer = answerLookup(storeFor(exec), QUESTION, { count: false }) as { hit: boolean }
  assert.equal(answer.hit, false, '前提：这条问法确实查不到')
}

test('a proposal with solution takes its question off the miss list', async () => {
  const { exec } = workspace()
  askAndMiss(exec)

  assert.ok(missesFor(exec).includes(QUESTION), '前提：这条问法先在未命中列表里')

  const result = (await runProposal(
    {
      entries: [
        {
          error: QUESTION,
          cause: '构建脚本把失败原因吞进了子进程的输出缓冲，父进程只看到退出码。',
          solution: ['在 build 脚本里把子进程的 stderr 直接接到父进程', '重跑一次，确认失败原因重新出现在日志里'],
        },
      ],
    },
    exec,
  )) as { ok: boolean; entries?: { state?: string }[] }

  assert.equal(result.ok, true)
  assert.equal(result.entries?.[0]?.state, 'new', '提案是一条新的待确认行')
  assert.equal(missesFor(exec).includes(QUESTION), false, '有步骤的提案已经能回答这条问法，未命中里不该再留着它')
  closeStores()
})

test('a draft cannot come through propose at all, so that path needs no guard here', async () => {
  // Recorded rather than assumed: `propose` refuses a row with no solution (`solution 至少一步`), so every row this
  // tool creates is a proposal -- which is why the cleanup above may key on "has solution" without a hole. A draft
  // without solution exists only as a panel row, and a person's save already clears the question.
  const { exec } = workspace()
  askAndMiss(exec)

  const result = (await runProposal(
    {
      entries: [
        {
          error: QUESTION,
          cause: '构建脚本把失败原因吞进了子进程的输出缓冲，父进程只看到退出码。',
        },
      ],
    },
    exec,
  )) as { ok: boolean; rejected?: { error?: string }[] }

  assert.equal(result.ok, false)
  assert.match(String(result.rejected?.[0]?.error ?? ''), /solution/, '没有步骤的提案被拒收')
  assert.equal(missesFor(exec).includes(QUESTION), true, '被拒的提案什么也没写，问法留在原处')
  closeStores()
})

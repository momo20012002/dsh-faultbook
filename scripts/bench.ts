/**
 * Large-book baseline: bulk insert, lookup and the first list page.
 *
 * Run with `npm run bench`. It builds a throwaway book under the system temp directory, writes 10k rows
 * with realistic cause/solution lengths, then times the paths a large book actually takes. Numbers are
 * printed as p50/p95 over repeated samples; nothing here is a benchmark suite dependency.
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { queryAttribution } from '../src/db/query.ts'
import { closeStores, createBook, storeFor } from '../src/book/store.ts'

const ROWS = 10_000
const BATCH = 1_000
const SAMPLES = 100

const workspace = mkdtempSync(join(tmpdir(), 'faultbook-bench-'))
const file = join(workspace, '.dsh-faultbook', 'faultbook.db')

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]
}

function report(name: string, values: number[], unit = 'ms'): void {
  console.log(
    `${name.padEnd(28)} p50 ${percentile(values, 0.5).toFixed(1).padStart(8)} ${unit}` +
      `  p95 ${percentile(values, 0.95).toFixed(1).padStart(8)} ${unit}` +
      `  n=${values.length}`,
  )
}

function timed<T>(fn: () => T): [T, number] {
  const start = performance.now()
  const value = fn()
  return [value, performance.now() - start]
}

try {
  createBook(workspace)
  const db = storeFor(workspace)
  // Each row is about 1KB of text: 10k rows put the book in the "10MB class" without inventing a second
  // generator just for import. The wording is unique so every insert is a real insert, not a merge.
  const cause = '设备在安装阶段拒绝了当前包，签名信息与设备状态不一致。'.repeat(12)
  const solution = ['核对签名配置', '确认设备已授权', '清理旧包后重装', '重新生成 Profile', '再试一次安装']
  // Raw inserts: `saveAttribution` deliberately merges rows that are 85% similar, and a benchmark needs
  // 10k distinct rows to measure the table rather than the merge heuristic.
  const insert = db.prepare(
    `INSERT INTO faults (error, cause, solution, tags, state, hit_count)
     VALUES (?, ?, ?, ?, 1, 1)`,
  )
  const batches: number[] = []
  const totalStart = performance.now()
  for (let start = 0; start < ROWS; start += BATCH) {
    const [, took] = timed(() => {
      db.exec('BEGIN')
      try {
        for (let i = start; i < start + BATCH; i++) {
          insert.run(
            `BENCH_FAULT_${i} error: synthetic failure ${i}`,
            cause,
            JSON.stringify(solution),
            ['dsh', 'build', '通用'][i % 3],
          )
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return null
    })
    batches.push(took)
  }
  const importTotal = performance.now() - totalStart
  // WAL holds the pages until a checkpoint: measuring only the main file would call a 5 MB book 0.0 MB.
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const rows = Number((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n)
  const size = statSync(file).size
  console.log(
    `rows ${ROWS} → ${rows} stored · file ${(size / 1024 / 1024).toFixed(1)} MB · import ${importTotal.toFixed(0)} ms`,
  )
  report('insert batch of 1000', batches)

  // A lookup against the full table, including a miss and the fuzzy path.
  const lookups: number[] = []
  let answered = 0
  for (let i = 0; i < SAMPLES; i++) {
    const q = i % 4 === 0 ? `BENCH_FAULT_${i} error: synthetic failure ${i}` : `synthetic failure ${i}`
    const [found, took] = timed(() => queryAttribution(db, { error: q, countHits: false }))
    lookups.push(took)
    if (found.hit) answered += 1
  }
  report('query (10k rows)', lookups)
  console.log(`query answered ${answered}/${SAMPLES}`)

  const list: number[] = []
  for (let i = 0; i < 20; i++) {
    const [, took] = timed(() => db.prepare('SELECT * FROM faults ORDER BY hit_count DESC LIMIT 50').all())
    list.push(took)
  }
  report('first list page', list)
} finally {
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
}

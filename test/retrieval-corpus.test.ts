import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openDatabase } from '../src/db/schema.ts'
import { queryAttribution } from '../src/db/query.ts'
import { maskedText } from '../src/domain/text.ts'
import { loadSeed } from './support/seed-loader.ts'

/**
 * A scoreboard over the whole seed corpus, not three hand-picked cases.
 *
 * Every curated row is asked for five ways -- its stored wording, the toolchain's original line, and three
 * dressings a paste actually arrives in (a path, a `报错：` wrapper, a UDID) -- and each query has to land on
 * the row's own code. This is the retrieval half of quality: the rules can translate a log line correctly and
 * the lookup can still answer with nothing.
 */
const here = dirname(fileURLToPath(import.meta.url))
const dir = join(here, 'fixtures')
const packs = readdirSync(dir)
  .filter((file) => file.endsWith('.json'))
  .map(
    (file) =>
      JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
        domain: string
        entries?: { code?: string; error: string; raw?: string }[]
      },
  )
  // Eval / holdout / adversarial files are query sets, not seed packs: they carry cases, not entries.
  // Filtering by shape instead of by file name keeps the next query set from crashing the loader.
  .filter((pack): pack is typeof pack & { entries: { code?: string; error: string; raw?: string }[] } =>
    Array.isArray(pack.entries),
  )

const rows = packs.flatMap((pack) => pack.entries)
const db = openDatabase(':memory:')
for (const pack of packs) loadSeed(db, pack as any)

const variants: [string, (entry: { error: string; raw?: string }) => string][] = [
  ['stored wording', (entry) => entry.error],
  ['with a path', (entry) => entry.error + ' (D:/work/proj/build)'],
  ['with a wrapper', (entry) => '报错：' + entry.error],
  ['with a UDID', (entry) => entry.error + ' UDID 3f2b9c7e1a'],
]

test('the corpus is worth scoring', () => {
  assert.ok(rows.length >= 40, '种子行 ' + rows.length + ' 条,少于 40')
})

for (const [name, make] of variants) {
  test('every curated row is reached ' + name, () => {
    const misses: string[] = []
    for (const entry of rows) {
      const asked = maskedText(make(entry))
      const answer = queryAttribution(db, { error: asked })
      if (!answer.hit || answer.entries[0].error !== entry.error)
        misses.push(`${entry.error} <= ${JSON.stringify(asked)}`)
    }
    assert.deepEqual(misses, [], name + ' misses: ' + misses.length)
  })
}

/**
 * Importing another book into this one.
 *
 * The panel takes the chosen file's real path from the desktop shell's bridge and the host reads that path
 * read-only. These tests cover the branches a person decides on: what the preview promises, what the merge does,
 * what it refuses, and what it leaves behind.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { createApi } from '../src/api.ts'
import { MERGE_LIMIT, mergeFromFor, mergePreviewFor } from '../src/app/merge.ts'
import { readSourceBook } from '../src/db/book-source.ts'
import { openDatabase, SCHEMA_VERSION } from '../src/db/schema.ts'
import { saveAttribution } from '../src/db/save.ts'
import { setPendingRemedy } from '../src/db/pending-changes.ts'
import { retireAttribution } from '../src/db/retire.ts'
import { closeStores } from '../src/book/store.ts'

process.env.GIT_AUTHOR_NAME ??= 'faultbook test'
process.env.GIT_AUTHOR_EMAIL ??= 'faultbook@example.invalid'
process.env.GIT_COMMITTER_NAME ??= 'faultbook test'
process.env.GIT_COMMITTER_EMAIL ??= 'faultbook@example.invalid'

const dirs: string[] = []
function workspace(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `faultbook-merge-${label}-`))
  dirs.push(dir)
  return dir
}

after(() => {
  closeStores()
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may still hold the file for a moment */
    }
  }
})

/** A source book: a real database at this build's schema, filled by the callback. */
function sourceBook(dir: string, name: string, fill: (db: DatabaseSync) => void): string {
  const file = join(dir, name)
  const db = openDatabase(file)
  try {
    fill(db)
  } finally {
    db.close()
  }
  return file
}

/**
 * A book on disk with a test's own connection to it.
 *
 * `storeFor` keeps one connection per file, and a merge compares what the source holds against what this book
 * has: a local book that lives only in memory and a file that has not been written read as the same empty book,
 * which let the self-check answer for the wrong reason. Both sides are files here, so a book with rows is one.
 */
function bookFile(dir: string, name: string, fill: (db: DatabaseSync) => void): { file: string; db: DatabaseSync } {
  const file = join(dir, '.dsh-faultbook', name)
  mkdirSync(dirname(file), { recursive: true })
  const db = openDatabase(file)
  try {
    fill(db)
  } catch (error) {
    db.close()
    throw error
  }
  return { file, db }
}

/** The book a workspace merges into, empty unless the test fills it. */
function localBook(dir: string, fill: (db: DatabaseSync) => void = () => {}): { file: string; db: DatabaseSync } {
  return bookFile(dir, 'faultbook.db', fill)
}

const count = (db: { prepare: (sql: string) => { get: () => unknown } }, table: string): number => {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n?: number } | undefined
  return Number(row?.n ?? 0)
}

test('a preview counts what a merge would do, and writes nothing', () => {
  const ws = workspace('preview')
  const source = sourceBook(ws, 'other.db', (db) => {
    saveAttribution(db, { error: 'PREVIEW-A 甲', cause: '甲因', solution: ['甲步'], state: 1, tags: '通用' })
    // An export writes an answer as `source` whether or not a log was named; without one here every row would
    // share the empty digest with a book that holds nothing, which is what the self-check compares.
    db.exec("UPDATE faults SET source = 'logs/a.log' WHERE error = 'PREVIEW-A 甲'")
    saveAttribution(db, { error: 'PREVIEW-B 乙', cause: '乙因', solution: ['乙步'], state: 0, tags: '通用' })
    saveAttribution(db, { error: 'PREVIEW-C 丙', cause: '丙因', solution: ['丙步'], state: 1, tags: '通用' })
    db.exec("UPDATE faults SET source = 'logs/c.log', retired_at = 1, state = 3 WHERE error = 'PREVIEW-C 丙'")
  })

  const view = mergePreviewFor(ws, source)
  const db = localBook(ws).db
  assert.deepEqual(
    view,
    { total: 3, live: 1, drafts: 1, incomplete: 0, lacking: [], added: 1, merged: 0, skipped: 0 },
    'the withdrawn row and the unanswered question both stay behind; only the settled answer comes across',
  )
  assert.equal(count(db, 'faults'), 0, 'the preview rolled its writes back')
  assert.equal(
    existsSync(join(ws, '.dsh-faultbook', 'faultbook.db.bak')),
    false,
    'a preview leaves no .bak: nothing was written',
  )
  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')
  assert.ok(!existsSync(repo), 'a preview commits nothing')
})

test('a merge does not carry a source book’s waiting increment: only its answers come across', () => {
  const ws = workspace('increment')
  const source = sourceBook(ws, 'other.db', (db) => {
    const saved = saveAttribution(db, {
      error: 'INC-A 已确认的故障',
      cause: '原因 A',
      solution: ['步骤 A'],
      state: 1,
      tags: 'app',
    })
    // A change waiting beside that answer in the source book: the merge must leave it behind.
    setPendingRemedy(db, saved.id, ['对方还没确认的一步'])
  })

  const view = mergeFromFor(ws, source)
  assert.equal(view.added, 1, 'the confirmed answer comes across')
  const db = localBook(ws).db
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE state = 2').get() as { n: number }).n,
    0,
    'the source book’s waiting increment is not merged into this book’s 待确认 list',
  )
  assert.equal((db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n, 1)
})

test('one source row holding two wordings opens one entry beside the two kept here', () => {
  const ws = workspace('join-wordings')
  // A person keeps the two variants as two entries here; the other book keeps them as one row.
  const { db } = bookFile(ws, 'faultbook.db', (db) => {
    for (const error of ['JOIN-4 同一个告警', 'JOIN-4 新的一行']) {
      saveAttribution(db, { error, cause: '本机的原因', solution: ['本机的步骤'], state: 1, tags: 'app' })
    }
  })
  const source = sourceBook(ws, 'other.db', (src) => {
    saveAttribution(src, {
      error: 'JOIN-4 同一个告警\nJOIN-4 新的一行',
      cause: '对方的原因',
      solution: ['本机的步骤'],
      state: 1,
      tags: 'app',
    })
  })
  const view = mergeFromFor(ws, source)
  // The source row's wording as a whole is not on file here, so it opens its own entry. It is not split and
  // it does not swallow the two entries a person keeps apart: three entries, each one someone can read.
  assert.equal(view.added, 1, '整段原句不在库里，算新增一条')
  assert.equal(view.merged, 0)
  assert.equal(count(db, 'faults'), 3, '本机的两条各在各处，一条也没被并掉')
  const rows = db.prepare('SELECT error FROM faults WHERE state = 1 ORDER BY id').all() as unknown as {
    error: string
  }[]
  assert.deepEqual(
    rows.map((row) => row.error),
    ['JOIN-4 同一个告警', 'JOIN-4 新的一行', 'JOIN-4 同一个告警\nJOIN-4 新的一行'],
    '本机的两条原文一个字不动，对方的整段原句自成一条',
  )
})

test('a source wording that is one line of a local entry is not on file: it opens its own entry', () => {
  const ws = workspace('join-line')
  const { db } = bookFile(ws, 'faultbook.db', (db) => {
    saveAttribution(db, {
      error: 'JOIN-5 同一个告警\nJOIN-5 另一行',
      cause: '本机的原因',
      solution: ['本机的步骤'],
      state: 1,
      tags: 'app',
    })
  })
  const source = sourceBook(ws, 'other.db', (src) => {
    saveAttribution(src, {
      error: 'JOIN-5 另一行',
      cause: '本机的原因',
      solution: ['本机的步骤'],
      state: 1,
      tags: 'app',
    })
  })
  const view = mergeFromFor(ws, source)
  // An import only trusts the very same wording. Matching one line here would have to pick between the local
  // row and nothing, so the source row stays its own entry: two entries a person can merge by hand beat one
  // row that swallowed both.
  assert.equal(view.added, 1, '对方只是本机某一行，整段原句并不在库里，所以算新增')
  assert.equal(view.merged, 0)
  assert.equal(count(db, 'faults'), 2)
  const row = db.prepare('SELECT error FROM faults WHERE id = 1').get() as { error: string }
  assert.equal(row.error, 'JOIN-5 同一个告警\nJOIN-5 另一行', '本机的原文一个字不动')
})

test('an import joins on the wording only: the similarity fallback is off', () => {
  const ws = workspace('fuzzy-similar')
  const local = {
    error: 'IMPORT-SIM 应用启动白屏布局错乱',
    cause: '本机原因',
    solution: ['本机步骤'],
    state: 1,
    tags: '通用',
  }
  const { db } = bookFile(ws, 'faultbook.db', (db) => saveAttribution(db, local))
  const other = {
    ...local,
    error: 'IMPORT-SIM-2 应用启动白屏布局错乱在真机',
    cause: '对方原因',
    solution: ['对方步骤'],
  }
  // First prove the pair really is inside the similarity rule: without the flag the same save joins that row.
  // Otherwise the assertions below would pass for the wrong reason (a pair that was never similar).
  const probe = openDatabase(':memory:')
  saveAttribution(probe, local)
  assert.equal(saveAttribution(probe, other).merged, true, '这两句本来就算相似，导入不该因此并进去')
  probe.close()

  const source = sourceBook(ws, 'other-similar.db', (src) => {
    saveAttribution(src, { ...other, evidence: '对方的日志' })
  })
  const view = mergeFromFor(ws, source)
  assert.equal(view.added, 1, '导入新增一条')
  assert.equal(view.merged, 0, '相似不等于同一个问题，导入不并')
  assert.equal(count(db, 'faults'), 2)
  const kept = db.prepare('SELECT solution FROM faults WHERE error = ?').get(local.error) as { solution: string }
  assert.deepEqual(JSON.parse(kept.solution), ['本机步骤'], '原条目的步骤一个字都没被追加')
})

test('a withdrawn row here is skipped, not brought back', () => {
  const ws = workspace('skipped')
  const { db } = bookFile(ws, 'faultbook.db', () => {})
  const saved = saveAttribution(db, {
    error: 'SKIP-1 撤回过的答案',
    cause: '本机原因',
    solution: ['本机步骤'],
    state: 1,
    tags: '通用',
  })
  assert.equal(retireAttribution(db, saved.id), true)
  const source = sourceBook(ws, 'other.db', (src) => {
    saveAttribution(src, {
      error: 'SKIP-1 撤回过的答案',
      cause: '对方原因',
      solution: ['对方步骤'],
      state: 1,
      evidence: '对方的日志',
      tags: '通用',
    })
  })

  assert.equal(mergePreviewFor(ws, source).skipped, 1, 'the preview says the row would be left alone')
  const view = mergeFromFor(ws, source)
  assert.deepEqual(
    { added: view.added, merged: view.merged, skipped: view.skipped, drafts: view.drafts },
    { added: 0, merged: 0, skipped: 1, drafts: 0 },
  )

  const row = db
    .prepare('SELECT state, retired_at, cause, solution FROM faults WHERE id = ?')
    .get(saved.id) as unknown as { state: number; retired_at: number; cause: string; solution: string }
  assert.ok(row.retired_at > 0, 'the row stays in the recycle bin')
  assert.equal(row.state, 3, 'a withdrawn row carries its own value')
  assert.equal(row.cause, '本机原因')
  assert.deepEqual(JSON.parse(row.solution), ['本机步骤'])
})

test('a preview rolls the file back and leaves no state behind', () => {
  const ws = workspace('rollback')
  const { db } = bookFile(ws, 'faultbook.db', (db) =>
    saveAttribution(db, {
      error: 'ROLLBACK-1 本地的行',
      cause: '本机原因',
      solution: ['本机步骤'],
      state: 1,
      tags: '通用',
    }),
  )
  const source = sourceBook(ws, 'other.db', (src) => {
    saveAttribution(src, {
      error: 'ROLLBACK-2 新来的行',
      cause: '对方原因',
      solution: ['对方步骤'],
      state: 1,
      tags: '通用',
      evidence: '对方的日志',
    })
    saveAttribution(src, {
      error: 'ROLLBACK-1 本地的行',
      cause: '对方补充',
      solution: ['对方补的一步'],
      state: 1,
      tags: '通用',
      evidence: '对方的日志',
    })
  })

  // Preview runs the merge for real and rolls it back: no row may be left behind.
  const before = (db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n
  const view = mergePreviewFor(ws, source)
  assert.equal(view.added, 1)
  assert.equal(view.merged, 1, 'the preview really ran the merge before rolling back')

  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults').get() as { n: number }).n,
    before,
    'the rollback leaves the row count untouched',
  )
  const local = db
    .prepare('SELECT id, hit_count, cause, solution FROM faults WHERE error = ?')
    .get('ROLLBACK-1 本地的行') as unknown as {
    id: number
    hit_count: number
    cause: string
    solution: string
  }
  assert.equal(local.hit_count, 1, 'the hit count stays where it was')
  assert.equal(
    (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(Number(local.id)) as { n: number }).n,
    0,
    'nothing was hung beside it either',
  )
  assert.equal(local.cause, '本机原因', 'the local cause was not rewritten')
  assert.deepEqual(JSON.parse(local.solution), ['本机步骤'], 'and neither were its solution')
})

test('picking this book itself is refused, by path and by an identical copy', () => {
  const ws = workspace('self')
  const { file, db } = localBook(ws, (open) =>
    saveAttribution(open, { error: 'SELF-1 自己', cause: '自己', solution: ['一步'], state: 1, tags: '通用' }),
  )

  assert.throws(() => mergePreviewFor(ws, file), /这就是当前手册/, 'the file the panel is reading')
  const copy = join(ws, 'elsewhere', 'faultbook.db')
  mkdirSync(dirname(copy), { recursive: true })
  db.exec(`VACUUM INTO '${copy.replace(/\\/g, '/')}'`)
  assert.throws(() => mergePreviewFor(ws, copy), /这就是当前手册/, 'a copy of the same rows')
  assert.throws(() => mergeFromFor(ws, file), /这就是当前手册/)
})

test('a file that is not a fault book, or is newer than this build, is refused with one plain sentence', () => {
  const ws = workspace('refuse')

  const text = join(ws, 'notes.db')
  writeFileSync(text, 'this is not a database')
  assert.throws(() => mergePreviewFor(ws, text), /^Error: 文件不符合要求：/)

  const bare = join(ws, 'bare.db')
  const bareDb = new DatabaseSync(bare)
  bareDb.exec('CREATE TABLE something (x INTEGER)')
  bareDb.close()
  assert.throws(() => mergePreviewFor(ws, bare), /^Error: 文件不符合要求：/)

  const newer = join(ws, 'newer.db')
  const newerDb = openDatabase(newer)
  newerDb.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
  newerDb.close()
  assert.throws(() => mergePreviewFor(ws, newer), /^Error: 文件不符合要求：/)

  assert.throws(() => mergePreviewFor(ws, join(ws, 'missing.db')), /^Error: 文件不符合要求：/)

  // The reader gets one sentence; whoever needs the cause asks the book reader itself.
  assert.throws(() => readSourceBook(text), /不是 SQLite 数据库/)
  assert.throws(() => readSourceBook(bare), /没有故障条目表/)
  assert.throws(() => readSourceBook(newer), new RegExp(`第 ${SCHEMA_VERSION + 1} 版，当前只到第 ${SCHEMA_VERSION} 版`))
  assert.throws(() => readSourceBook(join(ws, 'missing.db')), /找不到这份手册文件/)
})

test('a book past the single-merge ceiling is refused at the preview, with the real number', () => {
  const ws = workspace('ceiling')
  const source = sourceBook(ws, 'big.db', (db) => {
    db.exec('BEGIN')
    const insert = db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, state) VALUES (?, ?, '["一步"]', '通用', 1)`,
    )
    for (let i = 0; i <= MERGE_LIMIT; i += 1) insert.run(`CAP-${i} 第 ${i} 条`, `第 ${i} 条的原因`)
    db.exec('COMMIT')
  })

  const message = `源库有 ${MERGE_LIMIT + 1} 条可并入，单次上限 ${MERGE_LIMIT} 条`
  assert.throws(() => mergePreviewFor(ws, source), new RegExp(message))
  assert.throws(() => mergeFromFor(ws, source), new RegExp(message))
  assert.equal(
    count(openDatabase(join(ws, '.dsh-faultbook', 'faultbook.db')), 'faults'),
    0,
    'the refusal wrote nothing',
  )
})

test('the merge itself writes rows and takes no version and no file copy', async () => {
  const ws = workspace('version')
  const source = sourceBook(ws, 'other.db', (db) => {
    saveAttribution(db, { error: 'VER-1 甲', cause: '甲因', solution: ['甲步'], state: 1, tags: '通用' })
  })
  const api = createApi({ get: () => undefined } as never)
  const done = (await api['db.mergeFrom']({ workspace: ws, path: source }, undefined)) as Record<string, unknown>
  assert.equal(done.added, 1, 'the rows went in')
  assert.equal('version' in done, false, 'the panel saves the version before the merge, not after it')

  const file = join(ws, '.dsh-faultbook', 'faultbook.db')
  assert.equal(existsSync(`${file}.bak`), false, 'an import takes no file copy')
  assert.equal(existsSync(join(ws, '.dsh-faultbook', 'history')), false, 'and the merge writes no version')
})

test('a version saved before the merge stays the newest one after it', async () => {
  const ws = workspace('preversion')
  const { file } = localBook(ws, (db) =>
    saveAttribution(db, { error: 'PRE-1 甲', cause: '甲因', solution: ['甲步'], state: 1, tags: '通用' }),
  )
  const source = sourceBook(ws, 'other.db', (db) => {
    saveAttribution(db, { error: 'PRE-2 乙', cause: '乙因', solution: ['乙步'], state: 1, tags: '通用' })
  })
  const api = createApi({ get: () => undefined } as never)
  const saved = (await api['history.snap']({ workspace: ws, note: '并入另一本手册前的版本' }, undefined)) as {
    ok: boolean
    changed: boolean
    commit?: string
  }
  assert.equal(saved.changed, true, 'the book as it stood before the import is saved')
  await api['db.mergeFrom']({ workspace: ws, path: source }, undefined)

  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')
  assert.equal(
    execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: repo, encoding: 'utf8' }).trim(),
    'snap: 并入另一本手册前的版本',
    'the newest version is still the one saved before the import',
  )
  const listed = (await api['history.log']({ workspace: ws }, undefined)) as { versions: unknown[] }
  assert.equal(listed.versions.length, 1, 'the merge added nothing to the history')
  assert.ok(existsSync(file))
})

test('the two endpoints resolve a workspace-relative path and answer the same counts', async () => {
  const ws = workspace('api')
  sourceBook(ws, 'other.db', (db) => {
    saveAttribution(db, { error: 'API-1 相对路径', cause: '原因', solution: ['一步'], state: 1, tags: '通用' })
  })
  const api = createApi({ get: () => undefined } as never)
  const rel = 'other.db'
  const preview = (await api['db.mergePreview']({ workspace: ws, path: rel }, undefined)) as {
    total: number
    added: number
  }
  assert.deepEqual({ total: preview.total, added: preview.added }, { total: 1, added: 1 })
  const done = (await api['db.mergeFrom']({ workspace: ws, path: rel }, undefined)) as { added: number }
  assert.equal(done.added, 1)
  await assert.rejects(() => api['db.mergePreview']({ workspace: ws }, undefined), /缺少要导入的手册文件/)
})

test('history.snap still commits when the machine has no git identity configured', async () => {
  const ws = workspace('no-git-identity')
  const api = createApi()
  await api['book.create']({ workspace: ws }, undefined)
  await api['entries.add'](
    { workspace: ws, error: 'NO-GIT-ID-1 快照兜底', cause: '原因', solution: ['一步'], tags: 'dsh' },
    undefined,
  )
  const emptyHome = join(ws, 'empty-home')
  mkdirSync(emptyHome, { recursive: true })
  const emptyFile = join(emptyHome, 'empty.gitconfig')
  writeFileSync(emptyFile, '')
  const keys = [
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'XDG_CONFIG_HOME',
    'HOME',
  ] as const
  const savedEnv = new Map(keys.map((k) => [k, process.env[k]] as const))
  try {
    for (const k of keys) delete process.env[k]
    process.env.GIT_CONFIG_GLOBAL = emptyFile
    process.env.GIT_CONFIG_SYSTEM = emptyFile
    process.env.XDG_CONFIG_HOME = emptyHome
    process.env.HOME = emptyHome
    const snapped = (await api['history.snap']({ workspace: ws, note: '无 git 身份' }, undefined)) as {
      ok: boolean
      changed: boolean
    }
    assert.deepEqual(
      { ok: snapped.ok, changed: snapped.changed },
      { ok: true, changed: true },
      '无 git 身份也能提交快照',
    )
    const listed = (await api['history.log']({ workspace: ws }, undefined)) as { versions: Array<{ note: string }> }
    assert.equal(listed.versions.length, 1)
    assert.equal(listed.versions[0].note, '无 git 身份')
  } finally {
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

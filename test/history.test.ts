/**
 * The panel's version block: save one version, list them, and put one back.
 *
 * Every test goes through the API surface, so the whole chain is covered — the endpoint, the script path inside
 * the package, the spawn, the reading of the script's report, and what the still-open connection then sees.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createApi } from '../src/api.ts'
import { saveAttribution } from '../src/db/save.ts'
import { countMisses, listMisses, recordMiss } from '../src/db/miss.ts'
import { closeStores, databaseFile, setDatabasePath, storeFor } from '../src/book/store.ts'

// The setting file lives in the machine's `~/.dsh`, so a test that switches books must not read or write the
// reader's own: this process gets a home of its own, made once and removed with the workspaces below.
const home = mkdtempSync(join(tmpdir(), 'faultbook-history-home-'))
process.env.DSH_HOME = home

const dirs: string[] = []
function workspace(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `faultbook-history-${label}-`))
  dirs.push(dir)
  return dir
}

const script = fileURLToPath(new URL('../scripts/history.ts', import.meta.url))

// A commit needs an identity. The test must pass on a machine that never configured git, so it supplies one;
// an existing identity always wins.
process.env.GIT_AUTHOR_NAME ??= 'faultbook test'
process.env.GIT_AUTHOR_EMAIL ??= 'faultbook@example.invalid'
process.env.GIT_COMMITTER_NAME ??= 'faultbook test'
process.env.GIT_COMMITTER_EMAIL ??= 'faultbook@example.invalid'

after(() => {
  closeStores()
  for (const dir of [home, ...dirs]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may hold a git handle for a moment */
    }
  }
})

interface SnapAnswer {
  ok: boolean
  changed: boolean
  commit?: string
}

function execOf(ws: string) {
  return { agent: { session: { header: { cwd: ws } } } }
}

/** Make a book at one exact file path, the way 新建 does for the workspace's own default. */
function touchBook(file: string) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
  new DatabaseSync(file).close()
}

test('one save writes a version, a second save writes none, and the log names both', async () => {
  const ws = workspace('snap')
  const exec = execOf(ws)
  saveAttribution(storeFor(exec), {
    error: 'HISTORY-1 签名文件不存在',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  const api = createApi()

  const first = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(first.ok, true)
  assert.equal(first.changed, true)
  assert.match(String(first.commit), /^[0-9a-f]{7}$/, 'the toast names a short hash')

  // The history sits beside the database, one repo per book, and holds the exported table rather than the file.
  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')
  assert.ok(existsSync(join(repo, '.git')), 'the version lives in its own git repo')
  assert.match(readFileSync(join(repo, 'faults.jsonl'), 'utf8'), /HISTORY-1/)

  const again = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(again.ok, true)
  assert.equal(again.changed, false, 'nothing changed, so no commit is made')
  assert.equal(again.commit, undefined)

  // A note can also be written from the command line, which is how a script or a person names a version
  // outside the panel; the panel's own note path has its own test.
  saveAttribution(storeFor(exec), {
    error: 'HISTORY-2 后加的一条',
    cause: '后加的',
    solution: ['一步'],
    state: 1,
  })
  execFileSync(process.execPath, [script, 'snap', '加了第二条', '--db', databaseFile(exec)], { encoding: 'utf8' })

  const log = (await api['history.log']({ workspace: ws }, undefined)) as {
    versions: { rev: string; at: number; note: string }[]
  }
  assert.equal(log.versions.length, 2)
  assert.equal(log.versions[0].note, '加了第二条', 'the note travels with the version')
  assert.ok(log.versions[0].at > 0, 'a row reads a real commit time')
  assert.match(log.versions[0].rev, /^[0-9a-f]{7}$/)
  assert.equal(log.versions[1].note, '', 'a save without a note shows none')
})

test('a note typed in the panel rides the commit, and a blank one leaves none', async () => {
  const ws = workspace('snap-note')
  const exec = execOf(ws)
  saveAttribution(storeFor(exec), {
    error: 'NOTE-1 签名文件不存在',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  const api = createApi()
  const first = (await api['history.snap']({ workspace: ws, note: '  合并后整理  ' }, undefined)) as SnapAnswer
  assert.equal(first.changed, true, 'a note does not stop the version from being written')

  const read = async () =>
    (await api['history.log']({ workspace: ws }, undefined)) as { versions: { rev: string; note: string }[] }
  let log = await read()
  assert.equal(log.versions[0].note, '合并后整理', 'the note is trimmed and stored, and the list reads it back')

  // A version with nothing typed is still a version: whitespace is not a note, so the row shows none.
  saveAttribution(storeFor(exec), {
    error: 'NOTE-2 后加的一条',
    cause: '后加的',
    solution: ['一步'],
    state: 1,
  })
  const second = (await api['history.snap']({ workspace: ws, note: '   ' }, undefined)) as SnapAnswer
  assert.equal(second.changed, true)
  log = await read()
  assert.equal(log.versions.length, 2)
  assert.equal(log.versions[0].note, '', 'a blank note leaves the commit without one')
  assert.equal(log.versions[1].note, '合并后整理', 'and the earlier note is untouched')
})

test('the log names the current branch, and a detached HEAD has none to name', async () => {
  const ws = workspace('branch')
  const exec = execOf(ws)
  saveAttribution(storeFor(exec), {
    error: 'BRANCH-1 签名失败',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  const api = createApi()
  await api['history.snap']({ workspace: ws }, undefined)
  const read = async () =>
    (await api['history.log']({ workspace: ws }, undefined)) as { versions: unknown[]; branch?: string }
  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')

  // The panel reads `git branch --show-current`, so the answer must be exactly what git says.
  const head = execFileSync('git', ['branch', '--show-current'], { cwd: repo, encoding: 'utf8' }).trim()
  assert.notEqual(head, '', 'a fresh history repo is on a branch')
  assert.equal((await read()).branch, head, 'the panel is told which line it is reading')

  // A detached HEAD makes git answer with an empty name, and that must reach the panel as empty, not as missing.
  execFileSync('git', ['checkout', '--detach', 'HEAD'], { cwd: repo, encoding: 'utf8', stdio: 'ignore' })
  assert.equal((await read()).branch, '', 'empty means detached, which is a real answer')
})

test('a workspace with no history names no branch, and still lists no versions', async () => {
  const ws = workspace('branch-none')
  const api = createApi()
  const log = (await api['history.log']({ workspace: ws }, undefined)) as { versions: unknown[]; branch?: string }
  assert.deepEqual(log.versions, [])
  // Git could not answer at all here, so the field is absent — different from a detached HEAD's empty string.
  assert.equal(log.branch, undefined, 'nothing to name is not the same as a detached HEAD')
})

test('a restore puts the saved rows back, and the connection this process holds sees them', async () => {
  const ws = workspace('restore')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'RESTORE-OLD 签名失败',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  const api = createApi()
  const first = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(first.changed, true)

  // Change the book after that version: one more row.
  saveAttribution(db, {
    error: 'RESTORE-NEW 只在这版有',
    cause: '后加的',
    solution: ['一步'],
    state: 1,
  })
  const before = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as { total: number }
  assert.equal(before.total, 2)

  const restored = (await api['history.restore']({ workspace: ws, rev: first.commit }, undefined)) as {
    ok: boolean
    rev: string
    rows: number
  }
  assert.equal(restored.ok, true)
  assert.equal(restored.rev, first.commit)
  assert.equal(restored.rows, 1, 'the row count is the book’s own size')

  // The store's connection was never closed: reading now is the same connection the panel uses, so a passing
  // assertion is also the answer to whether a restore needs a restart.
  const afterRestore = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as {
    total: number
    entries: { error: string }[]
  }
  assert.equal(afterRestore.total, 1, 'the rows are back to the saved version')
  assert.ok(afterRestore.entries.every((row) => row.error !== 'RESTORE-NEW 只在这版有'))
  const trial = (await api['entries.trial']({ workspace: ws, text: 'RESTORE-OLD 签名失败' }, undefined)) as {
    result: { hit: boolean } | null
  }
  assert.equal(trial.result?.hit, true, 'the full-text index still finds the restored row')
  assert.ok(existsSync(`${databaseFile(exec)}.bak`), 'the restore left a .bak beside the book')
})

test('the miss list is not versioned, and a restore leaves it alone', async () => {
  const ws = workspace('misses')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'MISSLOG-OLD 签名失败',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  // Two unanswered questions before the first version.
  recordMiss(db, 'MISSLOG-第一次没查到')
  recordMiss(db, 'MISSLOG-第二次没查到')

  const api = createApi()
  const first = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(first.changed, true)

  // The book's own version repo holds the rows and the meta, and nothing about unanswered questions: a use
  // record is not part of what a version restores, and 200-row cap means every snapshot would replace it whole.
  const repo = join(dirname(databaseFile(exec)), 'history', basename(databaseFile(exec), '.db'))
  assert.ok(existsSync(join(repo, 'faults.jsonl')), 'the rows are versioned')
  assert.equal(existsSync(join(repo, 'misses.jsonl')), false, 'the miss list is never exported')
  const tracked = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' })
  assert.doesNotMatch(tracked, /misses\.jsonl/, 'and nothing about it is tracked either')
  // The row count lives in `faults.jsonl` alone: meta carries no duplicate `tables` count that could drift from
  // the snapshot or name a table a version does not restore.
  const savedMeta = JSON.parse(readFileSync(join(repo, 'meta.json'), 'utf8')) as Record<string, unknown>
  assert.equal('tables' in savedMeta, false, 'meta does not repeat the row counts')

  // Change both, then restore: the rows go back, the miss list does not.
  saveAttribution(db, { error: 'MISSLOG-NEW 只在这版有', cause: '后加的', solution: ['一步'], state: 1 })
  recordMiss(db, 'MISSLOG-回退之前问的')
  assert.equal(countMisses(db), 3)

  const restored = (await api['history.restore']({ workspace: ws, rev: first.commit }, undefined)) as {
    ok: boolean
    rows: number
  }
  assert.equal(restored.ok, true)
  assert.equal(restored.rows, 1, 'the rows are back to the saved version')

  // The miss list is a record of what was asked, not part of a book version: rolling the rows back must not
  // roll it back, and must not wipe it either -- that would drop real gaps nobody has written up yet.
  assert.equal(countMisses(db), 3, 'every unanswered question survives the restore')
  assert.ok(
    listMisses(db).some((row) => row.asked === 'MISSLOG-回退之前问的'),
    'including the one asked after the version was saved',
  )

  const afterRestore = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as { total: number }
  assert.equal(afterRestore.total, 1, 'and the rows really did go back')
})

test('a version holds the confirmed rows only, and a restore puts the unfinished ones back', async () => {
  const ws = workspace('confirmed-only')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'ONLY-CONFIRMED 签名失败',
    cause: '签名缺失',
    solution: ['重新签名'],
    state: 1,
  })
  // A draft: written down, nobody confirmed it yet. It is not part of the book, so it is not part of a version.
  db.prepare(
    "INSERT INTO faults (error, cause, solution, tags, state) VALUES ('ONLY-CONFIRMED 草稿', '猜的', '[]', '', 0)",
  ).run()

  const api = createApi()
  const first = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(first.changed, true)

  const repo = join(dirname(databaseFile(exec)), 'history', basename(databaseFile(exec), '.db'))
  const written = readFileSync(join(repo, 'faults.jsonl'), 'utf8')
  assert.match(written, /ONLY-CONFIRMED 签名失败/, 'the confirmed row is versioned')
  assert.doesNotMatch(written, /ONLY-CONFIRMED 草稿/, 'the draft is not: a version is the book, not the desk')
  assert.equal(written.trim().split('\n').length, 1, 'and the snapshot itself holds one row')

  // A second version, so the first one is a version to go back to.
  saveAttribution(db, { error: 'ONLY-CONFIRMED 第二版', cause: '后加的', solution: ['一步'], state: 1 })
  const second = (await api['history.snap']({ workspace: ws }, '提交第二版')) as SnapAnswer
  assert.equal(second.changed, true)

  const restored = (await api['history.restore']({ workspace: ws, rev: first.commit }, undefined)) as {
    ok: boolean
    rows: number
  }
  assert.equal(restored.ok, true, 'the row count is checked against the confirmed rows, not against everything')
  assert.equal(restored.rows, 1)

  // The draft was never in a version, so a restore has no opinion about it -- but wiping it would be a loss the
  // reader never asked for, the same reason the miss list survives a restore.
  const drafts = db.prepare('SELECT error FROM faults WHERE state = 0').all() as unknown as { error: string }[]
  assert.deepEqual(
    drafts.map((row) => row.error),
    ['ONLY-CONFIRMED 草稿'],
    'the draft nobody confirmed is still there',
  )
  assert.equal((db.prepare('SELECT count(*) AS n FROM faults WHERE state = 1').get() as { n: number }).n, 1)
})

test('a custom database path is the one exported, not the script default', async () => {
  const ws = workspace('custom')
  const exec = execOf(ws)
  // The chosen file has to be there first: 应用 gives up on a path that names no book.
  const chosen = join(ws, 'books', 'custom.db')
  // The switch refuses a path that names no book, so the book is made first -- the same file this test then
  // switches to, not whatever a folder would default to.
  mkdirSync(dirname(chosen), { recursive: true })
  touchBook(chosen)
  setDatabasePath(exec, join('books', 'custom.db'))
  saveAttribution(storeFor(exec), {
    error: 'HISTORY-3 自定义路径',
    cause: '路径不同',
    solution: ['换个库'],
    state: 1,
  })

  const api = createApi()
  const saved = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(saved.changed, true)
  // The repo follows the database the panel is reading: `history/` sits beside that file, not beside the default.
  assert.ok(existsSync(join(dirname(chosen), 'history', 'custom', '.git')), 'the version follows the chosen file')
  assert.equal(existsSync(join(ws, '.dsh-faultbook', 'history')), false, 'the default book was not exported')
})

test('a database the script cannot read fails with its own message and writes no version', async () => {
  const ws = workspace('broken')
  // Point the workspace at a file that is not there: the script refuses before it touches anything.
  const config = join(ws, '.dsh-faultbook', 'config.json')
  mkdirSync(dirname(config), { recursive: true })
  writeFileSync(config, JSON.stringify({ dbPath: 'missing/book.db' }))

  const api = createApi()
  await assert.rejects(api['history.snap']({ workspace: ws }, undefined) as Promise<unknown>, /库不存在/)
  assert.equal(existsSync(join(ws, '.dsh-faultbook', 'history')), false, 'a failed save leaves no version')
})

test('a failed restore names the .bak file the reader can fall back on', async () => {
  const ws = workspace('restore-fail')
  const exec = execOf(ws)
  storeFor(exec)
  const api = createApi()

  let message = ''
  try {
    await api['history.restore']({ workspace: ws, rev: 'deadbeef' }, undefined)
  } catch (error) {
    message = String((error as Error).message)
  }
  assert.match(message, /库文件的备份在/)
  assert.ok(message.includes(`${databaseFile(exec)}.bak`), 'the absolute path is in the sentence')
})

/**
 * Commit a snapshot repo's meta.json with a different schema number, so a restore can be aimed at a version
 * that does not match the live book's PRAGMA user_version.
 */
function commitSnapshotSchema(ws: string, schema: number) {
  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')
  const metaPath = join(repo, 'meta.json')
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
  delete meta.schema
  delete meta.user_version
  writeFileSync(metaPath, `${JSON.stringify({ ...meta, user_version: schema }, null, 2)}\n`, 'utf8')
  execFileSync('git', ['add', 'meta.json'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', `test schema ${schema}`], { cwd: repo, stdio: 'ignore' })
}

/** A snapshot written before the field was renamed has `schema` instead of `user_version`. */
test('a restore refuses an old-format snapshot without user_version before any backup or write', async () => {
  const ws = workspace('legacy-meta')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'LEGACY-META-1 快照里的行',
    cause: '原因',
    solution: ['一步'],
    state: 1,
  })
  const api = createApi()
  const saved = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(saved.changed, true)

  saveAttribution(db, {
    error: 'LEGACY-META-2 快照之后的行',
    cause: '原因',
    solution: ['两步'],
    state: 1,
  })
  const repo = join(ws, '.dsh-faultbook', 'history', 'faultbook')
  const metaPath = join(repo, 'meta.json')
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
  const { user_version, ...rest } = meta
  writeFileSync(metaPath, `${JSON.stringify({ ...rest, schema: user_version }, null, 2)}\n`, 'utf8')
  execFileSync('git', ['add', 'meta.json'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'test legacy meta'], { cwd: repo, stdio: 'ignore' })

  await assert.rejects(
    () => api['history.restore']({ workspace: ws, rev: 'HEAD' }, undefined),
    (error: Error) => error.message.includes('user_version') && error.message.includes('旧格式'),
  )
  const list = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as {
    entries: { error: string }[]
  }
  assert.equal(list.entries.length, 2, '拒绝后库里仍是回退前的两行')
  assert.equal(existsSync(`${databaseFile(exec)}.bak`), false, '拒绝时不生成 .bak')
})

/** A snapshot from an older schema must be refused before any backup or write, not filled with NULLs. */
test('a restore refuses a snapshot whose schema is older than the live book', async () => {
  const ws = workspace('schema-older')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'SCHEMA-OLD-1 快照里的行',
    cause: '旧版',
    solution: ['一步'],
    state: 1,
  })
  const api = createApi()
  const saved = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(saved.changed, true)

  // A row written after the snapshot: a refused restore must leave it untouched.
  saveAttribution(db, {
    error: 'SCHEMA-OLD-2 快照之后的行',
    cause: '新版',
    solution: ['两步'],
    state: 1,
  })
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  const older = current - 1
  commitSnapshotSchema(ws, older)

  await assert.rejects(
    () => api['history.restore']({ workspace: ws, rev: 'HEAD' }, undefined),
    (error: Error) =>
      error.message.includes(`schema 不匹配：快照是 ${older}，当前库是 ${current}`) &&
      error.message.includes('拒绝回退'),
  )
  const list = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as {
    entries: { error: string }[]
  }
  assert.equal(list.entries.length, 2, '拒绝后库里仍是回退前的两行')
  assert.ok(list.entries.some((row) => row.error === 'SCHEMA-OLD-2 快照之后的行'))
  assert.equal(existsSync(`${databaseFile(exec)}.bak`), false, '检查在备份之前，拒绝时不生成 .bak')
})

/** The other side of strict equality: a newer snapshot is refused too. */
test('a restore refuses a snapshot whose schema is newer than the live book', async () => {
  const ws = workspace('schema-newer')
  const exec = execOf(ws)
  const db = storeFor(exec)
  saveAttribution(db, {
    error: 'SCHEMA-NEW-1 快照里的行',
    cause: '旧版',
    solution: ['一步'],
    state: 1,
  })
  const api = createApi()
  const saved = (await api['history.snap']({ workspace: ws }, undefined)) as SnapAnswer
  assert.equal(saved.changed, true)

  saveAttribution(db, {
    error: 'SCHEMA-NEW-2 快照之后的行',
    cause: '新版',
    solution: ['两步'],
    state: 1,
  })
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  const newer = current + 1
  commitSnapshotSchema(ws, newer)

  await assert.rejects(
    () => api['history.restore']({ workspace: ws, rev: 'HEAD' }, undefined),
    (error: Error) =>
      error.message.includes(`schema 不匹配：快照是 ${newer}，当前库是 ${current}`) &&
      error.message.includes('拒绝回退'),
  )
  const list = (await api['entries.list']({ workspace: ws, pageSize: 100 }, undefined)) as {
    entries: { error: string }[]
  }
  assert.equal(list.entries.length, 2, '拒绝后库里仍是回退前的两行')
  assert.ok(list.entries.some((row) => row.error === 'SCHEMA-NEW-2 快照之后的行'))
  assert.equal(existsSync(`${databaseFile(exec)}.bak`), false, '拒绝时不生成 .bak')
})

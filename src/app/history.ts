/**
 * The book as versions: one commit per save, in a git repo of its own.
 *
 * The export format, the table list and the git calls all live in `scripts/history.ts`, which is verified on
 * the command line; this module does not re-implement any of it. It runs that script with the database this
 * host is actually reading and turns its report into the panel's answers — nothing more.
 */
import { execFile } from 'node:child_process'
import { databaseFile, protectivePath } from '../book/store.ts'
import { messageOf } from '../domain/error.ts'
import { historyScriptPath } from './history-script.ts'

/** A whole export plus one commit; a big book may hold several megabytes of NDJSON. */
const SNAP_TIMEOUT_MS = 120_000
const RESTORE_TIMEOUT_MS = 120_000

export interface HistorySnapAnswer {
  ok: true
  /** False when the export matched the last version, so nothing was committed. */
  changed: boolean
  /** The short hash of the version just saved, present only when `changed`. */
  commit?: string
}

/** One saved version, as the panel lists it. */
export interface HistoryVersion {
  rev: string
  /** When the commit was made, in milliseconds. */
  at: number
  /** The note written with the save; empty when none was given. */
  note: string
  /** Rows added against the previous version; absent when that version was not measured. */
  added?: number
  /** Rows whose content changed against the previous version; absent when that version was not measured. */
  changed?: number
  /** Rows removed against the previous version; absent when that version was not measured. */
  removed?: number
}

export interface HistoryLogAnswer {
  versions: HistoryVersion[]
  /**
   * The branch HEAD is on, as `git branch --show-current` reports it. Empty is a real answer (detached HEAD);
   * absent means git could not answer, and the panel then draws no branch rather than an error.
   */
  branch?: string
}

export interface HistoryRestoreAnswer {
  ok: true
  /** The version whose rows are now in the table. */
  rev: string
  /** Rows written into `faults`: the book's own size, which is what a reader counts. */
  rows: number
}

/**
 * A one-line summary of what changed since the last commit, and whether anything did.
 *
 * Both answers come from the same faults diff in the script: the panel fills the field with `note` and
 * enables 提交 only while `changed`. Two different tests here would let the screen say "nothing changed" while
 * the button still works — usage records do not count as a change, so they must not reach either answer.
 */
export interface HistorySuggestAnswer {
  /** The sentence 生成 fills in; empty when there is nothing to commit. */
  note: string
  /** Whether the book's own rows differ from HEAD, i.e. whether a commit would say anything. */
  changed: boolean
}

/** The script writes its own failures as `错误：…`; the sentence after that is what happened. */
function failureOf(error: unknown, stderr: string): string {
  const text = String(stderr ?? '')
    .trim()
    .replace(/^错误：/, '')
  if (text !== '') return text.replace(/\s+/g, ' ')
  return messageOf(error) || '提交失败'
}

/**
 * Run one history command against the database this workspace is using.
 *
 * The running host's own node is used, never a `node` found on PATH: the panel must behave the same however
 * it was started. The database path travels as an argument, not through a shell, so spaces in it are safe, and
 * it is always explicit — the script's default is relative to the script, while the panel may point elsewhere.
 */
function runHistory(exec: unknown, args: string[], timeout: number): Promise<string> {
  const db = databaseFile(exec)
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [historyScriptPath(), ...args, '--db', db],
      { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(failureOf(error, stderr)))
          return
        }
        resolve(stdout)
      },
    )
  })
}

/**
 * Export the current book and commit it as one version.
 * @param exec - the workspace whose configured database is exported.
 * @param note - the sentence the reader typed to name this version; empty leaves the commit without one.
 * @returns whether a commit was written, and its short hash.
 */
export async function snapHistoryFor(exec: unknown, note = ''): Promise<HistorySnapAnswer> {
  const message = String(note ?? '').trim()
  const stdout = await runHistory(exec, message === '' ? ['snap'] : ['snap', message], SNAP_TIMEOUT_MS)
  const commit = /已提交\s+([0-9a-f]{7,40})/i.exec(stdout)
  if (commit) return { ok: true, changed: true, commit: commit[1].slice(0, 7) }
  if (stdout.includes('无变化')) return { ok: true, changed: false }
  throw new Error(`提交没有报告结果：${stdout.trim() || '没有输出'}`)
}

/**
 * The saved versions, newest first.
 * @param exec - the workspace whose configured database is read.
 */
export async function historyLogFor(exec: unknown): Promise<HistoryLogAnswer> {
  const stdout = await runHistory(exec, ['log', '--json'], SNAP_TIMEOUT_MS)
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error(`提交历史不是预期格式：${stdout.trim().slice(0, 200)}`)
  }
  const parsedRow = (parsed ?? {}) as { versions?: unknown; branch?: unknown }
  const raw = parsedRow.versions
  if (!Array.isArray(raw)) throw new Error('提交历史不是预期格式：缺少 versions')
  const versions: HistoryVersion[] = raw.map((item: unknown) => {
    const row = (item ?? {}) as Record<string, unknown>
    const rev = String(row.rev ?? '').trim()
    if (rev === '') throw new Error('提交历史里有一行缺少提交号')
    return {
      rev,
      at: Number(row.at) || 0,
      note: String(row.note ?? ''),
      ...(typeof row.added === 'number' ? { added: row.added } : {}),
      ...(typeof row.changed === 'number' ? { changed: row.changed } : {}),
      ...(typeof row.removed === 'number' ? { removed: row.removed } : {}),
    }
  })
  // The branch is a caption over the list, never a reason to fail the read: only a string is passed on, so an
  // empty one (detached HEAD) stays distinct from a missing one (the script could not ask git).
  return typeof parsedRow.branch === 'string' ? { versions, branch: parsedRow.branch } : { versions }
}

/**
 * What the next commit would say: a measured one-line summary, and whether anything changed at all.
 * @param exec - the workspace whose configured database is compared with its last commit.
 */
export async function suggestHistoryFor(exec: unknown): Promise<HistorySuggestAnswer> {
  const stdout = await runHistory(exec, ['suggest', '--json'], SNAP_TIMEOUT_MS)
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error(`摘要不是预期格式：${stdout.trim().slice(0, 200)}`)
  }
  const row = (parsed ?? {}) as { note?: unknown; changed?: unknown }
  return { note: String(row.note ?? ''), changed: row.changed === true }
}

/**
 * Put one saved version back into the live table.
 *
 * The script writes its own `.bak` and checks that the snapshot can be written into the current schema before it
 * deletes anything; an unsupported snapshot is refused there and reaches the panel verbatim.
 * @param exec - the workspace whose configured database is rewritten.
 * @param rev - the version to restore, as a commit hash from {@link historyLogFor}.
 * @returns the version restored and how many book rows it wrote.
 */
export async function restoreHistoryFor(exec: unknown, rev: string): Promise<HistoryRestoreAnswer> {
  const version = String(rev ?? '').trim()
  if (version === '') throw new Error('缺少要回退的提交号')
  let stdout: string
  try {
    stdout = await runHistory(exec, ['restore', version], RESTORE_TIMEOUT_MS)
  } catch (error) {
    // The panel no longer offers a file-restore entry, so a failed write has one way back: the `.bak` beside the
    // book. Name it in the answer instead of leaving the reader to remember where it is.
    throw new Error(
      `${messageOf(error)}；库文件的备份在 ${protectivePath(databaseFile(exec))}，回退失败时可用它覆盖回去`,
    )
  }
  // The script writes 已回退到 <rev>（schema …） with no space before the full-width bracket, so stop there.
  const restored = /已回退到\s+([^\s（]+)/.exec(stdout)
  const rows = /^\s*faults\s+(\d+)\s*行/m.exec(stdout)
  if (!restored) throw new Error(`回退没有报告结果：${stdout.trim() || '没有输出'}`)
  return { ok: true, rev: restored[1], rows: rows ? Number(rows[1]) : 0 }
}

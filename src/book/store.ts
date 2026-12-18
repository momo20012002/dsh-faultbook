import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { openDatabase, type DatabaseSyncLike } from '../db/schema.ts'
import { flushAllHits, forgetHits } from '../db/hits.ts'
import { readSetting, writeSetting } from '../db/settings.ts'
import { LONG_ENTRY_CHARS } from '../domain/limits.ts'

/** Where the faults table lives by default: inside the session workspace, so it travels with the project. */
export const DB_DIR = '.dsh-faultbook'
export const DB_FILE = 'faultbook.db'

/** The name of the one setting file. It lives under the DSH home, not in any workspace. */
export const CONFIG_FILE = 'config.json'

interface EntryConfig {
  /** A path the user chose, absolute or relative to the workspace; absent means the default file. */
  dbPath?: string
  /** Keys this build does not know are read and written back untouched, so a newer build can add its own. */
  [key: string]: unknown
}

/**
 * The setting file, one per machine.
 *
 * Keyed by file name, not by workspace: the book decides which workspace is asking, because the workspace's
 * own book follows it wherever the project is moved. A workspace that chose nothing has no entry and reads
 * its default. A key names an existing file, so the file is always there to look up.
 */
function configFile(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'dsh-faultbook', CONFIG_FILE)
}

/** The workspace's own book: the default file inside it. */
function defaultFile(exec: unknown): string {
  return resolve(sessionWorkspace(exec), DB_DIR, DB_FILE)
}

function readAll(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(configFile(), 'utf8')) as unknown
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * A workspace's entry, by the workspace itself.
 *
 * The caller has the workspace string and nothing else (the panel asked the host for this session's cwd), so
 * this is the one lookup that cannot go through an exec object. The entry is filed under
 * {@link defaultFile}, so it is found by reading that one name instead of the workspace path: move or rename
 * the project and the same entry still answers. A record whose `dbPath` names the default file itself means
 * "back to the default" and is no different from having no record.
 */
export function configFor(workspace: string): EntryConfig {
  const key = resolve(workspace, DB_DIR, DB_FILE)
  const entry = readAll()[key]
  if (entry === null || typeof entry !== 'object') return {}
  const config = entry as EntryConfig
  if (typeof config.dbPath === 'string' && config.dbPath.trim() === key) {
    const rest = { ...config }
    delete rest.dbPath
    return rest
  }
  return config
}

export function readConfig(exec: unknown): EntryConfig {
  return configFor(sessionWorkspace(exec))
}

/** The whole file, for a test or a diagnostic that wants to see every workspace at once. */
export function configPath(): string {
  return configFile()
}

/** The session workspace a tool call runs in, or the process cwd when the call carries no session. */
export function sessionWorkspace(exec: unknown): string {
  if (typeof exec === 'string' && exec.trim()) return exec
  const cwd = (exec as { agent?: { session?: { header?: { cwd?: unknown } } } } | null)?.agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd.trim() ? cwd : process.cwd()
}

export function databaseFile(exec: unknown): string {
  const chosen = readConfig(exec).dbPath
  if (typeof chosen === 'string' && chosen.trim()) return resolve(sessionWorkspace(exec), chosen.trim())
  return defaultFile(exec)
}

/**
 * Whether this workspace already has a book on disk.
 *
 * A new workspace must not grow one by being opened: a panel that read an empty file and a reader who thinks the
 * old data vanished look the same. So the panel asks this first and offers to create the file, and only that
 * answer — a person's own 新建 — leads to `storeFor`.
 * @param exec - the workspace to ask about.
 * @returns the book's absolute path and whether a file is already there.
 */
export function bookStatus(exec: unknown): { dbPath: string; exists: boolean } {
  const file = databaseFile(exec)
  return { dbPath: file, exists: existsSync(file) }
}

/**
 * Create the book this workspace points at, after the reader has agreed to it.
 *
 * The only place a database file is made. Everything else opens what is already there and refuses otherwise, so
 * an empty book appearing in a fresh workspace is always something a person asked for.
 * @param exec - the workspace whose book is created.
 * @param at - the exact file to make, when the reader named a path that was not there. Omitted means the book
 *   this workspace already points at; given, the choice is recorded first, so the new file is the workspace's
 *   book from that moment on rather than sitting beside a default one nobody meant.
 * @returns the absolute path of the new book.
 */
export function createBook(exec: unknown, at?: string): string {
  const file = at === undefined || at.trim() === '' ? databaseFile(exec) : resolve(sessionWorkspace(exec), at)
  if (at !== undefined && at.trim() !== '') rememberPath(exec, at)
  mkdirSync(dirname(file), { recursive: true })
  closeBook(file)
  const db = openDatabase(file)
  opened.set(file, db)
  return file
}

/** Record this workspace's choice, leaving every other workspace's entry alone. */
function rememberPath(exec: unknown, value: string): void {
  const trimmed = String(value ?? '').trim()
  const key = defaultFile(exec)
  const all = readAll()
  const entry: EntryConfig = { ...readConfig(exec) }
  if (trimmed) entry.dbPath = bookPathOf(exec, trimmed)
  else delete entry.dbPath
  if (Object.keys(entry).length > 0) all[key] = entry
  else delete all[key]
  mkdirSync(dirname(configFile()), { recursive: true })
  writeFileSync(configFile(), JSON.stringify(all, null, 2) + '\n')
}

/** Close and forget one open connection, so the file can be made over or dropped. */
function closeBook(file: string): void {
  const existing = opened.get(file)
  if (!existing) return
  // Hit counts for this connection live in memory until flushed: settle them before the handle goes, or they
  // are lost with it. `forgetHits` flushes and then drops the connection from the pending table.
  try {
    forgetHits(existing)
  } catch {
    /* a closed connection has nothing to settle */
  }
  try {
    existing.close?.()
  } catch {
    /* an already-closed handle needs nothing */
  }
  opened.delete(file)
}

/**
 * The book file a typed path names.
 *
 * The desktop shell's folder dialog can only return a directory, so 应用 must accept one. A directory means the
 * default book inside it — `faultbook.db` — and that file must already exist: switching to a folder that has no
 * book would open a fresh empty one, and a reader who picked the wrong folder would think the data was gone.
 * A file path (one that is not an existing directory) is taken exactly as typed, relative or absolute; a file
 * that does not exist yet is a new book, which is the normal way to start one.
 */
function bookPathOf(exec: unknown, value: string): string {
  const absolute = resolve(sessionWorkspace(exec), value)
  try {
    if (!statSync(absolute).isDirectory()) return value
  } catch {
    // A path that does not exist yet is a file being named for the first time — unless it was written as a
    // folder (a trailing separator), which can only mean a directory and that directory is not there.
    if (!/[\\/]$/.test(value)) return value
    throw new Error(`这个目录不存在：${value}`)
  }
  // 应用 only fills the name in: the caller resolves the folder to `folder/faultbook.db` and reports whether
  // that file was already there. Creation stays with the ordinary path — a book named here is made when it is
  // first read — while a typed folder still has to name an existing one above.
  return join(value, DB_FILE)
}

/**
 * Point this workspace at another database file.
 *
 * The choice is written to this workspace's entry in the one setting file, so a tool call and the panel agree
 * on it; the current connection is closed only when the file really changes, and the new one is opened at once
 * so the caller can read its shape. An empty path restores the default.
 *
 * A path with no book behind it is **not** an error. It is a question -- "这份还不存在，要建吗？" -- and the
 * answer is a `missing` result carrying the exact file that would be made, so the caller can offer 新建 and then
 * create *that* file. Throwing instead meant the panel had to pattern-match a message, and that 新建 built the
 * default book rather than the one the reader typed.
 * @param exec - the workspace whose setting changes.
 * @param value - the path to use (a file, or a directory meaning the book inside it), or '' for the default.
 * @returns either the book now in use, or the file that is not there yet.
 */
export function setDatabasePath(
  exec: unknown,
  value: string,
): { dbPath: string; namedFolder?: boolean } | { missing: string } {
  const setting = configFile()
  mkdirSync(dirname(setting), { recursive: true })
  const trimmed = String(value ?? '').trim()
  // Nothing is written to the setting file until there is a book to point at.
  const target = trimmed ? resolve(sessionWorkspace(exec), bookPathOf(exec, trimmed)) : defaultFile(exec)
  // Naming a book that is not there is a question, not a write: the caller asks the reader, and creating is the
  // separate press that answers it.
  if (!existsSync(target)) return { missing: target }
  // Rewrite one entry and leave the others alone: this workspace's other choices and every other workspace
  // stay exactly as they were. The key is the workspace's own book, the one place that follows a moved project.
  const namedFolder = trimmed ? bookPathOf(exec, trimmed) !== trimmed : false
  rememberPath(exec, value)
  const next = databaseFile(exec)
  for (const [file, db] of opened) {
    if (file === next) continue
    flushAllHits()
    forgetHits(db)
    try {
      ;(db as { close?: () => void }).close?.()
    } catch {
      /* already closed */
    }
    opened.delete(file)
  }
  mkdirSync(dirname(next), { recursive: true })
  storeFor(exec)
  return namedFolder ? { dbPath: next, namedFolder: true } : { dbPath: next }
}

const opened = new Map<string, DatabaseSyncLike>()

/**
 * Whether {@link storeFor} makes a book that is not there yet.
 *
 * Off in the plugin: a workspace that opens a panel must not grow a table, or an empty list reads as lost data.
 * The tests turn it on, rather than each of them making a book first, because what they are about is the table's
 * behaviour once it exists — and the rule this switch protects has its own test, with the switch left off.
 */
let AUTO_CREATE = false

export function setAutoCreateForTests(on: boolean): void {
  AUTO_CREATE = on
}

/**
 * One connection per database file.
 *
 * The table starts empty and fills from real work: nothing is shipped in it, because a fault is only worth
 * recording once somebody hit it here and fixed it.
 */
export function storeFor(exec: unknown): DatabaseSyncLike {
  const file = databaseFile(exec)
  const existing = opened.get(file)
  if (existing) return existing
  // A book is only made by {@link createBook}, after the reader agreed to it. Opening a path that is not there
  // used to answer with a fresh empty file, which is how a new workspace acquired a book nobody had asked for —
  // and how a mistyped path looked exactly like "the old data is gone".
  if (!existsSync(file)) {
    // Tests open a book the way a session would: they name a workspace and expect one there. They say so once, in
    // the test process; the plugin never flips this, so a reader's workspace still cannot grow one by accident.
    if (!AUTO_CREATE) throw new Error(`这本故障手册还不存在：${file}`)
  }
  mkdirSync(dirname(file), { recursive: true })
  const db = openDatabase(file)
  // Rows written before every wording was named get their code now, and the table takes on the rule that one
  // code is one row. Both are once-per-database work, so they follow the schema's own "already migrated" flag
  // instead of running on every open. The settle pass names what the rules can name, drops the codes older
  // builds invented, and enforces uniqueness over the names that remain.
  opened.set(file, db)
  return db
}

/**
 * The one file that holds the state before a git restore.
 *
 * A fixed name with the book itself: `faultbook.db.bak` beside `faultbook.db`. No folder of dated copies, and
 * nothing to prune — older states belong to the git version line, and this file exists only so a restore that
 * goes wrong has a file-level way back.
 */
export function protectivePath(file: string): string {
  return `${file}.bak`
}

/**
 * The open book for reading a switch, or null when there is nothing to read one from.
 *
 * Reading a setting must never be the reason a database is created: the default path is only a place a book
 * *would* live, and opening it here would answer every first-run question with a brand-new empty file. So an
 * already-open connection is reused, an existing file is opened, and anything else answers null -- the caller
 * then uses the default for this call and stores nothing.
 */
export function settingsDb(exec: unknown): DatabaseSyncLike | null {
  const file = databaseFile(exec)
  const existing = opened.get(file)
  if (existing) return existing
  if (!existsSync(file)) return null
  try {
    // Registered like any other connection: it outlives this call, so `closeStores` is what releases the file.
    const db = openDatabase(file)
    opened.set(file, db)
    return db
  } catch {
    // Not a book, or not readable: same answer as no file at all.
    return null
  }
}

/** Test seam: forget cached connections (a new file path is picked up on its own). */
export function closeStores(): void {
  // Hit counts are held in memory, so they are settled first: closing the connection would drop them.
  flushAllHits()
  for (const db of opened.values()) forgetHits(db)
  for (const db of opened.values()) {
    try {
      ;(db as { close?: () => void }).close?.()
    } catch {
      /* already closed */
    }
  }
  opened.clear()
}

/**
 * Whether a question that found nothing is kept for the reader.
 *
 * On by default: the list of unanswered questions is what tells a reader what the book is missing. Off is
 * for anyone who does not want their errors kept, which is a fair thing to want -- the sample is the line
 * they pasted, while deduplication uses a masked copy.
 * @param db - the book whose switch this is; without one the answer is the default.
 */
export function missLogEnabled(db?: DatabaseSyncLike | null): boolean {
  if (!db) return true
  const stored = readSetting(db, 'recordMisses')
  return stored !== 0 && stored !== false
}

/** Turn the miss list on or off. Turning it on clears the last failure: the reader has acted on it. */
export function setMissLogEnabled(db: DatabaseSyncLike, enabled: boolean): { enabled: boolean } {
  writeSetting(db, 'recordMisses', enabled)
  if (enabled) missLogFailure = null
  return { enabled }
}

/**
 * The last time keeping an unanswered question threw, in memory only.
 *
 * A write that fails must not fail the lookup -- a full disk or a closed table is not the caller's problem. But
 * a swallowed error makes "the log is off" and "the log is broken" look the same from outside: both leave an
 * empty list and a zero count. The switch is read from disk and can be reported; a broken write cannot, unless
 * the failure itself is remembered. One field, no table (this is not fault data, it does not travel with the
 * book), and it ends at the first successful write or a restart -- a fault record tool that starts warning after
 * one transient failure teaches readers to ignore its warnings.
 */
let missLogFailure: string | null = null

/** Remember a failed write; the message only, said once per reply by whoever reads it. */
export function noteMissLogFailure(message: string): void {
  missLogFailure = message === '' ? 'unknown error' : message
}

/**
 * Forget the failure because a write succeeded.
 *
 * Its own function rather than `noteMissLogFailure('')`: the older build read an empty message as "no message
 * given" and stored `unknown error`, so clearing with it never cleared. The bug survived only because nothing
 * tested the way back.
 */
export function clearMissLogFailure(): void {
  missLogFailure = null
}

/** The last miss-write failure, or null when nothing is failing. A successful write clears it. */
export function missLogFailureOf(): string | null {
  return missLogFailure
}

/** A cold book warns only after this many confirmed entries; zero turns the warning off. */
export const DEFAULT_WARMUP_MIN_ENTRIES = 30

/** Only a real number or a pure-digit string in 0..1000 is a threshold; ''/null/true/'1e9' are invalid. */
function parseWarmupMinEntries(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 1000 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const number = Number(value)
    return number <= 1000 ? number : null
  }
  return null
}

function normalizeWarmupMinEntries(value: unknown): number {
  return parseWarmupMinEntries(value) ?? DEFAULT_WARMUP_MIN_ENTRIES
}

/** The configured cold-start warning threshold, with an invalid or negative value read as the default. */
export function warmupMinEntries(db?: DatabaseSyncLike | null): number {
  return db ? normalizeWarmupMinEntries(readSetting(db, 'minEntries')) : DEFAULT_WARMUP_MIN_ENTRIES
}

/** Persist the threshold in the book; a number below zero or a non-number falls back to 30. */
export function setWarmupMinEntries(db: DatabaseSyncLike, value: unknown): { minEntries: number } {
  const minEntries = normalizeWarmupMinEntries(value)
  writeSetting(db, 'minEntries', minEntries)
  return { minEntries }
}

/** A pure digit string or a whole number in 0..20000 is a length; anything else is not a setting. */
function parseLongEntryChars(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 20000 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const number = Number(value)
    return number <= 20000 ? number : null
  }
  return null
}

/**
 * How long an entry may be before a hit says so, in characters of `error` + `cause` + `solution`.
 *
 * Zero turns the reminder off. The default is the measured line from the real book (four rows of 130 sat above
 * it); a person can move it per book, because a book of long procedures has a different idea of "long" than a
 * book of one-line fixes.
 */
export function longEntryChars(db?: DatabaseSyncLike | null): number {
  return db ? (parseLongEntryChars(readSetting(db, 'longEntryChars')) ?? LONG_ENTRY_CHARS) : LONG_ENTRY_CHARS
}

/** Persist the length threshold; an invalid value falls back to the default rather than to "off". */
export function setLongEntryChars(db: DatabaseSyncLike, value: unknown): { chars: number } {
  const chars = parseLongEntryChars(value) ?? LONG_ENTRY_CHARS
  writeSetting(db, 'longEntryChars', chars)
  return { chars }
}

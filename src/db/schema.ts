import { DatabaseSync } from 'node:sqlite'
import type { Remedy } from '../contracts/attribution.ts'

// The five state values live in domain/state.ts so the browser half can read them without node:sqlite.
// Re-exported here because this is the module the db layer has always imported them from.
export { LIVE, WAITING, INCREMENT, RETIRED, DELETION } from '../domain/state.ts'

export type { Attribution, AttributionRow, Remedy } from '../contracts/attribution.ts'

/** The values SQLite binds: no boolean, no object; those are converted before they reach a statement. */
export type SqlValue = string | number | bigint | null | Uint8Array

/**
 * What the db helpers actually use: prepared statements, exec, and close. Written out rather than
 * aliased to DatabaseSync so the parameter types stay as loose as SQLite's own dynamic values.
 */
export interface DatabaseSyncLike {
  prepare(sql: string): {
    all(...args: SqlValue[]): unknown[]
    get(...args: SqlValue[]): unknown
    run(...args: SqlValue[]): { lastInsertRowid?: number | bigint }
  }
  exec(sql: string): void
  close?(): void
}

/** Bind any JSON value to what SQLite accepts; objects are stringified at the boundary. */
export function bind(value: unknown): SqlValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value
  if (value instanceof Uint8Array) return value
  return String(value)
}

export interface NewAttribution {
  error: string
  cause: string
  solution: Remedy
  state?: number
  /** The row's label text (one label per line); a row saved without it stores an empty label text. */
  tags?: string
  /** Where the conclusion came from; kept when a book is read back from its JSON export. */
  source?: string | null
  /** What it rests on: a log line, an experiment, a document. */
  evidence?: string | null
  /** Usage history a restored row already had: how many times it answered. */
  hitCount?: number
  /**
   * A merge from another book must not bring a withdrawn answer back to life. With this set, a save that
   * would land on a retired row is skipped and reported instead of reviving it.
   */
  skipRetired?: boolean
  /**
   * Import matches on the wording alone. The device-number and similarity fallbacks exist for one question
   * asked in another form, where a person or a model can see the two texts side by side; an import is a batch,
   * and a wrong merge there appends one book's solution into another book's row with nobody in a position to
   * notice. With this set, only `trigger` (whole wording, or a line of it) joins an existing row.
   */
  skipFuzzy?: boolean
  /**
   * A merge from another book only ever opens new entries. With this set, a save that finds a row already on
   * file writes nothing at all and reports `added: false`: an entry here is the person's own division of the
   * book, so one book's single row must not decide what happens to the other book's two rows.
   */
  skipExisting?: boolean
}

/** The schema revision this build writes: a database at this number needs no migration on open.
 * This is the first published schema (version 1); when the shape changes, raise the number and renumber the
 * tests that pin it. */
export const SCHEMA_VERSION = 1

/** Open the attribution database and make sure its schema and sync triggers exist. */
export function openDatabase(file = ':memory:'): DatabaseSync {
  const db = new DatabaseSync(file)
  // Readers and writers run in separate DSH processes, so let them read while a write is preparing: WAL
  // leaves -wal/-shm beside the book while any connection is open, and closing the last connection merges
  // them away. The timeout makes a writer wait its turn instead of failing at once with "database is locked".
  try {
    db.exec('PRAGMA journal_mode = WAL')
  } catch {
    // A network filesystem may refuse WAL; keep working with the file's mode.
  }
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA synchronous = NORMAL')
  // Only the current shape is opened here: an existing file must be a book this build wrote. user_version 0
  // is a brand-new file, which the CREATE below fills in at the current shape; any other number is an older
  // (or newer) build's file, refused with the two numbers rather than migrated or half-read.
  const opening = Number(
    (db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0,
  )
  if (opening !== 0 && opening !== SCHEMA_VERSION) {
    db.close?.()
    throw new Error(`这本故障手册是第 ${opening} 版，当前只支持第 ${SCHEMA_VERSION} 版；请换一个新路径或新建一份`)
  }
  if (opening === SCHEMA_VERSION) reorderFaults(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS faults (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      /** The row's labels, one per line (平台:dsh / API 21). This is the only copy: the two
       * columns that used to hold them are gone, and every reader parses this text. */
      tags       TEXT    NOT NULL DEFAULT '',
      -- The five things that describe a fault, in the order the panel shows them: what failed, why, how it was
      -- fixed, what proves it, and where it came from.
      error      TEXT    NOT NULL,
      cause      TEXT    NOT NULL,
      solution   TEXT    NOT NULL,
      /** What the conclusion rests on: a log line, an experiment, a document. */
      evidence   TEXT,
      /** Where the entry came from: a URL for a documented one, or a note when a person confirmed it. */
      source     TEXT,
      -- The state columns, last. One value says what a row is: 1 answers a lookup, 0 waits for a person,
      -- 2 waits beside the confirmed answer named by parent_id, 3 was withdrawn into the recycle bin,
      -- 4 holds a deletion. parent_id names the answer a waiting row belongs to.
      state      INTEGER NOT NULL DEFAULT 1,
      parent_id  INTEGER,
      -- What was derived from the row, or counts against it.
      hit_count  INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      /** When a person withdrew the answer; 0 while the row is live. It orders the bin and dates it --
          the state itself is the 3 above. */
      retired_at INTEGER NOT NULL DEFAULT 0
    );
  `)
  // Shared tables, triggers and the full-text index: what an open ensures on a book.
  buildBookSchema(db)
  // Cheap self-heal on every open: indexes dropped by hand (or by an interrupted build) are restored.
  // A child row holds an increment, not a wording; it stays out of the uniqueness of wording.
  db.exec('DROP INDEX IF EXISTS idx_faults_error')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_faults_error ON faults(error) WHERE state IN (0, 1)')
  db.exec('DROP INDEX IF EXISTS idx_faults_one_child')
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_faults_one_change ON faults(parent_id) WHERE parent_id IS NOT NULL AND state = 2',
  )
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_faults_one_deletion ON faults(parent_id) WHERE parent_id IS NOT NULL AND state = 4',
  )
  // Self-heal for v1 books written before the write counter was retired: drop its triggers and row on open.
  for (const trigger of [
    'config_faults_ai',
    'config_faults_au',
    'config_faults_ad',
    'config_misses_ai',
    'config_misses_au',
    'config_misses_ad',
  ]) {
    db.exec(`DROP TRIGGER IF EXISTS ${trigger}`)
  }
  db.exec("DELETE FROM config WHERE name = 'revision'")
  // Only the current shape and a brand-new file get past the gate above; a version mismatch is refused.
  const version = Number(
    (db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0,
  )
  if (version !== 0 && version !== SCHEMA_VERSION) {
    db.close?.()
    throw new Error(`这本故障手册是第 ${version} 版，当前只支持第 ${SCHEMA_VERSION} 版；请换一个新路径或新建一份`)
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  reorderFaults(db)
  return db
}

/** Shared tables, triggers and full-text index: what an open ensures, and what a faults-table rebuild replays. */
function buildBookSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS misses (
      key      TEXT    PRIMARY KEY,
      asked    TEXT    NOT NULL,
      count    INTEGER NOT NULL DEFAULT 1,
      last_at  INTEGER NOT NULL
    );
    -- Per-book settings (minEntries, longEntryChars, recordMisses); keyed by name so a new setting is a new row.
    CREATE TABLE IF NOT EXISTS config (name TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);
    -- The unique index over the wording itself is created after the upgrade below: a table still carrying
    -- duplicate wordings cannot take it until those rows are folded into one.
    CREATE VIRTUAL TABLE IF NOT EXISTS faults_fts USING fts5(
      error, cause,
      content='faults', content_rowid='id',
      tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS faults_ai AFTER INSERT ON faults BEGIN
      INSERT INTO faults_fts(rowid, error, cause) VALUES (new.id, new.error, new.cause);
    END;
    CREATE TRIGGER IF NOT EXISTS faults_ad AFTER DELETE ON faults BEGIN
      INSERT INTO faults_fts(faults_fts, rowid, error, cause) VALUES ('delete', old.id, old.error, old.cause);
    END;
    CREATE TRIGGER IF NOT EXISTS faults_au AFTER UPDATE OF error, cause ON faults BEGIN
      INSERT INTO faults_fts(faults_fts, rowid, error, cause) VALUES ('delete', old.id, old.error, old.cause);
      INSERT INTO faults_fts(rowid, error, cause) VALUES (new.id, new.error, new.cause);
    END;
  `)
}

/**
 * The faults columns in reading order: the labels first, then the five things a row is, in the order the
 * panel shows them — what failed, why, how it was fixed, what proves it, where it came from — then what was
 * derived from them, then the state columns.
 */
const FAULTS_READING_ORDER = [
  'id',
  'tags',
  'error',
  'cause',
  'solution',
  'evidence',
  'source',
  'state',
  'parent_id',
  'hit_count',
  'updated_at',
  'retired_at',
] as const

/** The columns of one table, in the order SQLite reports them. */
function columnsOf(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name)
}

/**
 * Rebuild a faults table that carries the columns in an older order into {@link FAULTS_READING_ORDER}.
 *
 * Runs only for a book already at the current revision (an older revision is refused before this is
 * reached) and only when the column order differs: the same 12 columns, in another order. A file opened
 * for the first time has no faults table and is left to its CREATE.
 *
 * SQLite cannot move a column, so the rows are copied, naming the columns, into a table that has them in
 * reading order; every row and every value survives. The AUTOINCREMENT counter (sqlite_sequence) is read
 * before the old table is dropped and written back after, so an id a deleted row once used is not handed
 * out again. The indexes, triggers and full-text index that the old table took with it are rebuilt on the
 * new one by {@link buildBookSchema}: the book must be left exactly as it was, only in the new order.
 */
function reorderFaults(db: DatabaseSync): void {
  const order = columnsOf(db, 'faults')
  if (order.length !== FAULTS_READING_ORDER.length) return
  if (order.every((column, i) => column === FAULTS_READING_ORDER[i])) return
  if (FAULTS_READING_ORDER.some((column) => !order.includes(column))) return

  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'faults'").get() as { seq?: number } | undefined
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE faults_new (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        tags       TEXT    NOT NULL DEFAULT '',
        error      TEXT    NOT NULL,
        cause      TEXT    NOT NULL,
        solution   TEXT    NOT NULL,
        evidence   TEXT,
        source     TEXT,
        state      INTEGER NOT NULL DEFAULT 1,
        parent_id  INTEGER,
        hit_count  INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        retired_at INTEGER NOT NULL DEFAULT 0
      )
    `)
    const columns = FAULTS_READING_ORDER.join(', ')
    db.exec(`INSERT INTO faults_new (${columns}) SELECT ${columns} FROM faults`)
    db.exec('DROP TABLE faults')
    db.exec('ALTER TABLE faults_new RENAME TO faults')
    if (seq?.seq !== undefined) {
      db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'faults'").run(seq.seq)
    }
    buildBookSchema(db)
    // faults_fts holds no words of its own (content='faults'): this fills it from the new table.
    db.exec(`INSERT INTO faults_fts(faults_fts) VALUES ('rebuild')`)
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  db.exec('PRAGMA foreign_keys = ON')
}

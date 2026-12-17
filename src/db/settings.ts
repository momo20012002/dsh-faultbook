import type { DatabaseSyncLike } from './schema.ts'
import { markDataWritten } from './write-track.ts'

/**
 * The switches a person moves on the panel, kept in the book's own `config` table.
 *
 * They live with the data they steer: the cold-start threshold, the length that counts as long and whether an
 * unanswered question is kept all describe *this* book, so moving to another book must not carry them over. A
 * separate file beside the workspace could not follow that rule without knowing which book was open anyway.
 *
 * Booleans are stored as 1/0 because the column type is numeric.
 */
export type SettingsName = 'minEntries' | 'longEntryChars' | 'recordMisses'

export function readSetting(db: DatabaseSyncLike, name: SettingsName): unknown {
  try {
    const row = db.prepare('SELECT value FROM config WHERE name = ?').get(name) as { value: unknown } | undefined
    return row?.value
  } catch {
    // A book that cannot be read answers with "not set": every switch then falls back to its default.
    return undefined
  }
}

/**
 * Write one switch, leaving the counters beside it alone.
 *
 * `upsert` rather than a delete-then-insert so one setting row is updated in place.
 */
export function writeSetting(db: DatabaseSyncLike, name: SettingsName, value: number | boolean): void {
  const stored = typeof value === 'boolean' ? (value ? 1 : 0) : value
  db.prepare(
    'INSERT INTO config (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value',
  ).run(name, stored)
  markDataWritten()
}

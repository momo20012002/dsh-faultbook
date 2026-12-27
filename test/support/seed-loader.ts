import type { DatabaseSyncLike } from '../../src/db/schema.ts'
import { labelLines, tagLine, tagsText } from '../../src/db/tags.ts'

export interface SeedEntry {
  error: string
  cause: string
  solution: string[]
  source?: string
  /**
   * Whether this row is an error code or a description of the symptom. Marked by hand, not guessed:
   * measured on the 44 rows, keyword guessing called compiler messages symptoms, and a wrong label tells a
   * reader to match the wrong way.
   */
  /**
   * The wording this entry used before its error was normalised. A row already stored under it is
   * renamed in place, because inserting the new spelling would leave one fault answerable twice.
   */
  was?: string
  /**
   * The text the toolchain actually printed, kept verbatim beside the code: the code is what a lookup
   * matches, this is what a reader checks against. Also how a row stored under the older wording is found.
   */
  raw?: string
  /**
   * Carried by the fixed fixtures only, so an eval case that names a code can be scored by its wording. The
   * table has no such column any more and the loader ignores it.
   */
  code?: string
  /** Defaults to true: a pack row is a conclusion someone already checked. `false` is how a batch of new
   *  findings is imported so it waits in the pending list instead of being answered as fact. */
  verified?: boolean
}

/**
 * Import a pack of entries into a table.
 *
 * Production uses no packs: the table starts empty and fills from real work. This stays because it is the one
 * place that knows how to merge a batch of entries by code and wording, which tests and an import of somebody
 * else%s table both rely on.
 */
export interface SeedPack {
  domain: string
  entries: SeedEntry[]
  /**
   * The domain these entries used to live under, when a single-domain table is split into packs.
   * Rows already imported under it are re-labelled rather than inserted a second time, which would
   * leave the same error answerable twice.
   */
  fromDomain?: string
}

/** Import a seed pack; an entry whose error and domain are already present is skipped, not merged. */
export function loadSeed(db: DatabaseSyncLike, pack: SeedPack): { inserted: number; skipped: number } {
  // Rows stored under an older spelling are renamed, not duplicated: an UPDATE also fires the FTS sync
  // error, so the index follows the row. Idempotent -- a second load finds nothing under the old text.
  const rename = db.prepare(`UPDATE faults SET error = ? WHERE error = ? AND ${tagLine('tags')}`)
  for (const e of pack.entries) {
    // `raw` is the text the toolchain printed and `was` the pre-normalisation wording: either one may be
    // what an older row is stored under, and both are tried so a rename never becomes a second row.
    for (const older of [e.was, e.raw]) {
      if (typeof older === 'string' && older && older !== e.error) {
        rename.run(e.error, older, pack.domain)
      }
    }
  }
  // Wording is the row's identity since v31: one error is one row whatever pack names it. A pack that
  // meets a wording already on file skips it instead of trying a second row the unique index would refuse.
  const exists = db.prepare('SELECT 1 FROM faults WHERE error = ?')
  // hit_count starts at 1: importing a row is its first use, the same rule a hand-added row follows.
  const insert = db.prepare(`INSERT INTO faults (error, cause, solution, tags, state, source, hit_count)
                             VALUES (?, ?, ?, ?, ?, ?, 1)`)
  let inserted = 0
  let skipped = 0
  // Splitting one domain into packs must not answer a error twice: a row that came in under the old
  // domain is moved, not re-inserted. Only a row whose error and old label both match is touched.
  const stale = pack.fromDomain
    ? db.prepare(`SELECT id, tags FROM faults WHERE error = ? AND ${tagLine('tags')}`)
    : null
  const relabel = pack.fromDomain ? db.prepare('UPDATE faults SET tags = ? WHERE id = ?') : null
  // One transaction for the whole import. Without it a fresh table pays a journal, a flush and a directory
  // update per row -- fifty writes where one belongs -- and a first start (an empty book) pays all of it
  // before the panel has anything to show.
  db.exec('BEGIN')
  try {
    for (const e of pack.entries) {
      // A pack that says it moved here from another classification takes its row with it before the
      // wording check: the row already exists, but under the old label, and it must be relabelled.
      const old =
        stale === null
          ? undefined
          : (stale.get(e.error, pack.fromDomain ?? '') as { id: number; tags: string } | undefined)
      if (old !== undefined && relabel !== null) {
        // The row keeps every label line it had; only the pack it belongs to changes.
        const kept = labelLines(old.tags).filter((line) => line !== (pack.fromDomain ?? ''))
        relabel.run(tagsText([pack.domain, ...kept]), old.id)
        inserted += 1
        continue
      }
      if (exists.get(e.error) !== undefined) {
        skipped += 1
        continue
      }
      // state defaults to 1: a seed row is a conclusion someone already checked. A pack may say
      // otherwise, which is how a batch of new findings waits for a human in the pending list.
      insert.run(
        e.error,
        e.cause,
        JSON.stringify(e.solution ?? []),
        tagsText([pack.domain]),
        e.verified === false ? 0 : 1,
        e.source ?? null,
      )
      inserted += 1
    }
    // A row that arrived before the source column existed would otherwise stay "人工确认" forever, so a
    // seed entry that matches by error fills it in. Only a null is filled; a recorded source is kept.
    const backfill = db.prepare('UPDATE faults SET source = ? WHERE error = ? AND source IS NULL')
    // A source that points at the old raw CDN is upgraded too: the URL still resolves but it is a file
    // dump rather than the page a person should read. Only that host is touched, so a hand-written
    // source, or one a person edited, is never overwritten.
    // Contains, not starts-with: two entries carry a 未完全核实 marker ahead of the URL, and those would
    // otherwise keep the old host forever.
    const upgradeSource = db.prepare(
      "UPDATE faults SET source = ? WHERE error = ? AND source LIKE '%raw.giteeusercontent.com/%'",
    )
    for (const e of pack.entries) {
      if (typeof e.source === 'string' && e.source.trim()) {
        backfill.run(e.source, e.error)
        upgradeSource.run(e.source, e.error)
      }
    }

    // The FTS rows follow their own table through triggers, so a pack that changed nothing needs no rebuild.
    // On a settled table this is the difference between a few milliseconds and about twenty-five: two packs,
    // two rebuilds, every time the panel opens.
    if (inserted > 0) db.exec("INSERT INTO faults_fts(faults_fts) VALUES ('rebuild')")
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  return { inserted, skipped }
}

/**
 * Apply a pack over an existing table: every row the pack knows is rewritten with the pack's current
 * wording, and a row the pack gained since the last import is inserted.
 *
 * This is the only path that overwrites, and it is never automatic: the panel asks first, because whatever
 * a person corrected by hand in the same row is lost. Usage history is kept — `hit_count` describes the
 * row's life, not the pack's text.
 * @param db - the open table.
 * @param pack - the pack to apply.
 * @returns how many rows were rewritten and how many were added.
 */
export function reloadSeed(db: DatabaseSyncLike, pack: SeedPack): { updated: number; inserted: number } {
  const find = db.prepare(`SELECT id, tags FROM faults WHERE error = ? AND ${tagLine('tags')}`)
  // COALESCE keeps whatever the row already carries when the pack says nothing: a reload is meant to
  // correct the wording, and silently dropping a code, a source or a category it never mentioned would be
  // a second, unasked-for edit. The label text is recomputed from the pack's classification plus the level
  // the row already had, so a reload cannot erase an API version the pack does not name.
  const update = db.prepare(`UPDATE faults
                                 SET cause = ?, solution = ?,
                                     source = COALESCE(?, source),
                                     tags = ?,
                                     updated_at = strftime('%s','now')
                               WHERE id = ?`)
  let updated = 0
  for (const e of pack.entries) {
    const row = find.get(e.error, pack.domain) as { id: number; tags: string } | undefined
    if (row === undefined) continue
    // The labels stay as the row holds them: a reseed refreshes the text, it does not relabel.
    update.run(e.cause, JSON.stringify(e.solution ?? []), e.source ?? null, row.tags, row.id)
    updated += 1
  }
  // Missing rows go in through the ordinary import, so there is one insert shape in this file.
  const { inserted } = loadSeed(db, pack)
  return { updated, inserted }
}

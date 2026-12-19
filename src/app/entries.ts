import { saveAttribution } from '../db/save.ts'
import { confirmAttribution, deleteAttribution, rejectAttribution, updateAttribution } from '../db/approve.ts'
import { setPendingRemedy } from '../db/pending-changes.ts'
import {
  hasChild,
  hasDeletion,
  purgeRetired,
  restoreAttribution,
  restoreBlocked,
  retireAttribution,
  retireBlocked,
} from '../db/retire.ts'
import { getAttribution, getAttributions, listRetired } from '../db/entries.ts'
import { clearMisses, countMisses, listMisses, removeMiss } from '../db/miss.ts'
import { listSummary } from '../db/tally.ts'
import { allTags } from '../db/tags.ts'
import { browseAttributions, pageSizeOf } from '../db/browse.ts'
import type { FilterScope } from '../domain/filter.ts'
import {
  bookStatus,
  missLogEnabled,
  setMissLogEnabled,
  settingsDb,
  storeFor,
  longEntryChars,
  setLongEntryChars,
  setWarmupMinEntries,
  warmupMinEntries,
} from '../book/store.ts'
import type { DatabaseSyncLike } from '../db/schema.ts'
import { warmupStats } from '../db/stats.ts'
import { answerLookup } from './lookup.ts'
import { toEntryView, toListEntry, toRetiredEntry } from './view.ts'

/** Cards for a page, plus which requested ids no longer exist and whether the request was capped. */
function cardsFor(db: DatabaseSyncLike, allIds: number[]) {
  const ids = allIds.slice(0, 100)
  const cards = getAttributions(db, ids)
  const found = new Set(cards.map((card) => card.id))
  return {
    cards: cards.map(toEntryView),
    missing: allIds.filter((id) => Number.isInteger(id) && !found.has(id)),
    truncated: allIds.length > 100,
  }
}

/**
 * The page a list answers with when this workspace has no book.
 *
 * The same shape as a real page with nothing in it, so the panel needs no second path: it draws its empty
 * state, and the path row above it already says「未创建」.
 */
function EMPTY_PAGE(pageSize: number) {
  return { entries: [], total: 0, all: 0, page: 0, pageSize: pageSizeOf(pageSize), pages: 1 }
}

/** The cold-start meter and threshold: the app layer resolves the local store, the API only passes the ask. */
export function warmupFor(exec: unknown, minEntries?: unknown) {
  const db = storeFor(exec)
  const need = minEntries === undefined ? warmupMinEntries(db) : setWarmupMinEntries(db, minEntries).minEntries
  return { minEntries: need, ...warmupStats(db, need) }
}

/** Read or move the length at which a hit (and a proposal) says the entry is long. 0 turns it off. */
export function longEntryFor(exec: unknown, chars?: unknown) {
  const db = storeFor(exec)
  return { chars: chars === undefined ? longEntryChars(db) : setLongEntryChars(db, chars).chars }
}

/**
 * Whether unanswered questions are kept, and the way to move that switch.
 *
 * Reading answers from the book when it is already open, and with the default before one is: asking the
 * question never creates a book. Writing needs a book, so it opens the one this session points at.
 */
export function missSwitchFor(exec: unknown, enabled?: unknown) {
  if (typeof enabled === 'boolean') return { missLog: setMissLogEnabled(storeFor(exec), enabled).enabled }
  return { missLog: missLogEnabled(settingsDb(exec)) }
}

/** Exec-facing entry reads: the API never resolves the store itself. */
export function getEntryFor(exec: unknown, id: number) {
  const entry = getAttribution(storeFor(exec), id)
  return { entry: entry === null ? null : toEntryView(entry) }
}

export function cardsForExec(exec: unknown, allIds: number[]) {
  return cardsFor(storeFor(exec), allIds)
}

export function clearMissesFor(exec: unknown) {
  return { cleared: clearMisses(storeFor(exec)) }
}

/**
 * Every label the live book uses, for the form's chip row.
 *
 * It is its own call rather than a field on the list: the list is read once per page, and a page's labels are
 * exactly what a reader would otherwise miss — a label used only on another page is what gets spelled a second
 * way. One scan, and only when the set can have changed.
 */
export function tagsFor(exec: unknown) {
  return { tags: allTags(storeFor(exec)) }
}

export function updateFor(
  exec: unknown,
  id: number,
  patch: {
    error?: string
    cause?: string
    solution?: string[]
    /** The label text the form holds; the whole box, not two extracted words. */
    tags?: string
    evidence?: string | null
  },
) {
  const result = updateAttribution(storeFor(exec), id, patch)
  if (!result.ok) return { ok: false as const, error: result.error ?? '更新失败' }
  return { ok: true as const }
}

export function confirmFor(exec: unknown, ids: number[]) {
  const db = storeFor(exec)
  db.exec('BEGIN')
  const skipped: number[] = []
  try {
    for (const id of ids) if (!confirmAttribution(db, id)) skipped.push(id)
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  return {
    ids,
    verified: skipped.length === 0,
    confirmed: ids.filter((id) => !skipped.includes(id)),
    skipped,
  }
}

/** Withdraw a whole selection in one transaction; unknown or already-retired rows are reported, not fatal. */
export function bulkRetireFor(exec: unknown, ids: number[]) {
  const db = storeFor(exec)
  const skipped: number[] = []
  // Why each one stayed, read before the write so a row that took a waiting change a moment ago is still named:
  // "N skipped" without a reason reads as a failure of the button, and the row is exactly where it should be.
  const held: number[] = []
  db.exec('BEGIN')
  try {
    for (const id of new Set(ids)) {
      if (retireBlocked(db, id) === 'has-child') held.push(id)
      if (!retireAttribution(db, id)) skipped.push(id)
    }
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  return { retired: ids.length - skipped.length, skipped, heldBackByPending: held }
}

/** Put a withdrawn answer back. This is deliberately not reachable from a proposal or a lookup. */
export function restoreRetiredFor(exec: unknown, id: number) {
  const db = storeFor(exec)
  if (restoreBlocked(db, id) === 'has-child')
    return { ok: false as const, error: '这一条还有待确认的改动，先确认或放弃后才能恢复' }
  return restoreAttribution(db, id) ? { ok: true as const } : { ok: false as const, error: '这个答案不在回收站里' }
}

/**
 * Delete one withdrawn answer for good. A live row is refused, not deleted: the recycle bin is the only place
 * where a permanent delete is the thing the reader is looking at.
 */
export function purgeRetiredFor(exec: unknown, id: number) {
  const result = purgeRetired(storeFor(exec), id)
  if (result.purged) return { purged: true as const, error: '' }
  const error = result.reason === 'live' ? '只能彻底删除回收站里的条目，活条目请先撤回' : '没有这一条'
  return { purged: false as const, error }
}

/** A page of withdrawn answers, so a person can restore one instead of losing it to the queue. */
export function retiredFor(exec: unknown, limit: number, offset: number) {
  const db = storeFor(exec)
  const result = listRetired(db, limit, offset)
  return {
    rows: result.rows.map((row) => toRetiredEntry(row, hasChild(db, row.id) || hasDeletion(db, row.id))),
    total: result.total,
  }
}

export function discardFor(exec: unknown, ids: number[], mode: 'reject' | 'delete') {
  const db = storeFor(exec)
  const rejected: number[] = []
  const kept: number[] = []
  db.exec('BEGIN')
  try {
    for (const id of ids) {
      if (mode === 'reject') {
        if (!rejectAttribution(db, id)) rejected.push(id)
      } else if (!deleteAttribution(db, id)) kept.push(id)
    }
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* the transaction may already have ended */
    }
    throw error
  }
  return { rejected, kept, ...(mode === 'reject' && rejected.length > 0 ? { state: 'rejected' as const } : {}) }
}

/** One page of the book plus the counts the panel header needs. */
export function listFor(
  exec: unknown,
  query: {
    filter: { text: string; tags: string[]; scope: FilterScope }
    state?: number
    /** For the waiting list: `confirm` reads proposals that carry an answer. */
    stage?: 'confirm'
    /** The order the reader picked; omitted keeps the newest entry first. */
    sort?: 'newest' | 'updated' | 'hits'
    page: number
    pageSize: number
  },
) {
  // A workspace with no book yet is not a failure to show: the panel draws 「未创建」 from `entries.workspace`
  // and offers 新建. Answering the empty page keeps that the one place a reader looks, instead of an error
  // banner over a list that has simply not been made.
  if (!bookStatus(exec).exists) return EMPTY_PAGE(query.pageSize)
  const db = storeFor(exec)
  // The filter already speaks in labels: `tags` is the same list the tool's `tags` and the query's `tagClause`
  // take, so nothing has to be renamed on the way down. The box holds one label at a time; the list carries it.
  const browse = browseAttributions(db, {
    text: query.filter.text,
    scope: query.filter.scope,
    tags: query.filter.tags,
    state: query.state,
    stage: query.stage,
    sort: query.sort,
    page: query.page,
    pageSize: query.pageSize,
  })
  const summary = listSummary(db)
  return {
    entries: browse.rows.map(toListEntry),
    total: browse.total,
    all: browse.all,
    page: browse.page,
    pageSize: browse.pageSize,
    pages: browse.pages,
    ...(browse.loose ? { loose: true } : {}),
    ...summary,
  }
}

/** A person's own entry: confirmed immediately unless the caller keeps it waiting (from a miss). */
export function addFor(
  exec: unknown,
  entry: {
    error: string
    cause: string
    solution: string[]
    /** The label text as the form holds it, one label per line. */
    tags?: string
    evidence?: string | null
  },
) {
  const saved = saveAttribution(storeFor(exec), { ...entry, state: 1 })
  return {
    id: saved.id,
    merged: saved.merged,
    appended: { cause: saved.appendedDiagnosis === true, solution: saved.appendedSteps ?? [] },
  }
}

/** A read-only lookup from the panel; it must not teach the miss list or count usage. */
export function trialFor(exec: unknown, text: string) {
  return answerLookup(storeFor(exec), text, { record: false, count: false, explain: true })
}

export function missesFor(exec: unknown, limit: number, offset = 0) {
  const db = storeFor(exec)
  return { rows: listMisses(db, offset + limit).slice(offset), total: countMisses(db) }
}

/** Dismiss one unanswered question that is noise or already understood, without clearing the rest. */
export function removeMissFor(exec: unknown, key: string) {
  const db = storeFor(exec)
  return { removed: removeMiss(db, key), total: countMisses(db) }
}

/** Recreate deleted cards as new rows; a malformed card is rejected before any write. */
export function restoreCardsFor(exec: unknown, allCards: unknown[]) {
  const db = storeFor(exec)
  const cards = allCards.slice(0, 100)
  const valid = cards.map((raw, index: number) => {
    const card = (raw as Record<string, unknown> | null) ?? {}
    const error = String(card?.error ?? '').trim()
    const cause = String(card?.cause ?? '').trim()
    const rawSteps = Array.isArray(card?.solution) ? card.solution : []
    const solution = rawSteps.map((s: unknown) => String(s).trim()).filter(Boolean)
    if (!error || !cause || solution.length === 0) {
      throw new Error(`第 ${index + 1} 张卡片缺原始错误、故障原因或解决方案`)
    }
    return { card, error, cause, solution }
  })
  let restored = 0
  for (const { card, error, cause, solution } of valid) {
    try {
      const saved = saveAttribution(db, {
        error,
        cause,
        solution,
        state: 1,
        tags: typeof card.tags === 'string' && card.tags.trim() ? card.tags : undefined,
        source: typeof card.source === 'string' ? card.source : null,
        evidence: typeof card.evidence === 'string' ? card.evidence : null,
        hitCount: Number(card.hit_count) || 0,
      })
      const proposal = Array.isArray(card.proposal)
        ? card.proposal.map((step: unknown) => String(step).trim()).filter(Boolean)
        : []
      if (proposal.length > 0) {
        setPendingRemedy(db, saved.id, proposal)
      }
      restored += 1
    } catch {
      /* A card the table refuses is skipped; the rest still go back. */
    }
  }
  return { restored, truncated: allCards.length > 100 }
}

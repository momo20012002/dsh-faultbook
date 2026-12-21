import { FaultbookError } from './contracts/fault.ts'
import { notifyBookChanged, waitForChange } from './book/events.ts'
import { asRecord } from './contracts/guards.ts'
import {
  addFor,
  bulkRetireFor,
  cardsForExec,
  clearMissesFor,
  confirmFor,
  discardFor,
  getEntryFor,
  listFor,
  missesFor,
  removeMissFor,
  purgeRetiredFor,
  retiredFor,
  restoreCardsFor,
  restoreRetiredFor,
  tagsFor,
  trialFor,
  updateFor,
  longEntryFor,
  missSwitchFor,
  warmupFor,
} from './app/entries.ts'
import { filterScopeOf, type FilterScope } from './domain/filter.ts'
import {
  bookStatus,
  configFor,
  createBook,
  DB_DIR,
  DB_FILE,
  databaseFile,
  missLogFailureOf,
  setDatabasePath,
} from './book/store.ts'
import { MAX_BATCH, MAX_EVIDENCE, MAX_LOOKUP_TEXT, MAX_TAGS, MAX_TEXT } from './domain/limits.ts'
import { folderOpsWith, openFolderFor } from './app/folder.ts'
import { mergeFromFor, mergePreviewFor } from './app/merge.ts'
import { createApiContext } from './app/api-context.ts'
import { historyLogFor, restoreHistoryFor, snapHistoryFor, suggestHistoryFor } from './app/history.ts'
import { hostService, type Ctx } from './contracts/ctx.ts'
import { relative, resolve, sep } from 'node:path'
import { existsSync } from 'node:fs'
import { trackDataWrites } from './db/write-track.ts'

/** Read one filter off a request; anything unnamed means "no narrowing". */
function filterOf(payload: unknown): { text: string; tags: string[]; scope: FilterScope } {
  const filter = asRecord(asRecord(payload)?.filter) ?? {}
  const text = String(filter.text ?? '').trim()
  // The filter is a list of labels, matching what the filter means everywhere else.
  const raw = Array.isArray(filter.tags) ? filter.tags : []
  const tags = raw.map((label) => String(label ?? '').trim()).filter((label) => label !== '')
  const scope = filterScopeOf(filter.scope)
  return { text, tags, scope }
}

/**
 * Routes that mutate the book or its configuration; `events.wait` and read routes stay untouched.
 * Every new route must be classified into WRITE_METHODS or READ_METHODS; `test/contracts.test.ts` fails when a
 * route is missing or listed twice.
 */
export const WRITE_METHODS = [
  'book.create',
  'db.path',
  'entries.add',
  'entries.update',
  'entries.confirm',
  'entries.discard',
  'entries.retired.restore',
  'entries.retired.purge',
  'entries.bulkRetire',
  'entries.restore',
  'history.snap',
  'history.restore',
  'db.mergeFrom',
  'settings.miss',
  'settings.warmup',
  'settings.longEntry',
  'entries.miss.clear',
  'entries.miss.remove',
] as const

/** Routes that never mutate the book; listed explicitly so a new route cannot be left unclassified. */
export const READ_METHODS = [
  'entries.workspace',
  'entries.list',
  'entries.get',
  'entries.cards',
  'entries.tags',
  'events.wait',
  'entries.retired',
  'entries.trial',
  'history.log',
  'history.suggest',
  'db.openFolder',
  'db.mergePreview',
  'entries.misses',
] as const

/** The panel's surface: the same table the tools use, reached over the plugin's own HTTP prefix. */
export function createApi(ctx?: Ctx) {
  // Every value is a promise: the workspace a call reads is resolved first, and that read can be asynchronous.
  // One type for all of them, so a caller that forgets to await is a type error rather than an empty book.
  const api: Record<string, (payload: unknown, exec: unknown) => Promise<unknown>> = {}

  const { workspaceFor, execFor, sourcePathOf } = createApiContext(ctx)

  /** What the panel should show: this session's workspace and the book it resolves to. */
  api['entries.workspace'] = async (payload: unknown, exec: unknown) => {
    const workspace = await workspaceFor(payload, exec)
    // Answered for the workspace itself, not for an exec: the panel's path field has to be right even when
    // the host has not been told which session is asking.
    const chosen = configFor(workspace).dbPath
    const dbPath =
      typeof chosen === 'string' && chosen.trim()
        ? resolve(workspace, chosen.trim())
        : resolve(workspace, DB_DIR, DB_FILE)
    return {
      dbPath,
      dbPathInWorkspace: relative(workspace, dbPath).split(sep).join('/'),
      workspace,
      // A book that is not there yet is drawn as such, and made only when the reader says so: a workspace
      // that opened a panel must not quietly grow one, or an empty list passes for lost data.
      exists: existsSync(dbPath),
    }
  }
  /**
   * Make the book this workspace points at.
   *
   * The one call that creates a database file, and it only arrives after a person agreed to it: the panel asks
   * 「这份故障表还不存在，要新建吗？」 first. A path that already holds a book is answered, not overwritten.
   *
   * @param body.path - the file the reader was told is missing. It is the path the panel just showed them, and
   *   creating anywhere else would make a second book beside the one they asked for.
   */
  api['book.create'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const asked = typeof body.path === 'string' && body.path.trim() !== '' ? body.path : undefined
    // The same book the path row and the lists are about: one resolver, so creating cannot land on another one.
    const status = asked === undefined ? bookStatus(target) : undefined
    if (status !== undefined && status.exists) return { created: false, dbPath: status.dbPath }
    return { created: true, dbPath: createBook(target, asked) }
  }
  /**
   * One page of the list, narrowed and ordered in SQL.
   *
   * The panel used to receive every row and do this itself. That is fine at fifty rows and hopeless at five
   * thousand, where each refresh would carry megabytes to render ten lines, so the work lives here: the
   * answer is one page, and the database discards what it does not send.
   */
  api['entries.list'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const filter = filterOf(payload)
    // An unknown order is not an error: the panel and the host can be one version apart, and the list a reader
    // can still read is the default one. The value only ever reaches a fixed ORDER BY, never the SQL text.
    const sort = body.sort === 'updated' || body.sort === 'hits' ? body.sort : 'newest'
    return listFor(target, {
      filter,
      state: body.state === undefined ? undefined : Number(body.state),
      sort,
      page: Number(body.page) || 0,
      pageSize: Number(body.pageSize) || 10,
    })
  }

  /** The card behind a row: fetched when one is opened, so a closed list carries no solution at all. */
  api['entries.get'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const id = Number(body.id)
    if (!Number.isInteger(id)) return { entry: null }
    return getEntryFor(target, id)
  }

  /**
   * The cards of several rows in one call.
   *
   * The list already carries the one-line summary; the card behind it is what a click needs. Asking for ten of
   * them one by one is ten round trips for one screen, so the page warms itself with this instead.
   */
  api['entries.cards'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const allIds = Array.isArray(body.ids) ? body.ids.map((raw: unknown) => Number(raw)) : []
    return cardsForExec(target, allIds)
  }

  /**
   * Every label the live book uses, once each.
   *
   * The panel keeps this in memory and asks again only when the set can have changed — never per page and never
   * per keystroke — so the whole book is scanned here rather than the ten rows on screen.
   */
  api['entries.tags'] = async (payload: unknown, exec: unknown) => tagsFor(await execFor(payload, exec))

  /**
   * Hold one answer until the book is written, or until the window closes with nothing to say.
   *
   * The panel keeps one of these open while it is on screen. A model writes through the tools, which this panel
   * never sees, and this is the host's way of telling it to look again the moment that happens -- no reload, no
   * fixed poll. `changed: false` is not a failure: it just means nothing moved in this window.
   */
  api['events.wait'] = async () => ({ changed: await waitForChange() })

  /**
   * A cheap fingerprint of the table, so an open panel can tell whether it needs to re-read without pulling
   * every row on every tick. `at` is the last write, `n` and `p` catch a delete or a proposal that an update
   * timestamp cannot show.
   */
  api['db.path'] = async (payload: unknown, exec: unknown) => {
    const body = asRecord(payload) ?? {}
    const target = await execFor(payload, exec)
    const workspace = await workspaceFor(payload, exec)
    // A `path` that is present but blank is not a switch back to the default: it is a caller asking what this
    // workspace reads. Reading that as a write answered `exists: true` for a file that was not there, and the
    // panel drew it as a working book. An empty field and no field now mean the same thing.
    const wanted = body.path
    const switching = typeof wanted === 'string' ? wanted.trim() !== '' : wanted !== undefined
    if (switching) {
      // Only the panel writes here, and it writes the path its own workspace is showing.
      const written = setDatabasePath(target, String(wanted ?? ''))
      // A path with no book is a question, not a failure: the answer names the file that would be made, and the
      // panel asks before anything is written. Reporting it as an error made the panel match on a message, and
      // the 新建 it then offered made the default book instead of the one the reader typed.
      if ('missing' in written) {
        return {
          dbPath: written.missing,
          dbPathInWorkspace: relative(workspace, written.missing).split(sep).join('/'),
          exists: false,
        }
      }
      return {
        ...written,
        dbPathInWorkspace: relative(workspace, written.dbPath).split(sep).join('/'),
        exists: true,
      }
    }
    return {
      dbPath: databaseFile(target),
      dbPathInWorkspace: relative(workspace, databaseFile(target)).split(sep).join('/'),
      exists: existsSync(databaseFile(target)),
    }
  }

  api['entries.add'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const error = capped(typeof body.error === 'string' ? body.error.trim() : '', '原始错误')
    const cause = capped(typeof body.cause === 'string' ? body.cause.trim() : '', '根因')
    const solution = Array.isArray(body.solution)
      ? body.solution.map((s: unknown) => capped(String(s).trim(), '解决方案')).filter(Boolean)
      : []
    if (!error) throw bad('error 不能为空')
    if (!cause) throw bad('根因不能为空')
    if (!solution.length) throw bad('至少写一步修复')
    const evidence = typeof body.evidence === 'string' && body.evidence.trim() ? body.evidence.trim() : null
    if (evidence !== null && evidence.length > MAX_EVIDENCE) throw bad(`依据最多 ${MAX_EVIDENCE} 字符`)
    // The label box is one text: one label per line. It wins over the pack word.
    const tags = typeof body.tags === 'string' && body.tags.trim() ? body.tags.trim() : undefined
    if (tags !== undefined && tags.length > MAX_TAGS) throw bad(`标签最多 ${MAX_TAGS} 字符`)
    return addFor(target, {
      error,
      cause,
      solution,
      ...(tags === undefined ? {} : { tags }),
      evidence,
    })
  }

  api['entries.update'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const id = Number(body.id)
    if (!Number.isInteger(id)) throw bad('缺少条目编号')
    const patch: {
      error?: string
      cause?: string
      solution?: string[]
      tags?: string
      evidence?: string | null
    } = {}
    if (typeof body.error === 'string') patch.error = capped(body.error, '原始错误')
    if (typeof body.cause === 'string') patch.cause = capped(body.cause, '根因')
    if (Array.isArray(body.solution))
      patch.solution = body.solution.map((s: unknown) => capped(String(s).trim(), '解决方案')).filter(Boolean)
    // Labels are one text: a version is a line inside `tags`, not a field of its own.
    if (typeof body.tags === 'string') {
      const tags = body.tags.trim()
      if (tags.length > MAX_TAGS) throw bad(`标签最多 ${MAX_TAGS} 字符`)
      patch.tags = tags
    }
    if (body.evidence !== undefined) {
      if (body.evidence !== null && typeof body.evidence !== 'string') throw bad('依据必须是文本')
      const evidence = body.evidence === null ? '' : body.evidence.trim()
      if (evidence.length > MAX_EVIDENCE) throw bad(`依据最多 ${MAX_EVIDENCE} 字符`)
      patch.evidence = evidence || null
    }
    const result = updateFor(target, id, patch)
    if (!result.ok) throw bad(result.error)
    return { id, updated: true }
  }

  /**
   * Write waiting rows into the book: one row by `id`, or a whole page by `ids`, in one transaction.
   *
   * The panel's 保存 sends the batch at once. One row per request meant one transaction, one journal and one
   * flush each -- ten rows cost about as much disk work as ten separate edits, and the batch is exactly the
   * case where that shows.
   */
  api['entries.confirm'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const ids = Array.isArray(body.ids)
      ? body.ids.map((value: unknown) => Number(value)).filter((value: number) => Number.isInteger(value))
      : []
    if (ids.length === 0) {
      const id = Number(body.id)
      if (!Number.isInteger(id)) throw bad('缺少条目编号')
      ids.push(id)
    }
    const result = confirmFor(target, ids)
    return result
  }

  /**
   * Drop rows a person ticked: one by `id`, or a whole batch by `ids` in one transaction.
   *
   * The panel's 删除 sends the batch at once. One request per row meant one transaction and one journal
   * flush each; ten ticked rows cost as much disk work as ten separate edits and ten round trips.
   */
  api['entries.discard'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const ids = Array.isArray(body.ids)
      ? body.ids.map((value: unknown) => Number(value)).filter((value: number) => Number.isInteger(value))
      : []
    if (ids.length === 0) {
      const id = Number(body.id)
      if (!Number.isInteger(id)) throw bad('缺少条目编号')
      ids.push(id)
    }
    const mode = body.mode === 'reject' ? 'reject' : 'delete'
    return { ids, mode, ...discardFor(target, ids, mode) }
  }

  /** Withdrawn answers, so "取消确认" is reversible instead of a quiet delete. */
  api['entries.retired'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const limit = Math.max(1, Math.min(200, Math.floor(Number(body.limit) || 20)))
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0))
    return retiredFor(target, limit, offset)
  }

  api['entries.retired.restore'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) throw bad('缺少条目编号')
    const result = restoreRetiredFor(target, id)
    if (!result.ok) throw new FaultbookError('bad-request', result.error)
    return { restored: true }
  }

  /**
   * Delete one withdrawn answer for good.
   *
   * This is the one irreversible write in the panel, so it is allowed only on rows already in the recycle bin:
   * a live id is refused by name rather than deleted, and an id that no longer exists says so instead of quietly
   * answering `{ purged: false }`.
   */
  api['entries.retired.purge'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) throw bad('缺少条目编号')
    const result = purgeRetiredFor(target, id)
    if (!result.purged) throw new FaultbookError('bad-request', result.error)
    return { purged: true }
  }

  api['entries.bulkRetire'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const ids = Array.isArray(body.ids)
      ? body.ids
          .map((id: unknown) => Number(id))
          .filter((id: number) => Number.isInteger(id) && id > 0)
          .slice(0, MAX_BATCH)
      : []
    if (ids.length === 0) throw bad('缺少要取消确认的条目')
    return bulkRetireFor(target, ids)
  }

  /**
   * The answer the model would get, without teaching the miss list.
   *
   * The panel needs a way to check the book against a real log line: it is how a reader sees that a number
   * inside a sentence is found, or what a near miss looks like. A trial run is a read, not a fault, so it
   * records nothing.
   */
  api['entries.trial'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const text = String(body.text ?? '').trim()
    if (text.length > MAX_LOOKUP_TEXT) throw bad(`问法最多 ${MAX_LOOKUP_TEXT} 字符`)
    if (text === '') return { result: null }
    return { result: trialFor(target, text) }
  }

  /**
   * Commit the book as one version in its own git history.
   *
   * A copy of the file is a fallback, not a version: this records only the book's source tables, one commit per
   * call, so an edit can be read back as a diff. The note is the sentence the reader typed to name this version;
   * an empty one is not a note at all, so the script writes its bare message. The format and the git calls live
   * in `scripts/history.ts`; the script runs with the database path this host is reading, never its own default.
   */
  api['history.snap'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const note = String(asRecord(payload)?.note ?? '').trim()
    return snapHistoryFor(target, note)
  }

  /** The saved versions, newest first: the panel's list, and the source of the hash a restore names. */
  api['history.log'] = async (payload: unknown, exec: unknown) => historyLogFor(await execFor(payload, exec))

  /**
   * What the next commit would say, and whether anything changed.
   *
   * The panel uses both halves for one decision each: 生成 fills the field from `note`, `changed` decides whether 提交
   * can be pressed. They come from one faults diff in the script, so the two can never disagree.
   */
  api['history.suggest'] = async (payload: unknown, exec: unknown) => suggestHistoryFor(await execFor(payload, exec))

  /**
   * Put one saved version back into the live table.
   *
   * The write happens in the script's own process, which copies the current file aside first and checks the
   * schema before deleting anything; a version from another schema comes back as an error, not a half-written
   * book.
   */
  api['history.restore'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    return restoreHistoryFor(target, String(body.rev ?? ''))
  }

  /**
   * Put rows back after a delete, using the cards the panel kept.
   *
   * The ids are new: a row is identified by its wording, and saving it again merges into a row that still has
   * that wording. Hit history travels with the card, so undo does not reset how often it answered.
   */
  api['entries.restore'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const allCards = Array.isArray(body.cards) ? body.cards : []
    try {
      return restoreCardsFor(target, allCards)
    } catch (error) {
      throw bad(String((error as Error)?.message ?? error))
    }
  }

  /**
   * Open the folder that holds the book, bringing an already-open window forward.
   *
   * Nothing is written: the reader picks the `.db` wherever it lives, so there is no carry-away copy to make.
   */
  /**
   * Open the book's folder, selecting the book itself when the host's desktop service can do that.
   *
   * `desktopFiles.open({ path, action: 'reveal' })` is the same host service the file tree's 在文件管理器中显示
   * uses, so the window and its foregrounding belong to the desktop. A host with no such service (or one that
   * cannot open files, such as a browser-only host) keeps the plugin's own explorer fallback.
   */
  api['db.openFolder'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const desktop =
      ctx === undefined
        ? undefined
        : hostService<{
            canOpen?: () => boolean
            open?: (request: { path: string; action: 'reveal' }, signal: AbortSignal) => Promise<unknown>
          }>(ctx, 'desktopFiles')
    let revealFile: ((file: string) => Promise<void>) | undefined
    if (desktop !== undefined && typeof desktop.open === 'function') {
      let canOpen = true
      try {
        canOpen = desktop.canOpen?.() !== false
      } catch {
        canOpen = false
      }
      if (canOpen) {
        revealFile = async (file: string) => {
          await desktop.open?.({ path: file, action: 'reveal' }, new AbortController().signal)
        }
      }
    }
    return openFolderFor(target, revealFile === undefined ? undefined : folderOpsWith(revealFile))
  }

  /**
   * What merging another book would do, before anything is written.
   *
   * The panel takes the file's absolute path from the desktop shell's `pathFor(file)` (the browser's file
   * dialog itself gives no path); the source is opened read-only and only its live `faults` rows are read.
   * The counts come from the same write funnel the merge uses, run inside a transaction that is rolled back.
   */
  api['db.mergePreview'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    try {
      return mergePreviewFor(target, await sourcePathOf(payload))
    } catch (error) {
      throw bad(String((error as Error)?.message ?? error))
    }
  }

  /**
   * Merge another book's live entries into this one, keeping every entry's own confirmed state.
   *
   * Nothing from the source's telemetry comes along. No file copy is taken and no version is written here: the
   * panel commits the current book to its own history before calling this, and that version is the way back.
   */
  api['db.mergeFrom'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    try {
      return mergeFromFor(target, await sourcePathOf(payload))
    } catch (error) {
      throw bad(String((error as Error)?.message ?? error))
    }
  }

  /**
   * Whether unanswered questions are kept, and the list itself.
   *
   * A reader who does not want their errors stored turns it off here; clearing the list is its own call, so
   * reading never deletes anything. `missBroken` is the third state beside on and off: the switch says "keep
   * them", the last write says whether it could. Without it a panel shows an empty list either way, and the one
   * case that needs action -- recording is failing -- looks exactly like the one that does not.
   */
  api['settings.miss'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    // Writing goes to the book; reading answers from it, or with the default when there is no book yet.
    const enabled = typeof body.enabled === 'boolean' ? body.enabled === true : undefined
    return { ...missSwitchFor(target, enabled), missBroken: missLogFailureOf() !== null }
  }

  /**
   * The cold-start threshold and how warm this workspace's book is.
   *
   * An empty call reads; a call with `minEntries` writes. `0` turns the warning off, and an invalid value
   * falls back to the default. Coverage is counted only from local confirmed, non-retired rows.
   */
  api['settings.warmup'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    return warmupFor(target, body.minEntries)
  }

  /** The length at which a hit or a proposal says out loud that the entry is long. 0 turns the reminder off. */
  api['settings.longEntry'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    return longEntryFor(target, body.chars)
  }

  /** The most recent unanswered questions: the shopping list for the next entry. */
  api['entries.misses'] = async (payload: unknown, exec: unknown) => {
    const body = asRecord(payload) ?? {}
    const limit = Math.max(1, Math.min(200, Math.floor(Number(body.limit) || 20)))
    const offset = Math.max(0, Math.min(100000, Math.floor(Number(body.offset) || 0)))
    const target = await execFor(payload, exec)
    return {
      ...missSwitchFor(target),
      missBroken: missLogFailureOf() !== null,
      ...missesFor(target, limit, offset),
    }
  }

  /** Forget the list. */
  api['entries.miss.clear'] = async (payload: unknown, exec: unknown) => clearMissesFor(await execFor(payload, exec))

  /** Delete one question; a key that is already gone is not an error, so the panel can retry safely. */
  api['entries.miss.remove'] = async (payload: unknown, exec: unknown) => {
    const target = await execFor(payload, exec)
    const body = asRecord(payload) ?? {}
    const key = String(body.key ?? '').trim()
    if (key === '') throw new FaultbookError('bad-request', '缺少要删除的问法')
    return removeMissFor(target, key)
  }

  /**
   * Apply this build's seed packs over the table again. The panel asks before calling this: it rewrites
   * every row a pack carries, including anything a person corrected by hand in that same row.
   */

  // Only routes that actually wrote wake other open panels: read calls and no-op write calls stay quiet.
  for (const name of WRITE_METHODS) {
    const handler = api[name]
    if (!handler) throw new Error(`未知写路由: ${name}`)
    api[name] = async (payload: unknown, exec: unknown) => {
      const { value: result, wrote } = await trackDataWrites(() => handler(payload, exec))
      if (wrote || externalWrite(name, payload, result)) notifyBookChanged()
      return result
    }
  }

  return api
}

/** Writes that change the book without this connection running a tracked statement. */
function externalWrite(name: string, payload: unknown, result: unknown): boolean {
  const row = asRecord(result) ?? {}
  if (name === 'book.create') return row.created === true
  if (name === 'history.snap') return row.changed === true
  if (name === 'history.restore') return row.ok === true
  if (name === 'db.path') {
    const wanted = asRecord(payload)?.path
    return typeof wanted === 'string' && wanted.trim() !== '' && row.exists !== false
  }
  return false
}

function bad(message: string) {
  return new FaultbookError('bad-request', message)
}

/** The table's own limit, so the panel cannot store what the tool refuses to send. */
function capped(value: string, label: string): string {
  if (value.length > MAX_TEXT) throw bad(`${label}最多 ${MAX_TEXT} 字符`)
  return value
}

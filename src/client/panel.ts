import { colors } from './components.js'
import { LIVE } from '../domain/state.ts'
import { mountStatus, subscribeMount, switchMount } from './mount.js'
import { mountDetail, mountSwitchTitle } from './mount-view.js'
import { ACTION_PREFIX, notices } from './notice.js'
import { filterScopeOf, parseFilter, type FilterScope } from '../domain/filter.ts'
import { rpc } from './rpc.js'
import {
  callAdd,
  callBulkRetire,
  callConfirm,
  callDiscard,
  callList,
  callMissClear,
  callMissRemove,
  callRestore,
  callBookWait,
  callTags,
  callTrial,
  callUpdate,
} from './client-api.js'
import { setPrefs } from './prefs.js'
import { styles } from './style.js'
import { messageOf } from '../domain/error.ts'
import { TrialResult, type Trial } from './features/trial.js'
import { loadMisses, type Miss } from './features/misses.js'
import type { HostCtx } from './mount.js'
import { MissSection, type MissSectionProps } from './features/miss-section.js'
import { useVersions } from './features/version.js'
import { useSettings } from './features/settings-state.js'
import { dataCard } from './features/settings.js'
import { desktopBridge } from './desktop-bridge.ts'
import { DbPathSection } from './features/db-path-section.js'
import { useBookFiles } from './features/book-files.js'
import { SettingsLauncher, type SettingsLauncherProps } from './features/settings-launcher.js'
import { EntryForm } from './features/entry-form.js'
import { emptyForm, formForMiss } from './features/entry-form-state.js'
import type { EntryFields, EntryFormProps, EntryFormState } from './features/entry-form-state.js'
import { ListToolbar, type ListToolbarProps } from './features/list-toolbar.js'
import { ListHeader, type ListHeaderProps } from './features/list-header.js'
import { ListSelection, type ListSelectionProps } from './features/list-selection.js'
import { ListBody, type ListBodyProps } from './features/list-body.js'
import {
  beginEdit,
  entrySlot,
  missSlot,
  ONE_EDITOR_MESSAGE,
  type EditorSlot,
  blockedByDeletion,
} from './features/edit-guard.js'
import { WorkspaceRow, type WorkspaceRowProps } from './features/workspace-row.js'
import { Masthead, type MastheadProps } from './features/masthead.js'
import { AdvancedSection } from './features/advanced-section.js'
import { VersionSection } from './features/version-section.js'
import { dataBlockHeader } from './features/data-block.js'
import { RetiredSection } from './features/retired-section.js'
import { useRetired } from './features/retired.js'
import { fetchCards, scopeOf, useCardCache, usePrefs } from './panel-shared.js'
import type { Call, Card, DomEvent, Entry, ScopeProps } from './panel-shared.js'
import { usePagedList } from './paged.js'
import { Pending } from './pending.js'
import { betterBuild, watchReturnToPanel } from './panel-runtime.js'

const { createElement: h, useCallback, useEffect, useRef, useState } = require('react')

/** The miss list pages like the fault list: one page at a time, the gutter number continuing across pages. */
const MISS_PAGE = 8

/** The message from anything a host call rejects with. */
const msg = messageOf

export function Panel(props: ScopeProps & { ctx?: HostCtx }) {
  const scope = scopeOf(props)
  const ctx = props && props.ctx
  /** The desktop shell's bridges; a browser tab has none of them. */
  const desktop = desktopBridge()
  // Which sidebar carries this panel. mount.ts owns the registration; the switch below only asks for a
  // move and shows what happened, including a refusal that leaves the request unchanged.
  const [mount, setMount] = useState(() => mountStatus())
  const prefs = usePrefs()
  const [showSettings, setShowSettings] = useState(false)
  /** The gear that opens the settings sheet: its own press toggles the sheet instead of closing it. */
  const gearRef = useRef(null)
  /** This panel's root node: what the switch's banner centers over. */
  const panelRef = useRef(null)
  /** The one add/edit form, brought into view when a card asks to be edited. */
  const formRef = useRef(null as { scrollIntoView?: (options?: { block?: string; behavior?: string }) => void } | null)
  /** The filter box, so `/` can put the cursor there without a mouse. */
  const filterRef = useRef(null as { focus?: () => void } | null)
  /** This panel instance's token for the shared notice store; see `notices.own`. */
  const owner = useRef({}).current
  useEffect(() => subscribeMount(() => setMount(mountStatus())), [])
  useEffect(() => {
    notices.own(owner)
  }, [owner])
  // A model writes through the tools, not through this panel, and the host pushes nothing back: a proposal filed
  // while the reader was in the chat left the queue stale until they pressed refresh. Coming back to the panel is
  // the moment the change becomes theirs to act on, so the queue and the list re-read then. Editing is left alone
  // -- a re-read must not close a form someone is typing in.
  useEffect(() => watchReturnToPanel(() => setRefreshSeq((n: number) => n + 1)), [])
  // The banner follows this column rather than the middle of the window. Re-sync after every render (setAnchor
  // is a no-op when the node is unchanged) so a remount or replaced root never leaves the store pointing at a
  // detached node. `release` on unmount clears it, guarded by ownership.
  useEffect(() => {
    if (panelRef.current) notices.setAnchor(panelRef.current)
  })
  useEffect(
    () => () => {
      notices.release(owner)
    },
    [owner],
  )
  const pickMount = (mode: string) => {
    const result = switchMount(ctx, mode as 'native' | 'better')
    // A refusal says why in the banner — the one surface this panel reports through — and that banner
    // fades on its own, because a refusal needs no action.
    if (!result.ok) notices.say({ text: result.reason, tone: 'warning' })
    setMount(mountStatus())
  }
  /**
   * Ask before moving the panel, or answer why the pick cannot be honoured.
   *
   * The question goes to the shell's banner, which is where this panel already reports. A standing
   * question there is dismissed by a click outside it, so cancelling needs no button of its own; a host
   * this deployment cannot provide is answered by the banner too, and that one fades by itself.
   * @param next - the host the user picked.
   */
  const askMount = (next: string) => {
    if (next === mount.effective) return
    if (!(next === 'native' ? mount.nativeReady : mount.betterReady)) {
      // Refused now rather than after the click: the reason belongs to the moment the user asked, and the
      // switch produces that sentence itself, in one place.
      pickMount(next)
      return
    }
    notices.say(
      {
        text: mountSwitchTitle(next, betterBuild(ctx)),
        action: { prefix: ACTION_PREFIX, label: '切换' },
        persist: true,
      },
      () => {
        setShowSettings(false)
        pickMount(next)
      },
    )
  }
  // The session's own folder arrives in the scope: the native body resolves it from the host's Workspace
  // registry, and dsh-better-sidebar hands its own session root down the same way. Nothing is kept on the side:
  // an empty field the panel cannot fill is the truth, while a remembered path could only look like an answer.
  const [ws, setWs] = useState(() => scope.workspace)
  // Whether the reader typed the folder themselves: a folder they typed is theirs and is never cleared.
  const typed = useRef(false)
  // The shell hands the session's cwd down late (it is optional and rides with the session summary), so
  // a first render usually has nothing. Adopt it whenever it shows up, like the sibling panel
  // does: `setWs((prev) => prev || cwd)` never overwrites a path the user typed.
  useEffect(() => {
    if (!scope.workspace) return
    setWs((prev: string) => prev || scope.workspace)
  }, [scope.workspace])
  // The host knows this session's cwd for certain — it is the same row the shell reads. Ask it once on
  // mount so the field fills itself, and ask again whenever the session changes or the body is remounted.
  /**
   * Read this session's folder and its book back once, when the session is first shown.
   *
   * The mount has to be part of the condition: a panel the shell keeps mounted across a restart keeps every
   * piece of state it had, and re-reading only when the session changes left it showing the first session's
   * folder until 刷新. The mount module publishes nothing when the body remounts, so the cleanup bumps a counter:
   * its next run is the next time this body was shown.
   *
   * What it answers goes into `ws` alone, not into the panel's state: `ws` is in `call`'s dependencies, so the
   * list and the waiting list re-read through a call that already carries it, in that order. Writing a list
   * input directly from here would put a read on the old workspace first and on the new one second.
   */
  const [, setMountedAt] = useState(0)
  useEffect(() => {
    let stopped = false
    // Asked for this session's own folder, never for the remembered one: asking with the old path is what
    // made a panel opened in a new session keep reading the previous one's book and answer the same path back.
    // An empty ask is still an ask: nothing in the session row yet, the host names the folder from the session
    // id, or says it cannot place this session -- and then the field says so instead of keeping an old path.
    const asked = scope.workspace
    rpc('entries.workspace', { ...scope, workspace: asked })
      .then((value) => {
        if (stopped) return
        const found = value && typeof value.workspace === 'string' ? value.workspace : ''
        // The host answers this session's own folder, and the field follows it: the order the host resolves in
        // puts a live session first and the folder this panel sent last, so whatever it answers is the one to
        // show -- even when the panel was showing something else a moment ago.
        if (found) setWs(found)
        // 输入框里放绝对路径：框里填的就是真实位置，不带相对工作区的换算，读起来不用再想一层
        const shown = value && typeof value.dbPath === 'string' ? value.dbPath : ''
        const elseShown = value && typeof value.dbPathInWorkspace === 'string' ? value.dbPathInWorkspace : ''
        files.showPath(shown || elseShown)
        // The field belongs to the hook, and the hook is seeded once: the path this answer named is asked for
        // again from the host rather than kept as whatever a previous mount had left in the field.
        void reloadDbPath.current()
      })
      .catch(() => {
        // Nothing to fill the field with: say this session's folder is not known rather than leave a path of
        // unknown origin standing in it. A folder the reader typed is theirs, so it is never cleared.
        // Asked and unanswered is not a failure: a session the host has no record of yet, a detached one whose
        // header has not been read, or a panel mounted before the session exists. The field stays empty and the
        // reader types a folder if they want one; a red banner here only said so louder.
        if (stopped || typed.current) return
        setWs('')
      })
    return () => {
      stopped = true
      // The body was taken down: the next run of this effect is a remount and reads the row again.
      setMountedAt((n: number) => n + 1)
    }
    // Once per session shown: neither per keystroke nor on every render.
  }, [scope.sessionId, scope.workspace])
  const call: Call = useCallback(
    (method: string, body?: Record<string, unknown>) =>
      rpc(method, {
        ...scope,
        workspace: scope.workspace || ws,
        ...(body || {}),
      }),
    [scope.workspace, scope.sessionId, ws],
  )
  const { missOn, setMissOn, missBroken, warmup, setWarmup, longEntry, setLongEntry } = useSettings(call, showSettings)
  /** The two secondary sections open on their own; both can be open at once. */
  const [dataOpen, setDataOpen] = useState(false)
  const advancedRef = useRef(null)

  /** The filter the list is showing, and the text being typed into the box. They differ until 筛选 is pressed. */
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState('')
  /**
   * The field the box looks in, as the toolbar's 查找范围 dropdown sets it. It is a view choice like the order:
   * it narrows where the word is looked for, not which rows the book holds.
   */
  const [filterScope, setFilterScope] = useState('all' as FilterScope)
  /**
   * The order the fault list is read in. It starts at the order the list always had, so nothing moves until a
   * reader asks; the waiting list is not offered one -- a queue is read by age.
   */
  const [sort, setSort] = useState('newest' as 'newest' | 'updated' | 'hits')
  // One box, one range, and both halves of the panel read it: see `filter.ts`. The narrowing itself runs on
  // the host, because the list carries no solution for the browser to match against; this side only says what
  // to look for and where.
  const parsed = parseFilter(filter)
  const query = { text: parsed.text, tags: parsed.tags, scope: filterScope, sort }
  const filtering = query.text !== '' || query.tags.length > 0
  /** Bumped by the refresh button: the pending section below owns its own list and re-reads on each bump. */
  const [refreshSeq, setRefreshSeq] = useState(0)
  /** How many rows a page holds; it is a reading habit, set in the sheet, so it rides with the other prefs. */
  const pageSize = prefs.pageSize
  /** The trial box: the answer the model would get, so a reader can check the book against a real log line. */
  const [trial, setTrial] = useState(null as Trial | null)
  const [trialBusy, setTrialBusy] = useState(false)
  const runTrial = async () => {
    const text = draft.trim()
    if (text === '') return
    setTrialBusy(true)
    try {
      const value = await callTrial(call, text)
      setTrial(value && value.result ? value.result : null)
    } catch (e) {
      setError(msg(e))
    } finally {
      setTrialBusy(false)
    }
  }
  /** Apply the typed text to the list: typing alone no longer changes what is on screen. */
  const applyFilter = () => {
    setFilter(draft)
    setOpenList(true)
    setTrial(null)
    setPage(0)
  }
  // Restoring a withdrawn row brings it back into this list, so the owner has to re-read it. The hook is
  // created before the card cache exists, so the call goes through a ref that is set right after the cache.
  const afterRestore = useRef((() => {}) as (id: number) => void)
  // Deleting for good drops the row and its hit records: the list and every counter have to be re-read, and the
  // card cache still holds a row that no longer exists.
  const retired = useRetired(
    dataOpen,
    call,
    (id) => afterRestore.current(id),
    () => {
      clearCards()
      setRefreshSeq((n: number) => n + 1)
      void reload()
    },
  )
  /** Leaving a surface is the same as cancelling its two-click actions. */
  const resetArmed = () => {
    setClearMissArmed(false)
    resetVersionConfirmations()
    retired.disarm()
  }
  // Typed, and started from `emptyForm`: a hand-written object here is how one entry point ended up without
  // `tags`, which crashed the form the first time it was opened from the miss list. `require('react')` answers
  // `any`, so the tuple is spelled out — that is what turns a missing field into a compile error, not a crash.
  const [form, setForm] = useState(emptyForm) as [EntryFormState, (next: EntryFormState) => void]
  /** A error already seen once; the second save is the explicit “still add it”. */
  const [addDup, setAddDup] = useState('')
  const [adding, setAdding] = useState(false)
  /** Questions the book could not answer; the shopping list for the next entry. */
  const [misses, setMisses] = useState([] as Miss[])
  /** The miss table is capped at 200 rows and read one page at a time, like the fault list. */
  const [missTotal, setMissTotal] = useState(0)
  const [missPage, setMissPage] = useState(0)
  const missPages = Math.max(1, Math.ceil(missTotal / MISS_PAGE))
  /** Whether the strip is open. Until the reader touches it, an empty strip stays folded. */
  const [showMisses, setShowMisses] = useState(null as boolean | null)
  const missOpen = showMisses ?? missTotal > 0
  /** Read one page; a page the host no longer holds falls back to the last one instead of reading empty. */
  const loadMissPage = useCallback(
    async (page: number): Promise<void> => {
      try {
        const result = await loadMisses(call, MISS_PAGE, page * MISS_PAGE)
        const last = Math.max(0, Math.ceil(result.total / MISS_PAGE) - 1)
        const current = Math.min(Math.max(0, page), last)
        const settled = current === page ? result : await loadMisses(call, MISS_PAGE, current * MISS_PAGE)
        setMisses(settled.rows)
        setMissTotal(settled.total)
        setMissPage(current)
      } catch {
        /* an older host has no miss list; the heading alone still tells the story */
      }
    },
    [call],
  )
  const loadMissAll = useCallback(async (): Promise<void> => {
    await loadMissPage(missPage)
  }, [loadMissPage, missPage])
  /** The miss strip's clear-all is two clicks, like every other destructive action. */
  const [clearMissArmed, setClearMissArmed] = useState(false)
  useEffect(() => {
    if (!clearMissArmed) return undefined
    const timer = setTimeout(() => setClearMissArmed(false), 5000)
    return () => clearTimeout(timer)
  }, [clearMissArmed])

  // One paged list, the same hook the waiting half uses: the ask, the debounce, the page reset and the
  // "follow the page the host clamped to" rule live in `paged.ts` once instead of in both halves.
  const list = usePagedList({
    call,
    query,
    state: LIVE,
    pageSize,
    // Said as a condition and one action: the folder normally arrives from the session, so an empty one means it
    // could not be determined -- not that the reader forgot. No clause explains why it is needed; that belongs in
    // the field's own hint, and a second sentence here reads as an error report.
    guard: () => (scope.workspace || ws ? null : '工作区未确定：请填写本会话所在的目录'),
    onLoaded: () => {
      // The unanswered questions travel with the list: they change exactly when a lookup happens, which is
      // also when a reader comes back to this panel.
      void loadMissAll()
    },
  })
  /**
   * The labels the whole book uses, kept in memory.
   *
   * The page on screen is not the book: a label used only on page nine is exactly the one a reader would
   * otherwise spell a second way, so the chips come from one scan of the live rows. That scan is paid again only
   * when the set can have changed — the first mount, a save, an import or another database — never on a page turn
   * and never on a keystroke.
   */
  const [bookTags, setBookTags] = useState([] as string[])
  const loadTags = useCallback(async () => {
    try {
      setBookTags(await callTags(call))
    } catch {
      // A host older than this build has no `entries.tags`: fall back to the labels of the page at hand.
      setBookTags([])
    }
  }, [call])
  useEffect(() => {
    void loadTags()
  }, [loadTags])
  const entries: Entry[] = list.rows
  /** Labels the book already uses: typing them by hand was how (`平台`) came out as three spellings. */
  const tagHints =
    bookTags.length > 0
      ? bookTags
      : (() => {
          // The fallback for a host without the endpoint: this page's labels, as the panel used to read them.
          // The loop already covers the first line, so there is no separate "classification" to add back.
          const seen = new Set<string>()
          for (const row of entries) {
            for (const line of String(row.tags ?? '').split(/\r?\n/)) {
              const label = line.trim()
              if (label !== '') seen.add(label)
            }
          }
          return [...seen]
        })()
  const total = list.total
  const all = list.all
  const page = list.page
  const pages = list.pages
  const setPage = list.setPage
  const reload = list.reload
  const error = list.error
  const setError = list.setError
  // The book's own path, read by `useBookFiles` because only it owns the field, and re-read here whenever the
  // workspace the panel reads by changes: the reader is shown the book the host answers, never the one a
  // previous mount left behind. A ref, because the effect that calls it sits above the hook that defines it.
  //
  // It has to be filled on every render, not once: an unwritten ref is the empty function below, so the mount-time
  // read became a no-op and `missing` stayed false for a workspace whose book had never been made -- no red line,
  // no 新建, and the empty panel read as a book that lost its rows.
  const reloadDbPath = useRef((() => Promise.resolve()) as () => Promise<void>)

  // Which file this workspace reads, and merging another book into it: one subject, one hook.
  const files = useBookFiles(call, setError, async () => {
    // Another book entirely: nothing cached from the old one applies, and its labels are another set.
    clearCards()
    await reload()
    void loadTags()
  })
  reloadDbPath.current = files.reloadDbPath
  // A desktop restart keeps this panel mounted: state survives, the session's workspace may not. The path
  // row is therefore re-read whenever the workspace the panel reads by changes, and only then -- 刷新 and a
  // switch of the book are the other two reads, handled where they happen.
  const pathWs = useRef('')
  if (pathWs.current !== ws) {
    pathWs.current = ws
    void reloadDbPath.current()
  }
  const {
    versions,
    open: versionsOpen,
    setOpen: setVersionsOpen,
    selectedRev: versionSelectedRev,
    select: selectVersion,
    restorePick: versionRestorePick,
    snapBusy: versionSnapBusy,
    restoreBusy: versionRestoreBusy,
    branch: versionBranch,
    note: versionNote,
    setNote: setVersionNote,
    suggested: versionSuggested,
    changed: versionChanged,
    load: loadVersions,
    snap: snapVersion,
    restore: restoreVersion,
    resetConfirmations: resetVersionConfirmations,
  } = useVersions(call, setError, () => {
    // A restore rewrote the book: every cached row and every counter describes the old one.
    clearCards()
    setRefreshSeq((n: number) => n + 1)
    void reload()
  })
  const shown = entries
  const pageCount = pages
  // The host clamps the page it was asked for, and reports where it landed; `current` follows that answer.
  const current = page
  const listed: Entry[] = shown
  const { details, loadDetail, refreshCards, forgetCards, clearCards } = useCardCache(call, entries, setError)
  afterRestore.current = (id: number) => {
    void refreshCards([id]).then(() => reload())
  }

  /** Which rows show their solution. Closed by default: 23 expanded rows is a wall, not a list. */
  const [expanded, setExpanded] = useState(() => new Set<number>())
  /** The whole confirmed list folds away, so the pending half can have the panel to itself. */
  const [openList, setOpenList] = useState(true)
  /** Rows are read-only until the user asks to edit; ticking then is the deliberate step. */
  const [editing, setEditing] = useState(false)
  /** The row being edited, if any. The editor itself is the shared form above the list. */
  const [editingId, setEditingId] = useState(null as number | null)
  /** The question being answered, if any: the same editor, hung under its own row in the miss list. */
  const [missEditKey, setMissEditKey] = useState(null as string | null)
  /** Which one editor is open, in the form the guard reads: a row, a question, or neither. */
  const openSlot: EditorSlot | null =
    editingId !== null ? entrySlot(editingId) : missEditKey !== null ? missSlot(missEditKey) : null
  /** The form as it opened: a difference means unsaved work is on screen. */
  const [formStart, setFormStart] = useState('')
  /** Folded to its title line. Opening an editor always starts unfolded; folding is the reader's choice. */
  const [formCollapsed, setFormCollapsed] = useState(false)
  /**
   * Whether the open editor was started from a row in the waiting list.
   *
   * The queue and the fault list open the same form, and the two saves mean different things: a confirmed
   * row is edited, a waiting one is written in. The queue marks the row it hands over, so the save knows
   * which of the two it is answering.
   */
  const [waitingRow, setWaitingRow] = useState(false)
  const startEdit = (entry: Card, fromWaiting = false) => {
    // One editor at a time, across all three ways in: the row's block, the question's block and the empty add
    // form. A click meant for a second editor is answered rather than silently dropping what the first holds.
    if (adding) {
      notices.say({ text: ONE_EDITOR_MESSAGE, tone: 'warning' })
      return
    }
    // A waiting deletion names a line by its text. Editing could change that text and leave the request
    // pointing at nothing, so the row is read-only until that request is accepted or dropped.
    const blocked = blockedByDeletion(String((entry as { pendingDelete?: string }).pendingDelete ?? '') !== '')
    if (blocked !== null) {
      notices.say({ text: blocked, tone: 'warning' })
      return
    }
    const next = beginEdit(openSlot, entrySlot(entry.id))
    if (next.refusal !== undefined) {
      notices.say({ text: next.refusal, tone: 'warning' })
      return
    }
    if (editingId === entry.id) return
    setEditingId(entry.id)
    setWaitingRow(fromWaiting)
    setFormCollapsed(false)
    setForm({
      ...emptyForm(),
      error: entry.error,
      cause: entry.cause ?? '',
      solution: (entry.solution ?? []).slice(),
      // The box starts from the stored text: labels live here and nowhere else, so a row that carries none
      // opens an empty box rather than a recomposed second copy.
      tags: entry.tags ?? '',
      evidence: entry.evidence ?? '',
    })
    setFormStart(
      JSON.stringify({
        error: entry.error,
        cause: entry.cause ?? '',
        solution: (entry.solution ?? []).slice(),
        tags: entry.tags ?? '',
        evidence: entry.evidence ?? '',
      }),
    )
    // The editor is drawn where the click was -- inside this row's own card -- so there is nothing to scroll to.
  }
  /**
   * Write this one row now: the edit form's primary action, no second click on 保存.
   *
   * A row opened from the waiting list is written in as well. Saving its answer is the decision that answer
   * was waiting for; leaving it in the queue made the reader confirm a row they had just finished writing.
   * The host still decides whether it may go in (an answer needs solution and a label), and a refusal keeps the
   * row waiting with its reason on the form instead of dropping the edit on the floor.
   */
  const saveEditNow = async (fields: EntryFields) => {
    if (editingId === null) return
    const id = editingId
    try {
      await callUpdate(call, {
        id,
        error: fields.error,
        cause: fields.cause,
        solution: fields.solution,
        tags: fields.tags,
        evidence: fields.evidence,
      })
      if (waitingRow) {
        const result = await callConfirm(call, [id])
        if ((result?.skipped ?? []).length > 0) {
          setError('未保存：缺解决方案或标签')
          await reload()
          await refreshCards([id])
          setRefreshSeq((n: number) => n + 1)
          return
        }
        setEditingId(null)
        await reload()
        await refreshCards([id])
        setRefreshSeq((n: number) => n + 1)
        void loadTags()
        notices.say({ text: '已保存到手册' })
        return
      }
      setEditingId(null)
      await reload()
      await refreshCards([id])
      // The row may be a waiting one: the queue re-reads on this counter, and its cards are dropped so an
      // expanded row cannot keep the text that was just replaced.
      setRefreshSeq((n: number) => n + 1)
      // A save can introduce a label the book never held before: the chip row has to learn it.
      void loadTags()
      notices.say({ text: '已保存到手册' })
    } catch (e) {
      setError(msg(e))
    }
  }
  const [picked, setPicked] = useState(() => new Set<number>())
  /** Delete is two clicks: the first arms it, the second removes. A batch removal has no undo. */
  const [dropArmed, setDropArmed] = useState(false)
  const [bulkRetireArmed, setBulkRetireArmed] = useState(false)
  useEffect(() => {
    setDropArmed(false)
    setBulkRetireArmed(false)
  }, [picked])
  useEffect(() => {
    if (!dropArmed) return
    const timer = setTimeout(() => setDropArmed(false), 5000)
    return () => clearTimeout(timer)
  }, [dropArmed])
  useEffect(() => {
    if (!bulkRetireArmed) return
    const timer = setTimeout(() => setBulkRetireArmed(false), 5000)
    return () => clearTimeout(timer)
  }, [bulkRetireArmed])
  const leaveEdit = () => {
    setEditing(false)
    setEditingId(null)
    setWaitingRow(false)
    setPicked(new Set())
  }
  const togglePick = (id: number) =>
    setPicked((prev: Set<number>) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  /** The rows on this page, for the select-all control: a page is what the batch actions can reach. */
  const pageIds = listed.map((e) => Number(e.id))
  const allPicked = pageIds.length > 0 && pageIds.every((id: number) => picked.has(id))
  const togglePage = () =>
    setPicked((prev: Set<number>) => {
      const next = new Set(prev)
      if (allPicked) for (const id of pageIds) next.delete(id)
      else for (const id of pageIds) next.add(id)
      return next
    })
  const toggle = (id: number) => {
    const opening = !expanded.has(id)
    setExpanded((prev: Set<number>) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    // Opening a row is the moment its card is wanted, and the only moment it is: read it again each time, so
    // a write elsewhere cannot leave a stale card open.
    if (opening) void loadDetail(id)
  }

  /**
   * Turn an unanswered question into an entry.
   *
   * The add form opens with the wording already in the error: the reader still has to supply the cause and
   * the solution, which is the part only they know. Nothing is written until they press 保存.
   */
  /**
   * Start the entry form from one unanswered question.
   *
   * The wording goes into the raw-error field; saving writes a confirmed row and clears the question, so the
   * same sentence does not stay on the miss list. Cancelling leaves the miss row untouched.
   */
  const [missKey, setMissKey] = useState(null as string | null)
  /**
   * Answer one question with the panel's one editor, up in its fixed place above the list.
   *
   * The wording is pre-filled in the raw-error field; a save writes a confirmed row (`state: 1`) and clears the
   * question, because the form only saves once every field is filled. Cancelling writes nothing and leaves the
   * question as it was.
   */
  const editMiss = (miss: Miss) => {
    if (adding) {
      notices.say({ text: ONE_EDITOR_MESSAGE, tone: 'warning' })
      return
    }
    const key = String(miss.key)
    const next = beginEdit(openSlot, missSlot(key))
    if (next.refusal !== undefined) {
      notices.say({ text: next.refusal, tone: 'warning' })
      return
    }
    if (missEditKey === key) return
    // The wording is the one field a question brings; everything else is the empty form. Written as a spread of
    // `emptyForm` so a field added to the form cannot be forgotten here again (this is where `tags` went missing).
    const opened = formForMiss(miss)
    setForm(opened)
    setFormStart(JSON.stringify(opened))
    setMissKey(key)
    setMissEditKey(key)
    setFormCollapsed(false)
  }

  /** The add form, opened empty: nothing from the last edit or the last question is carried over. */
  const startAdd = useCallback(() => {
    if (openSlot !== null) {
      notices.say({ text: ONE_EDITOR_MESSAGE, tone: 'warning' })
      return
    }
    setForm(emptyForm())
    setMissKey(null)
    setAdding(true)
    setFormCollapsed(false)
  }, [openSlot])

  /** Forget the list of unanswered questions. */
  const clearMisses = useCallback(async () => {
    if (!clearMissArmed) {
      setClearMissArmed(true)
      notices.say({ text: `再次点击清空 ${missTotal} 条无结果查询`, tone: 'warning' })
      return
    }
    const cleared = missTotal
    try {
      await callMissClear(call)
      setClearMissArmed(false)
      await reload()
      notices.say({ text: `已清空 ${cleared} 条` })
    } catch (e) {
      setError(msg(e))
    }
  }, [call, clearMissArmed, missTotal, reload, setError])

  /** Delete one question from the miss table, leaving the rest of the list as it is. */
  const deleteMiss = useCallback(
    async (key: string) => {
      setClearMissArmed(false)
      try {
        await callMissRemove(call, key)
        await reload()
      } catch (e) {
        setError(msg(e))
      }
    },
    [call, reload, setError],
  )

  /**
   * Another book arrives as a whole database now (更多 rows), so the panel holds no card-file reader: one
   * import path, one place to look when it goes wrong.
   */

  /**
   * Open the book's folder in Explorer.
   *
   * The host raises a window that is already open instead of stacking another one, so a second press is cheap;
   * the button still answers on screen — it turns into 「已打开」 for a moment — because a press with no visible
   * reply is what made the reader press five times in the first place.
   */
  /**
   * Re-read both halves: the list this component owns, and the pending section through its counter.
   *
   * A refresh often changes nothing on screen -- that is the point of pressing it -- so the press lights the
   * button, the glyph turns once, and the banner says it happened, which is how this panel reports every other
   * transient outcome.
   */
  const [refreshing, setRefreshing] = useState(false)
  const refreshAll = async () => {
    if (refreshing) return
    setRefreshing(true)
    // Refresh means the data, not just the names: drop the card cache so every expanded row re-reads. It is
    // the strongest action in the panel and must not be weaker than a write's own follow-up.
    clearCards()
    setRefreshSeq((n: number) => n + 1)
    // The path is part of what is shown, so it is re-read too: another session can have switched the book.
    const [ok] = await Promise.all([reload(), files.reloadDbPath()])
    // The unanswered questions belong to the book as well; a page load only follows the list.
    await loadMissAll()
    // The banner carries the outcome, so a failure no longer needs the reader to go looking for it.
    notices.say(ok ? { text: '列表已刷新' } : { text: '刷新失败', tone: 'warning' })
    setRefreshing(false)
  }

  /**
   * Re-read the lists when the host says the book was written.
   *
   * The host only wakes us on a real write, so a wake is already the answer to "did anything change": re-read
   * the lists that can have moved without asking a revision counter first.
   */
  const refreshFromHost = useCallback(async () => {
    // A hidden tab has nobody reading it: the next focus re-reads anyway.
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    try {
      clearCards()
      setRefreshSeq((n: number) => n + 1)
      await Promise.all([reload(), loadMissAll()])
    } catch {
      /* a read that fails on its own is not a banner: the reader did not ask for this */
    }
  }, [reload, clearCards, loadMissAll])

  /**
   * Keep one request open on the host, and re-read when it says the book moved.
   *
   * This is the host telling the panel, not the panel asking: a tool's write wakes the wait immediately, so a
   * proposal filed from the chat shows up as the turn's tool call finishes. A window that closes with `false` is
   * just "nothing yet" and re-opens at once; a failed call backs off, so a host that is restarting is not hammered.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    let stopped = false
    const loop = async () => {
      while (!stopped) {
        // A hidden tab has nobody reading it, and burning a held request on it buys nothing.
        if (document.visibilityState !== 'visible') {
          await new Promise((resolve) => window.setTimeout(resolve, 1000))
          continue
        }
        try {
          if (await callBookWait(call)) await refreshFromHost()
        } catch {
          // The host may be restarting: wait a moment, then hold a new request.
          if (stopped) return
          await new Promise((resolve) => window.setTimeout(resolve, 3000))
        }
      }
    }
    void loop()
    return () => {
      stopped = true
    }
  }, [call, refreshFromHost])

  // One path only: the held request above is the host telling the panel, and tools notify it on real writes.
  // A fixed tick would be a second way to learn the same thing, and DSH offers no plugin push channel to
  // narrow it further -- polling like this is what its own notes recommend.

  const add = async () => {
    try {
      const error = form.error.trim()
      // From the miss list the reader is already answering one known question: the near-duplicate question
      // would only ask them to press 保存 twice.
      if (missKey === null && error && addDup !== error) {
        const near = await callList(call, { q: error, pageSize: 5, state: LIVE })
        if (near.entries.length > 0) {
          setAddDup(error)
          const sample = near.entries
            .slice(0, 3)
            .map((entry: { id?: number; error?: string }) => `#${String(entry.id)} ${String(entry.error ?? '')}`)
            .join('；')
          setError(`已有相近结论：${sample}。如非重复，再次点击「保存」。`)
          return
        }
      }
      const result = await callAdd(call, {
        error: form.error,
        cause: form.cause,
        solution: form.solution.map((step: string) => step.trim()).filter(Boolean),
        tags: form.tags.replace(/\r\n/g, '\n').trim(),
        evidence: form.evidence.trim() || null,
      })
      setForm(emptyForm())
      setAdding(false)
      setMissEditKey(null)
      setAddDup('')
      const id = Number(result?.id)
      await reload()
      // A save that merged into an existing row changed that row's solution: re-read its card.
      if (Number.isInteger(id) && id > 0) await refreshCards([id])
      // A new row may bring a label the book did not use yet.
      void loadTags()
      if (missKey !== null) {
        // The question now has an answer in the fault list, so it leaves the miss list.
        await callMissRemove(call, missKey)
        setMissKey(null)
        await reload()
        notices.say({
          text: result?.merged
            ? `已合并到条目${Number.isInteger(id) ? ` #${id}` : ''}：故障原因与解决方案`
            : '已保存到已确认结论',
        })
        return
      }
      notices.say({
        text: result?.merged
          ? `已合并到条目${Number.isInteger(id) ? ` #${id}` : ''}：故障原因与解决方案`
          : '已新增一条',
      })
    } catch (e) {
      setError(msg(e))
    }
  }

  const dropPicked = async () => {
    const ids = [...picked]
    if (ids.length === 0) return
    // The first click only arms the removal: a batch delete is permanent and there is no undo behind it.
    if (!dropArmed) {
      setDropArmed(true)
      notices.say({ text: '再次点击确认删除', tone: 'warning' })
      return
    }
    // Keep the cards before they go: undo is a save of the same content, and it needs the solution, not just ids.
    const cards = await fetchCards(call, ids).catch(() => [])
    try {
      // One batch, one transaction: the host writes the whole selection in a single call.
      const result = await callDiscard(call, ids, 'delete')
      const kept = Array.isArray(result?.kept) ? result.kept.length : 0
      setPicked(new Set())
      setDropArmed(false)
      await reload()
      forgetCards(ids)
      const undo =
        cards.length > 0
          ? () => {
              void (async () => {
                let restored = 0
                // The host takes at most 100 cards per call; undo walks the whole selection instead of
                // quietly restoring the first page.
                for (let i = 0; i < cards.length; i += 100) {
                  const result = await callRestore(call, cards.slice(i, i + 100))
                  restored += Number(result?.restored) || 0
                }
                notices.say({ text: `已恢复 ${restored}/${cards.length} 条` })
                await reload()
                await refreshCards(ids)
              })().catch((e: unknown) => setError(msg(e)))
            }
          : undefined
      notices.say(
        {
          text: kept > 0 ? `已删除 ${ids.length - kept} 条；${kept} 条已不存在` : `已删除 ${ids.length} 条`,
          ...(kept > 0 ? { tone: 'warning' as const } : {}),
          ...(undo ? { action: { label: '撤销' } } : {}),
        },
        undo,
      )
    } catch (e) {
      setError(msg(e))
    }
  }

  /** Batch retire is two clicks: the first arms the whole selection, the second moves it to the retired list. */
  const retirePicked = async () => {
    const ids = [...picked]
    if (ids.length === 0) return
    if (!bulkRetireArmed) {
      setBulkRetireArmed(true)
      notices.say({ text: `再次点击确认，将 ${ids.length} 条移入回收站，仍可恢复`, tone: 'warning' })
      return
    }
    try {
      const result = await callBulkRetire(call, ids)
      setPicked(new Set())
      await reload()
      forgetCards(ids)
      // Two kinds of "stayed" and only one of them is worth a sentence: a waiting change is a row the user can
      // still act on, so it is named; a row that was already gone is not.
      const held = result.heldBackByPending?.length ?? 0
      notices.say({
        text:
          held > 0
            ? `已移入回收站 ${result.retired} 条；${held} 条仍有待确认的改动或删除，处理后再移入`
            : `已移入回收站 ${result.retired} 条`,
      })
    } catch (e) {
      setError(msg(e))
    }
  }

  return h(
    'div',
    {
      ref: panelRef,
      className: 'fb-panel',
      // The panel floats over whatever the shell paints behind it (a background image, a gradient), so it gets
      // a frosted sheet of its own: the text underneath stays a hint of colour and the list stays readable.
      // The colour is mixed from whatever the host's surface is, so it works on light and dark themes alike.
      style: {
        ...styles.wrap,
        paddingBottom: 2,
        background: 'color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 72%, transparent)',
        backdropFilter: 'blur(16px) saturate(140%)',
        WebkitBackdropFilter: 'blur(16px) saturate(140%)',
        borderRadius: 12,
      },
      // `/` jumps to the filter box, unless the cursor is already in a field. Escape closes an open row;
      // that is handled on the row itself so it only acts where the focus is.
      onKeyDown: (ev: DomEvent) => {
        const tag = String(ev?.target?.tagName ?? '').toUpperCase()
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev?.target?.isContentEditable
        if (ev.key === '/' && !typing) {
          if (ev.preventDefault) ev.preventDefault?.()
          if (filterRef.current) filterRef.current.focus()
        }
      },
    },
    // Hover, focus and pressed states cannot be expressed in inline styles; one scoped rule gives the rows and
    // the two toolbar actions a visible state without touching the theme.
    h(
      'style',
      { key: 'fb-row-style' },
      '.fb-row{transition:background-color .12s ease}' +
        '.fb-row:hover{background:color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 8%, transparent)}' +
        '.fb-row:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #4f6ef7);outline-offset:-2px;border-radius:6px}' +
        // 打开目录 never paints a ring: the host's global button:focus-visible ring outranks the row rule and
        // stays after a pointer press and a window round trip. Suppress it on this button alone; the two-second
        // cleared ring color still applies while the button is not focused.
        '.fb-open-dir:focus,.fb-open-dir:focus-visible{outline:none !important;box-shadow:none !important;' +
        'border-color:rgba(127,127,127,.45) !important;background:transparent !important}' +
        '.fb-btn{transition:background-color .08s ease, border-color .08s ease, color .08s ease, transform .08s ease}' +
        '.fb-btn:active{transform:translateY(1px) scale(.98);' +
        `background:${colors.accent} !important;` +
        `border-color:${colors.accent} !important;` +
        'color:#fff !important}' +
        // Every other button in the panel (copy, edit, merge) gets the same press movement. The toolbar's two
        // actions keep their blue fill; danger buttons stay red and only brighten.
        '.fb-panel button:active{transform:translateY(1px) scale(.98);filter:brightness(1.15)}' +
        // Floats and sheets hang over the rows; they take the frosted sheet too, so what is behind them stays a
        // hint instead of showing the list through the text.
        '.fb-panel [role="dialog"],.fb-panel [role="tooltip"]{backdrop-filter:blur(16px) saturate(140%)}' +
        // The commit field's focus ring cannot be expressed inline; one scoped rule keeps it subtle.
        '.fb-commit-field:focus{border-color:rgba(148,148,160,.8);box-shadow:0 0 0 1px rgba(148,148,160,.32);outline:none}' +
        // A textarea keeps its vertical resize, but not the browser's own grip: on a dark panel that pale striped
        // triangle reads as a stray control, and it is the one piece of a native widget that CSS can repaint.
        '.fb-resize::-webkit-resizer{background:transparent;border:none}' +
        // Text fields focus on the caret alone: no ring, no border, no shadow. The reader asked for exactly that
        // -- click an empty box and the cursor blinks in it. The cost is deliberate: Tab between fields has no
        // visible focus indicator (an empty box shows only the caret). Do not "fix" this back into a focus ring.
        '.fb-field:focus{outline:none}' +
        // A label box takes its width from its text alone, so it holds exactly the name it carries and the row
        // stretches with it as the name grows.
        '.fb-chip{field-sizing:content}' +
        // The step row's delete is an icon: quiet until the row is hovered, then the panel's existing danger red.
        // No transition, and no new colour -- the value is the token `styles.danger` already uses.
        `.fb-step-del:hover{color:${colors.danger}}`,
    ),
    // The header and the sheet its gear opens share one positioned box, so the sheet hangs from the row.
    h(
      'div',
      { style: { position: 'relative' } },
      h(Masthead, {
        refreshing,
        onRefresh: () => {
          void refreshAll()
        },
        settingsOpen: showSettings,
        onToggleSettings: () => {
          resetArmed()
          setDataOpen(false)
          setShowSettings((open: boolean) => !open)
        },
        gearRef,
      } satisfies MastheadProps),
      h(SettingsLauncher, {
        show: showSettings,
        onClose: () => setShowSettings(false),
        gearRef,
        mount,
        mountDetail,
        prefs,
        call,
        warmup,
        longEntry,
        workspace: ws,
        onMount: askMount,
        onPageSize: setPrefs,
        onPage: setPage,
        onWarmup: setWarmup,
        onLongEntry: setLongEntry,
      } satisfies SettingsLauncherProps),
      // The panel's one banner lives in the header, right under the title: a failure to read the book is a fact
      // about the whole panel, not about any one section, and it must be the first thing read.
      error ? h('div', { style: styles.err }, error) : null,
    ),
    h(ListToolbar, {
      draft,
      filter,
      trialBusy,
      filterRef,
      filterScope,
      onDraft: setDraft,
      onApply: applyFilter,
      onClear: () => {
        setDraft('')
        setFilter('')
        setTrial(null)
        setPage(0)
      },
      onTrial: () => {
        void runTrial()
      },
      onScope: (value: string) => {
        setOpenList(true)
        setFilterScope(filterScopeOf(value))
        setPage(0)
      },
    } satisfies ListToolbarProps),
    // One editor, one place, right under the toolbar: adding, editing a row and answering a question all use this
    // form, and it belongs to the list it serves rather than to the list's body. They differ only in the heading,
    // the one sentence under it and where a save goes -- never in the form.
    adding || editingId !== null || missEditKey !== null
      ? h(EntryForm, {
          form,
          editing: editingId !== null,
          title: adding ? '新增条目' : editingId !== null ? '编辑条目' : '新建条目',
          note: adding
            ? '只收录已确认的结论：触发可复现、故障原因已核实、解决方案可照做。'
            : editingId !== null
              ? '改动只写入此条目。'
              : '保存后直接进入已确认结论。',
          formRef,
          onChange: (patch: Partial<EntryFormState>) => setForm({ ...form, ...patch }),
          dirty: JSON.stringify(form) !== formStart,
          tagHints,
          collapsed: formCollapsed,
          // Folding is display only: the slot, the form state and the red lines all stay, so unfolding brings
          // back the same edit. Clicking another row while folded still meets the slot guard above.
          onToggle: () => setFormCollapsed((open: boolean) => !open),
          onSaveToBook: (fields: EntryFields) => {
            if (editingId !== null) {
              void saveEditNow(fields)
              return
            }
            void add()
          },
          onCancel: () => {
            setAdding(false)
            setEditingId(null)
            setWaitingRow(false)
            setMissEditKey(null)
            // Cancelling leaves the unanswered question exactly where it was.
            setMissKey(null)
          },
          onSave: () => {
            void add()
          },
        } satisfies EntryFormProps)
      : null,
    trial
      ? h(TrialResult, { trial, onClose: () => setTrial(null) } satisfies { trial: Trial; onClose: () => void })
      : null,
    // What the book could not answer: a shopping list for the next entry, not a log. It shows its loudest
    // three rows and keeps a plain heading when it holds nothing, so the section stays a line, not a block.
    // It leads: a question with no answer is what the reader is actually stuck on, and the waiting list below
    // is where that question ends up once someone writes the fix.
    h(MissSection, {
      misses,
      total: missTotal,
      open: missOpen,
      confirmClear: clearMissArmed,
      missOn,
      missBroken,
      onMiss: setMissOn,
      page: missPage,
      perPage: MISS_PAGE,
      pages: missPages,
      onPage: (next: number) => {
        void loadMissPage(next)
      },
      onToggle: () => setShowMisses(!missOpen),
      onClear: () => {
        void clearMisses()
      },
      onEdit: (miss: Miss) => editMiss(miss),
      onDelete: (key: string) => {
        void deleteMiss(key)
      },
    } satisfies MissSectionProps),
    h('div', { style: styles.divider }),
    // The waiting section keeps its place whether or not anything is in it: it is where a conclusion
    // arrives, and a section that vanishes at zero makes the panel look like it lost a feature.
    h(Pending, {
      ...props,
      filter,
      filterScope,
      refreshSeq,
      onSaved: (ids?: number[]) => {
        void (async () => {
          await reload()
          // The confirmed row's expanded card lives in this half's cache; without this re-read it kept showing
          // the pending deletion/step markers that the save just applied.
          if (ids && ids.length > 0) await refreshCards(ids)
        })()
      },
      // Its failures go to the panel's one banner at the top; the section itself draws none.
      onError: setError,
      // The folder this panel reads by, so the waiting list reads the same table as the list above it.
      workspace: scope.workspace || ws,
      // The queue edits through the same editor as everything else: a click on a value cell opens that one
      // panel, seeded from the waiting row instead of from a confirmed one.
      onEdit: (card: Card) => startEdit(card, true),
    }),
    h('div', { style: styles.divider }),
    h(ListHeader, {
      open: openList,
      all,
      total,
      filtering,
      loose: list.loose,
      // The ticked count is a fact about this list, so it reads on this heading; the batch bar only acts.
      pickedCount: picked.size,
      adding,
      editing,
      filterTags: query.tags,
      scope: filterScope,
      sort,
      onToggleOpen: () => setOpenList((v: boolean) => !v),
      onClearTags: () => setFilter(''),
      onClearScope: () => setFilterScope('all'),
      // The pager already goes back to the first page when the order changes; this handler only records the
      // choice, so a sort never costs two reads.
      onSort: (value: string) => {
        setSort(value === 'updated' || value === 'hits' ? value : 'newest')
      },
      onEdit: () => {
        if (editing) leaveEdit()
        else setEditing(true)
      },
      onAdd: startAdd,
    } satisfies ListHeaderProps),
    h(ListSelection, {
      open: openList,
      editing,
      allPicked,
      pickedCount: picked.size,
      dropArmed,
      bulkRetireArmed,
      onTogglePage: togglePage,
      onClear: () => setPicked(new Set()),
      onDrop: () => {
        void dropPicked()
      },
      onBulkRetire: () => {
        void retirePicked()
      },
    } satisfies ListSelectionProps),
    h(ListBody, {
      open: openList,
      all,
      listed,
      expanded,
      current,
      pageSize,
      pages: pageCount,
      editing,
      picked,
      cardFor: (id: number) => details.get(id),
      onExpand: () => setOpenList(true),
      onToggle: toggle,
      onPick: togglePick,
      onEdit: startEdit,
      onPage: setPage,
    } satisfies ListBodyProps),
    h('div', { style: styles.divider }),
    h(AdvancedSection, {
      // A workspace with no book opens this card by itself: the row that names one lives inside it, and a
      // folded card would hide the only thing there is to do. The state is not overwritten, so a reader who
      // folds it again stays folded until the next read.
      //
      // Not knowing the workspace is the same trouble one step earlier: the panel says so at the top, the list
      // refuses to read, and the field that fixes it is in here. The book file can still look present in that
      // state -- the host answers about a workspace it guessed -- so `missing` alone left the card folded with
      // nothing inside it to act on.
      open: dataOpen || files.missing || !(scope.workspace || ws),
      // ...but only the block that answers it. The other blocks -- versions, the recycle bin -- are about a book
      // that exists; opening all of 更多 to show one row would be a cardful of nothing to do, which is the same
      // noise as leaving the row folded. A reader who unfolds 更多 by hand gets the lot. What is drawn is
      // decided by the body below, which is the only place that knows the blocks.
      anchorRef: advancedRef,
      onToggle: () => {
        resetArmed()
        const next = !dataOpen
        setDataOpen(next)
        setShowSettings(false)
        if (next) {
          setVersionsOpen(false)
          void loadVersions()
        }
      },
      // One card per block, not one card holding three blocks under hairlines: each block gets its own surface, and
      // the card's own border and marginBottom separate them. The 提交 block brings its own header (branch caption)
      // and its standing commit field, because its action lives inside the block.
      content: h(
        'div',
        {},
        dataCard(
          h(VersionSection, {
            versions,
            open: versionsOpen,
            selectedRev: versionSelectedRev,
            onSelect: selectVersion,
            restorePick: versionRestorePick,
            restoreBusy: versionRestoreBusy,
            note: versionNote,
            onNote: setVersionNote,
            suggested: versionSuggested,
            changed: versionChanged,
            snapBusy: versionSnapBusy,
            branch: versionBranch,
            onToggle: () => setVersionsOpen(!versionsOpen),
            onRestore: (rev: string) => {
              void restoreVersion(rev)
            },
            onCommit: () => {
              void snapVersion()
            },
          }),
        ),
        dataCard(
          dataBlockHeader('存储'),
          // No sentence here: the one that was written repeated the three rows' own actions. A block description
          // earns its line only by saying why the block exists (the recycle bin's does); a summary of the rows
          // below is noise. The 6px keeps the header off the first row without a sentence holding the gap.
          h(
            'div',
            { style: { marginTop: 6 } },
            !ws
              ? h(WorkspaceRow, {
                  value: ws,
                  onInput: (next: string) => {
                    typed.current = true
                    setWs(next)
                  },
                  onCommit: (next: string) => setWs(next),
                } satisfies WorkspaceRowProps)
              : null,
            h(DbPathSection, {
              value: files.dbPathInput,
              onInput: files.onInput,
              onApply: files.onApply,
              openBusy: files.openFolderBusy,
              mergeSource: files.mergeSource,
              mergePreview: files.mergePreview,
              mergeNote: files.mergeNote,
              mergeInput: files.mergeInput,
              mergeBusy: files.mergeBusy,
              canPickFile: desktop.pathFor !== undefined,
              onMergeInput: files.onMergeInput,
              onMergeApply: files.onMergeApply,
              onMergePick: files.onMergePick,
              onDesktopOnly: () => {
                notices.say({ text: '仅桌面版支持', tone: 'warning' })
              },
              onMergeCancel: files.onMergeCancel,
              onMergeConfirm: files.onMergeConfirm,
              onOpenFolder: files.onOpenFolder,
              missing: files.missing,
              creating: files.creating,
              onCreate: files.onCreate,
              onDismissMissing: files.dismissMissing,
            }),
          ),
        ),
        // The recycle bin stands here, last, whether or not it holds anything: it is the one place that says a
        // withdrawal can be taken back, and a reader who has never withdrawn a row would otherwise never learn
        // that. It sits after the two blocks about how the book is kept, so the order reads from what is in the
        // book to what has left it. The empty state carries that sentence itself, so the block has no description line of its own --
        // the same words twice is the noise this used to avoid by hiding the card.
        dataCard(dataBlockHeader('回收站'), h(RetiredSection, { retired })),
      ),
    }),
    // Close the panel's content on a solid rule so the bottom edge does not run on from the last card.
    h('div', { style: styles.divider }),
  )
}

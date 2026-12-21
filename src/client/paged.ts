import type { FilterScope } from '../domain/filter.ts'
import type { Entry } from './panel-shared.js'
import { messageOf } from '../domain/error.ts'

const { useCallback, useEffect, useRef, useState } = require('react')

/**
 * The one paged list both halves of the panel read.
 *
 * The fault list and the waiting list are the same machine with different questions: ask the host for a
 * page, follow the page it says it clamped to, reset to the first page when the narrowing changes, and wait
 * a beat before a keystroke becomes a request -- but load at once for the first read, a page click or an
 * order change. Those rules were written twice, once per half, and drifted; they live here once.
 *
 * The hook owns the state and the effects. Each list keeps only what is its own: its header, its rows and
 * its actions.
 */
export interface PagedQuery {
  text: string
  /** The labels to narrow by; the box can hold one at a time, the query carries a list. */
  tags: string[]
  /** The field the text is looked for in; `all` is every field. */
  scope: FilterScope
  /** Waiting list only: `confirm` reads proposals that carry an answer. */
  stage?: 'confirm'
  /**
   * Fault list only: the order the reader picked. Omitted is the newest entry first, which is what the waiting
   * list always uses -- a queue is read by age, and offering it an order would be a control with one answer.
   */
  sort?: 'newest' | 'updated' | 'hits'
}

export interface PagedLoaded {
  entries?: unknown[]
  total?: unknown
  all?: unknown
  page?: unknown
  pages?: unknown
  pending?: unknown
  [key: string]: unknown
}

export interface PagedListOptions {
  /** `rpc` bound to the workspace; the hook asks it, it does not know how. */
  call: (method: string, body?: Record<string, unknown>) => Promise<unknown>
  query: PagedQuery
  /** 1 for confirmed rows, 0 for the waiting list. */
  state: 0 | 1
  pageSize: number
  /**
   * `null` to proceed; an empty string to stop silently; any other string to stop and show it.
   * The fault list refuses without a workspace, the waiting half just stays empty.
   */
  guard?: () => string | null
  /** Extra fields of the answer the caller folds into its own state (the pending count, the misses). */
  onLoaded?: (value: PagedLoaded) => void
  /** Bump to force a re-read (the header's refresh button). */
  refreshSeq?: number
}

export interface PagedList<T> {
  rows: T[]
  total: number
  all: number
  page: number
  pages: number
  /** True when the host answered from the word fallback rather than a whole-string hit. */
  loose: boolean
  setPage: (page: number) => void
  reload: () => Promise<boolean>
  error: string
  setError: (message: string) => void
}

/** How long a keystroke waits before it becomes a request. */
const NARROWING_DELAY_MS = 200

export function usePagedList<T = Entry>(options: PagedListOptions): PagedList<T> {
  const { call, query, state, pageSize, refreshSeq = 0 } = options
  // Read through refs: an inline callback would otherwise change `reload` on every render and make the
  // debounce effect fire on every keystroke twice.
  const guardRef = useRef(options.guard)
  const onLoadedRef = useRef(options.onLoaded)
  guardRef.current = options.guard
  onLoadedRef.current = options.onLoaded
  // `call` carries the workspace, so its identity changes whenever the workspace is re-read. In the dependency
  // list that re-created `reload`, which re-ran the first-read effect: a second read, on the book the previous
  // render's workspace pointed at. A ref keeps the effects keyed on the ask alone, and the read still goes
  // through the newest `call`, so it always asks about the workspace that is current.
  const callRef = useRef(call)
  callRef.current = call

  // The narrowing as one string, for the dependency lists.
  //
  // `query.tags` is an array, and its caller builds it from `parseFilter` on every render: a plain `[]` is a new
  // identity each time, even when nothing was typed. In `reload`'s dependencies that rebuilt the callback on
  // every render, which re-ran the first-read effect -- and the first-read effect re-reads the page that was
  // asked for *before* the click, so 下一页 landed, was answered, and was immediately replaced by page one. The
  // label text is what the ask actually depends on, so that is what the dependencies name.
  const tagText = query.tags.join('\u241f')

  // The last ask that was sent, kept beside the answer: a run of the first-read effect that is no longer the
  // current one (the workspace was re-read under it) drops its answer rather than letting it land late.
  const askedFor = useRef('')
  const [rows, setRows] = useState([] as T[])
  const [total, setTotal] = useState(0)
  const [all, setAll] = useState(0)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(1)
  const [loose, setLoose] = useState(false)
  const [error, setError] = useState('')
  // The page this render is showing. `reload` reads it through a ref rather than closing over it: closing over
  // it would put `page` back in the dependencies and rebuild `reload` on every turn again, which is the same
  // loop by another door.
  const pageRef = useRef(0)
  pageRef.current = page

  const reload = useCallback(async () => {
    const refusal = guardRef.current?.()
    if (refusal !== null && refusal !== undefined) {
      if (refusal !== '') setError(refusal)
      return false
    }
    // One string stands for the whole ask: two reads that name the same thing are the same read, whichever
    // render sent them. The join is the same separator hack the narrowing effect uses; `␟` sits between the
    // two awkward fields so a tag cannot spell one.
    const at = pageRef.current
    const ask = [state, pageSize, at, query.text, tagText, query.scope, query.sort || ''].join('␞')
    askedFor.current = ask
    try {
      const value = (await callRef.current('entries.list', {
        state,
        // Waiting list only: the panel asks for the rows that carry an answer.
        ...(query.stage ? { stage: query.stage } : {}),
        // Fault list only: an omitted order is the newest entry first, so the waiting list sends nothing.
        ...(query.sort ? { sort: query.sort } : {}),
        // One box, one meaning: every field. The host still accepts a narrower scope.
        filter: { text: query.text, tags: query.tags, scope: query.scope },
        page: at,
        pageSize,
      })) as PagedLoaded
      if (askedFor.current !== ask) return false
      const nextRows = (value.entries ?? []) as T[]
      setRows(nextRows)
      setTotal(Number(value.total) || 0)
      setAll(Number(value.all))
      setPages(Math.max(1, Number(value.pages)))
      setLoose(value.loose === true)
      // The host clamps a page the narrowing may have shrunk away; follow the answer so the pager matches.
      if (Number.isFinite(Number(value.page)) && Number(value.page) !== at) setPage(Number(value.page))
      onLoadedRef.current?.(value)
      setError('')
      return true
    } catch (e: unknown) {
      if (askedFor.current === ask) setError(messageOf(e))
      return false
    }
    // The page is deliberately absent: it is read through `pageRef` above. With it here, every turn rebuilt
    // `reload`, which re-ran the first-read effect and re-read the page the click had just left.
  }, [state, pageSize, query.text, tagText, query.scope, query.sort])

  // A new narrowing starts at the first page, or it would land on a page the narrowed list may not have. A new
  // order does too: page 4 of one order is not the same rows as page 4 of another, and landing mid-way through
  // a re-sorted list reads as a jump into the middle of nothing.
  //
  // Keyed on the text of the labels, not on the array: the array is rebuilt on every render, so this effect ran
  // on every render and reset the page the reader had just turned to.
  useEffect(() => {
    setPage(0)
  }, [query.text, tagText, query.sort])

  // A turn of the page is a read of its own, and it is what the page dependency used to do by accident: with
  // `page` in `reload`'s dependencies every turn rebuilt the callback, which is also how the first-read effect
  // got triggered. It is spelled out here instead, so a click on 下一页 reads the page it turned to and nothing
  // else reads on its behalf.
  const readFor = useRef(0)
  useEffect(() => {
    if (readFor.current === page) return
    readFor.current = page
    void reload()
  }, [page, reload])

  // The first read does not wait, a keystroke does, and an order change does not.
  const firstRead = useRef(true)
  const lastNarrowing = useRef('\u0000')
  useEffect(() => {
    const narrowing = [query.text, tagText].join('\u0001')
    const narrowed = lastNarrowing.current !== narrowing
    lastNarrowing.current = narrowing
    if (firstRead.current) {
      firstRead.current = false
      void reload()
      return undefined
    }
    if (!narrowed) {
      // Only an order change arrives here: a new narrowing resets the page first, and that reset is the read.
      if (readFor.current === page) {
        readFor.current = page
        void reload()
      }
      return undefined
    }
    const timer = setTimeout(() => {
      void reload()
    }, NARROWING_DELAY_MS)
    return () => clearTimeout(timer)
    // `reload` is stable across page turns now, so this runs on a real change of the ask -- never on the turn
    // that followed a click on 下一页.
  }, [reload])

  // The header's refresh button bumps a counter: a fresh read on each bump, whether or not the ask changed.
  const previousSeq = useRef(refreshSeq)
  useEffect(() => {
    if (previousSeq.current === refreshSeq) return
    previousSeq.current = refreshSeq
    if (refreshSeq > 0) void reload()
  }, [refreshSeq, reload])

  return { rows, total, all, page, pages, loose, setPage, reload, error, setError }
}

/**
 * The pieces both halves of the panel draw: the entry card and its one-line row, the shared filter scope,
 * the preferences hook, and the remembered workspace. Kept apart from the two lists so a change to how a
 * row reads happens once.
 */
import { styles } from './style.js'
import { stamp } from './features/format.js'
import { getPrefs, subscribePrefs } from './prefs.js'
import type { Prefs } from './prefs.js'
const { createElement: h, useCallback, useEffect, useState } = require('react')

/** One confirmed row as the list holds it: what the line needs, plus whatever else the host sent. */
export type Entry = import('../contracts/api.ts').EntryContract

/** The full card: the same row, with the fields only the expanded view reads. */
export type Card = import('../contracts/api.ts').CardContract

/** One host call. Bodies are plain JSON; the shape of a result belongs to its endpoint. */
export type Call = import('./client-api.js').PanelCall

/** The props the host hands a panel; only the scope fields are read here. */
export interface ScopeProps {
  scope?: { cwd?: string; sessionId?: string }
  cwd?: string
  sessionId?: string
}

/** The parts of a DOM event these components touch, so handlers do not need `any`. */
export interface DomEvent {
  target?: { value?: string; checked?: boolean; tagName?: string; isContentEditable?: boolean }
  // A box that sizes itself to its text reads these off the element it was typed into.
  current?: { style: { height: string }; scrollHeight?: number; scrollTop?: number }
  touches?: { clientX?: number; clientY?: number }[]
  key?: string
  ctrlKey?: boolean
  metaKey?: boolean
  clientX?: number
  clientY?: number
  currentTarget?: { style?: Record<string, unknown> }
  preventDefault?: () => void
  stopPropagation?: () => void
}

export function usePrefs(): Prefs {
  const [prefs, setLocal] = useState(getPrefs)
  useEffect(() => subscribePrefs(() => setLocal(getPrefs())), [])
  return prefs
}

/**
 * How many opened cards the panel keeps in memory.
 *
 * The visible page is ten, so a few pages of history is plenty; without a limit the map would grow with every
 * page a reader visits and never shrink.
 */
export const CARD_CACHE_LIMIT = 100

/** Merge cards into the cache, dropping the oldest beyond the limit. Map order is insertion order. */
export function rememberCards(previous: Map<number, Card>, cards: Card[]): Map<number, Card> {
  const next = new Map(previous)
  for (const card of cards) {
    const id = Number(card?.id)
    if (card && Number.isInteger(id)) next.set(id, card)
  }
  while (next.size > CARD_CACHE_LIMIT) {
    const oldest = next.keys().next()
    if (oldest.done) break
    next.delete(oldest.value)
  }
  return next
}

/** The cards for the rows on screen: one batch call. */
export async function fetchCards(call: Call, ids: number[]): Promise<Card[]> {
  if (ids.length === 0) return []
  const value = await call('entries.cards', { ids })
  return value && Array.isArray(value.cards) ? value.cards : []
}

/**
 * The card of a row, kept between lists.
 *
 * Both halves need the same two behaviours: fetch one card when a row opens, and warm the whole page so the
 * click has nothing to wait for. Keeping them here means the two panels cannot drift apart.
 */
export function useCardCache(call: Call, rows: Entry[], setError: (message: string) => void) {
  const [details, setDetails] = useState(() => new Map<number, Card>())
  const forgetCards = useCallback((ids: number[]) => {
    if (ids.length === 0) return
    setDetails((prev: Map<number, Card>) => {
      const next = new Map(prev)
      for (const id of ids) next.delete(Number(id))
      return next
    })
  }, [])
  /**
   * Re-read these cards after a write, replacing what is cached.
   *
   * The cache is what an expanded row draws, and it used to fetch a card only once (`!details.has`). A write
   * therefore left the old card in place: saving a new step list made the row draw the old one until a page
   * reload emptied the cache. Every path that changes a row's content calls this with the ids it touched.
   */
  const refreshCards = useCallback(
    async (ids: number[]) => {
      const unique = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
      if (unique.length === 0) return
      forgetCards(unique)
      try {
        const cards = await fetchCards(call, unique)
        setDetails((prev: Map<number, Card>) => rememberCards(prev, cards))
      } catch {
        // A card that cannot be read now stays missing, so the next open fetches it.
      }
    },
    [call, forgetCards],
  )
  /** Drop the whole cache: the book itself changed (import, restore, another database). */
  const clearCards = useCallback(() => setDetails(new Map<number, Card>()), [])
  const loadDetail = useCallback(
    async (id: number) => {
      try {
        const value = await call('entries.get', { id })
        const entry = value && (value.entry as Card | undefined)
        if (entry) setDetails((prev: Map<number, Card>) => rememberCards(prev, [entry]))
      } catch (error) {
        // The panel is served by the host that answers these calls: a method it does not know means the host
        // bundle is older than this panel, which a page refresh cannot fix.
        const message = String((error as Error)?.message ?? error)
        setError(/unknown method/i.test(message) ? '面板已更新，重启 dsh web 后生效' : message)
      }
    },
    [call, setError],
  )
  // Warm the page: each card is a second call, and paying it on click is what made opening feel stuck.
  useEffect(() => {
    if (rows.length === 0) return
    let dropped = false
    const missing = rows.filter((row) => !details.has(row.id)).map((row) => Number(row.id))
    if (missing.length === 0) return
    void fetchCards(call, missing)
      .then((cards: Card[]) => {
        if (!dropped) setDetails((prev: Map<number, Card>) => rememberCards(prev, cards))
      })
      .catch(() => {})
    return () => {
      dropped = true
    }
  }, [rows, call])
  return { details, loadDetail, refreshCards, forgetCards, clearCards }
}

export function scopeOf(props: ScopeProps): { workspace: string; sessionId: string } {
  const scope = (props && props.scope) || {}
  const cwd = scope.cwd || (props && props.cwd) || ''
  const sessionId = scope.sessionId || (props && props.sessionId) || ''
  return { workspace: typeof cwd === 'string' ? cwd : '', sessionId: typeof sessionId === 'string' ? sessionId : '' }
}

/**
 * The solution a waiting proposal would add to a solution, by the rule the write itself uses: a step the solution
 * already carries — the exact text — is not new. `appendSolution` on the host makes the same call when the
 * proposal is accepted, and the card carries both lists, so this stays a subtraction on the panel's side.
 * @param solution - the solution as stored.
 * @param proposal - the solution waiting for a person.
 * @returns the proposal's own solution, in its order, without the ones already there.
 */
export function addedStepsOf(solution: unknown, proposal: unknown): string[] {
  const have = new Set((Array.isArray(solution) ? solution : []).map(String))
  return (Array.isArray(proposal) ? proposal : []).map(String).filter((step) => !have.has(step))
}

/**
 * The instant a row's content last changed, as the pill that opens the labels line. `updatedAt` counts edits
 * only -- a lookup writes hit_count, never this -- so the tooltip says as much. A row with no usable instant
 * carries no pill.
 * @param e - the row, carrying `updatedAt` in seconds.
 * @returns the pill, or null.
 */
export function touchedPill(e: { updatedAt?: unknown }): unknown {
  const at = Number(e.updatedAt)
  if (!Number.isFinite(at) || at <= 0) return null
  return h('span', { style: styles.pill, title: '这条内容最后一次被改动的时间；被查询命中不算改动' }, stamp(at * 1000))
}

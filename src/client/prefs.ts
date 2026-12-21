/**
 * Preferences the panel keeps for this browser.
 *
 * They describe how the reader works, not what the table holds, so they live in localStorage rather than in
 * the fault book: changing one is not a write to the shared table, and two workspaces keep their own copy.
 */

export interface Prefs {
  /** Whether the waiting rows are written into the book without a press. */
  autoSaveOn: boolean
  /** How many waiting rows error that write. */
  autoSaveAt: number
  /** How many rows one page holds; the page size is a reading habit, so it lives with the other prefs. */
  pageSize: number
}

/** The page sizes a reader can choose; anything else falls back to the first. */
export const PAGE_SIZES = [10, 20, 50] as const

const KEY = 'dsh-faultbook-prefs'

/**
 * The batch a session usually turns up, and the switch that spends it.
 *
 * On by default: a proposal only reaches the waiting list once a model has a cause and the solution to fix it,
 * and a reader who never opens this panel would otherwise watch that list grow and never see one go in. What
 * is written in is still only what the model proposed for a fault it actually met; the panel keeps the switch
 * and the threshold, so a reader who wants to read every proposal first turns it off once.
 */
const DEFAULTS: Prefs = { autoSaveOn: true, autoSaveAt: 10, pageSize: PAGE_SIZES[0] }
const MIN_AT = 1
const MAX_AT = 200

function sane(value: unknown, fallback: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(MAX_AT, Math.max(MIN_AT, Math.floor(number)))
}

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as Partial<Prefs> | null
    return {
      autoSaveOn: parsed?.autoSaveOn === true,
      autoSaveAt: sane(parsed?.autoSaveAt, DEFAULTS.autoSaveAt),
      pageSize: (PAGE_SIZES as readonly number[]).includes(Number(parsed?.pageSize))
        ? Number(parsed?.pageSize)
        : DEFAULTS.pageSize,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

let current: Prefs = load()
const listeners = new Set<() => void>()

/** What this browser is set to right now. */
export function getPrefs(): Prefs {
  return current
}

/**
 * Change one or more preferences, persist them, and tell every open copy of the panel.
 * @param patch - the values to change; everything else keeps its place.
 */
export function setPrefs(patch: Partial<Prefs>): void {
  const next: Prefs = { ...current, ...patch }
  next.autoSaveAt = sane(next.autoSaveAt, current.autoSaveAt)
  next.autoSaveOn = next.autoSaveOn === true
  const size = Number(next.pageSize)
  next.pageSize = (PAGE_SIZES as readonly number[]).includes(size) && size > 0 ? size : DEFAULTS.pageSize
  current = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* a browser that blocks storage keeps it in memory */
  }
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      /* one broken reader must not stop the others */
    }
  }
}

/**
 * Follow the preferences from a component.
 * @param listener - called after every change.
 * @returns the unsubscribe function.
 */
export function subscribePrefs(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export { DEFAULTS as PREFS_DEFAULTS, MIN_AT as PREFS_MIN_AT, MAX_AT as PREFS_MAX_AT }

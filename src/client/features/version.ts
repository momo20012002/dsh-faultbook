import {
  callHistoryLog,
  callHistoryRestore,
  callHistorySnap,
  callHistorySuggest,
  type PanelCall,
} from '../client-api.js'
import { notices } from '../notice.js'
import type { VersionRow } from './version-section.ts'

const { useEffect, useRef, useState } = require('react')

/** How long an armed restore waits before it disarms itself: enough to read the sentence and press it. */
export const RESTORE_ARM_MS = 8000

/**
 * Disarm an armed restore after {@link RESTORE_ARM_MS}. The returned function is the effect's cleanup.
 *
 * The scheduler is injectable so a test can drive the clock instead of waiting eight seconds; the panel always
 * passes nothing here.
 */
export function scheduleDisarm(
  disarm: () => void,
  schedule: (callback: () => void, ms: number) => unknown = setTimeout,
  cancel: (timer: unknown) => void = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
): () => void {
  const timer = schedule(disarm, RESTORE_ARM_MS)
  return () => cancel(timer)
}

export interface VersionState {
  versions: VersionRow[]
  open: boolean
  setOpen: (value: boolean) => void
  /** The commit the reader has picked in the list; its detail box is open below the list while it is set. */
  selectedRev: string
  select: (rev: string) => void
  restorePick: string
  snapBusy: boolean
  restoreBusy: boolean
  /**
   * The branch HEAD is on, as the history log reports it: empty for a detached HEAD, absent when git could not
   * name one. The panel only reads this line; it never creates, switches or merges branches.
   */
  branch?: string
  /** What the reader has typed for the next commit. Empty is valid: the commit then carries no note. */
  note: string
  setNote: (value: string) => void
  /** The measured sentence that names what changed since HEAD; empty when nothing did. */
  suggested: string
  /** Whether the book's own rows differ from HEAD. Both halves come from one diff on the host. */
  changed: boolean
  load: () => Promise<void>
  snap: () => Promise<void>
  restore: (rev: string) => Promise<void>
  /** Cancel the armed restore (used when a sheet closes or another opens). */
  resetConfirmations: () => void
}

/**
 * Commit a version, list the saved ones, and put one back.
 *
 * The list is read on mount because a reader opening 更多 is asking what history exists; it stays folded
 * until asked. A restore re-reads the list too, since the version restored may itself have been a commit.
 * @param call - the panel's host call.
 * @param onError - a sentence for the panel's error line; failures never leave this hook any other way.
 * @param onRestored - called after a version was written back, so the panel re-reads what it shows.
 */
export function useVersions(
  call: PanelCall,
  onError: (message: string) => void,
  onRestored?: () => void,
): VersionState {
  const [versions, setVersions] = useState([] as VersionRow[])
  const [open, setOpen] = useState(false)
  const [selectedRev, setSelectedRev] = useState('')
  const [restorePick, setRestorePick] = useState('')
  const [snapBusy, setSnapBusy] = useState(false)
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [note, setNote] = useState('')
  const [suggested, setSuggested] = useState('')
  const [changed, setChanged] = useState(false)

  const [branch, setBranch] = useState(undefined as string | undefined)
  /** A second press before the first command returns would write or restore twice for one click. */
  const snapping = useRef(false)
  const restoring = useRef(false)

  const load = async () => {
    try {
      const value = await callHistoryLog(call)
      setVersions(Array.isArray(value.versions) ? (value.versions as VersionRow[]) : [])
      // A detached HEAD reports an empty name, which is a real answer and must stay distinct from "unknown".
      setBranch(typeof value.branch === 'string' ? value.branch : undefined)
    } catch {
      /* an older host has no history endpoint; the section stays quiet */
    }
    try {
      // One read answers two questions: what the sentence should say, and whether 提交 has anything to write.
      const value = await callHistorySuggest(call)
      setSuggested(value.note ?? '')
      setChanged(value.changed === true)
    } catch {
      /* an older host cannot suggest; the field keeps whatever it has */
    }
  }

  useEffect(() => {
    void load()
  }, [])

  // An armed restore is a warning that must not sit there forever; eight seconds is enough to read the sentence
  // and press it, and short enough that a panel left open is not one stray click away from overwriting the book.
  useEffect(() => {
    if (!restorePick) return
    return scheduleDisarm(() => setRestorePick(''))
  }, [restorePick])

  /** Withdraw the armed restore: the panel does this when a sheet closes or another opens. */
  const resetConfirmations = () => {
    setRestorePick('')
  }

  /**
   * Pick a commit — or unpick it by pressing it again. A confirmation belongs to the row it was armed on, so
   * moving the selection always drops it: otherwise the next row would open already asking for a second click.
   */
  const select = (rev: string) => {
    setRestorePick('')
    setSelectedRev((current: string) => (current === rev ? '' : rev))
  }

  const snap = async () => {
    const message = String(note).trim()
    // The note is required, and a book that matches HEAD has nothing to commit: neither may reach the host.
    if (snapping.current || message === '' || !changed) return
    snapping.current = true
    setSnapBusy(true)
    try {
      const value = await callHistorySnap(call, message)
      if (value.changed && value.commit) {
        notices.say({ text: `已提交 ${value.commit}` })
        // A finished commit empties the field and re-measures what the next one would say.
        setNote('')
        await load()
      } else {
        // Someone else wrote first: re-measure instead of claiming a commit that did not happen.
        await load()
      }
    } catch (e) {
      onError(String(e instanceof Error ? e.message : e))
    } finally {
      snapping.current = false
      setSnapBusy(false)
    }
  }

  const restore = async (rev: string) => {
    if (restoring.current) return
    if (restorePick !== rev) {
      setRestorePick(rev)
      return
    }
    restoring.current = true
    setRestorePick('')
    setRestoreBusy(true)
    try {
      const value = await callHistoryRestore(call, rev)
      notices.say({ text: `已回退到 ${value.rev ?? rev}，写回 ${value.rows ?? 0} 条` })
      if (onRestored) onRestored()
      await load()
    } catch (e) {
      onError(String(e instanceof Error ? e.message : e))
    } finally {
      restoring.current = false
      setRestoreBusy(false)
    }
  }

  return {
    versions,
    open,
    setOpen,
    selectedRev,
    select,
    restorePick,
    snapBusy,
    restoreBusy,
    branch,
    note,
    setNote,
    suggested,
    changed,
    load,
    snap,
    restore,
    resetConfirmations,
  }
}

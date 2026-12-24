import type { RetiredRowContract } from '../../contracts/api.ts'
import { callPurgeRetired, callRestoreRetired, callRetired } from '../client-api.js'
import type { PanelCall } from '../client-api.js'
import { messageOf } from '../../domain/error.ts'

const { useCallback, useEffect, useState } = require('react')

/** How long 「确认删除」 waits for its second click before going back to 「删除」. */
export const PURGE_ARM_MS = 8000

/**
 * Disarm the permanent-delete confirmation after {@link PURGE_ARM_MS}. The scheduler is injectable so a test can
 * drive the clock instead of waiting eight seconds; the panel always passes nothing here.
 */
export function schedulePurgeDisarm(
  disarm: () => void,
  schedule: (callback: () => void, ms: number) => unknown = setTimeout,
  cancel: (timer: unknown) => void = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
): () => void {
  const timer = schedule(disarm, PURGE_ARM_MS)
  return () => cancel(timer)
}

export interface Retired {
  rows: RetiredRowContract[]
  total: number
  /** The row a restore is running on; its button waits. */
  busy: number
  /** The row whose 确认删除 is waiting for its second click. */
  armed: number
  /** The row a permanent delete is running on. */
  purging: number
  error: string | null
  restore: (id: number) => void
  /** First press arms the confirm; the second press (same row) deletes for good. */
  purge: (id: number) => void
  /** Drop an armed confirmation without deleting (a sheet closing cancels its two-click actions). */
  disarm: () => void
  loadMore: () => void
}

/** Withdrawn answers, loaded only while the data-management section is open. */
export function useRetired(
  active: boolean,
  call: PanelCall,
  /** Called after one row is restored: the owner re-reads that row, which has just come back. */
  onRestored?: (id: number) => void,
  /** Called after one row is deleted for good: the list and its counters both moved. */
  onPurged?: (id: number) => void,
): Retired {
  const [rows, setRows] = useState([] as RetiredRowContract[])
  const [total, setTotal] = useState(0)
  const [limit, setLimit] = useState(20)
  const [busy, setBusy] = useState(0)
  const [armed, setArmed] = useState(0)
  const [purging, setPurging] = useState(0)
  const [error, setError] = useState(null as string | null)

  const load = useCallback(() => {
    setError(null)
    callRetired(call, limit)
      .then((value) => {
        setRows(Array.isArray(value.rows) ? value.rows : [])
        setTotal(value.total)
      })
      .catch((reason: unknown) => {
        setError(messageOf(reason))
      })
  }, [call, limit])

  useEffect(() => {
    if (!active) return
    load()
    return () => {
      /* the next open reloads */
    }
  }, [active, load])

  // A confirmation that is left alone must not sit there armed; it is the one irreversible action in the panel.
  useEffect(() => {
    if (!armed) return
    return schedulePurgeDisarm(() => setArmed(0))
  }, [armed])

  const restore = (id: number) => {
    setBusy(id)
    setError(null)
    callRestoreRetired(call, id)
      .then(() => {
        load()
        onRestored?.(id)
      })
      .catch((reason: unknown) => setError(messageOf(reason)))
      .finally(() => setBusy(0))
  }

  const purge = (id: number) => {
    if (purging) return
    if (armed !== id) {
      setArmed(id)
      return
    }
    setArmed(0)
    setPurging(id)
    setError(null)
    callPurgeRetired(call, id)
      .then(() => {
        load()
        onPurged?.(id)
      })
      .catch((reason: unknown) => setError(messageOf(reason)))
      .finally(() => setPurging(0))
  }

  const loadMore = () => {
    if (limit >= 200 || rows.length >= total) return
    setLimit((old: number) => Math.min(200, old + 20))
  }

  const disarm = () => setArmed(0)

  return { rows, total, busy, armed, purging, error, restore, purge, disarm, loadMore }
}

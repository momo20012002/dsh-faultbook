import type { Card, ScopeProps } from './panel-shared.js'
import { scopeOf } from './panel-shared.js'
import { rpc } from './rpc.js'
import { RETIRED } from '../domain/state.ts'

export type PendingProps = ScopeProps & {
  filter?: string
  /** The field the filter box looks in, as the toolbar sets it. */
  filterScope?: string
  refreshSeq?: number
  /**
   * The rows whose content changed, so the confirmed list can re-read the cards it already cached.
   *
   * Reloading the list alone is not enough: a row that was expanded before the write keeps its old card, and
   * the panel's cache is a different one from this section's. The ids are the parent rows the confirmed list
   * shows -- the same rows 保存 writes into.
   */
  onSaved?: (ids?: number[]) => void
  /** Open the panel's one editor on this waiting row: the queue edits in the same place as everything else. */
  onEdit?: (card: Card) => void
  /**
   * Take the section's failures up to the panel's one banner.
   *
   * A failure is a fact about the whole panel -- the book could not be read -- and the panel shows it once, at
   * the top. This section therefore renders no banner of its own and hands every failure out through here.
   */
  onError?: (message: string) => void
  /**
   * The folder the panel is reading, as the panel itself resolved it.
   *
   * This half points at the same table as the fault list above it, and the panel is the only place that knows
   * which folder that is: the slot carries a session id, and the panel asked the host for the cwd. Reading the
   * scope here instead would send an empty folder and land on a refusal -- a blank list beside a full one.
   */
  workspace?: string
}

/**
 * Which of the waiting rows a write may take, given who asked for it.
 *
 * An automatic write never puts a withdrawn row back. That is the one decision in this list a reader has to make
 * while looking at what the model proposed: the row is there because a person took its answer away, and a timer
 * bringing it back would undo that without anybody choosing to. 保存 by hand includes them, because there the
 * press is the choice.
 *
 * Exported and pure so the rule is testable: it is the whole guarantee behind "only you can restore this", and it
 * lived inside a closure where no test could reach it.
 * @param rows - everything waiting, as the list read it.
 * @param auto - true when the threshold fired rather than the reader.
 * @returns the rows the write may carry.
 */
export function autoSaveBatch<T extends { state?: unknown }>(rows: T[], auto: boolean): T[] {
  return auto ? rows.filter((row) => Number(row.state) !== RETIRED) : rows
}

export function pendingCall(props: PendingProps) {
  const scope = scopeOf(props)
  const workspace = scope.workspace || (props && props.workspace) || ''
  // The session travels too: a folder the panel is only showing is a hint, and the host places a session by
  // its own header when it has one -- so the waiting list reads the same book the fault list does.
  const sessionId = scope.sessionId || (props && props.sessionId) || ''
  return (method: string, body?: Record<string, unknown>) =>
    rpc(method, { ...scope, sessionId, workspace, ...(body || {}) })
}

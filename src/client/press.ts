/**
 * Press duration, kept apart from the panel so it can be tested without the client bundle.
 *
 * A long press is a different gesture: it selects text, or starts whatever the host does with a hold. Treating
 * it as a click folds the row the reader was only holding still on. 450 ms sits above a normal click and below
 * the hold that starts selecting.
 */
export const LONG_PRESS_MS = 450

/** Whether a press that lasted `heldMs` should fold the row, given whether the pointer moved meanwhile. */
export function pressToggles(heldMs: number, moved: boolean, hadPress: boolean): boolean {
  if (!hadPress) return true // keyboard activation
  return !moved && heldMs < LONG_PRESS_MS
}

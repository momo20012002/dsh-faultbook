/**
 * One editor at a time, and it belongs to the thing it edits.
 *
 * Three ways in -- a confirmed row, an unanswered question, and the empty form for a new entry -- and only one of
 * them may be open: each writes into the same form state, so opening a second would replace what the first holds
 * without a word. A click meant for another one is answered with the same sentence instead.
 *
 * A slot names what an editor is attached to, not where it is drawn: the row's block and the question's block
 * are the same form, so the rule is one editor, whichever of the two it is.
 */
export const ONE_EDITOR_MESSAGE = '请先保存或取消当前编辑'

/** Where an editor is open: the row it corrects, or the question it answers. */
export type EditorSlot = { kind: 'entry'; id: number } | { kind: 'miss'; key: string }

export function entrySlot(id: number): EditorSlot {
  return { kind: 'entry', id }
}

export function missSlot(key: string): EditorSlot {
  return { kind: 'miss', key }
}

/** Whether two slots are the same editor: reopening the same one changes nothing and says nothing. */
function sameSlot(open: EditorSlot | null, next: EditorSlot): boolean {
  if (open === null) return false
  if (open.kind === 'entry' && next.kind === 'entry') return open.id === next.id
  if (open.kind === 'miss' && next.kind === 'miss') return open.key === next.key
  return false
}

export interface EditStart {
  /** The slot that stays open: the clicked one, or the one already open. */
  slot: EditorSlot | null
  /** What to say instead of opening anything. Absent when the click opened the editor. */
  refusal?: string
}

/**
 * A row with a waiting deletion is read-only until that request is settled.
 *
 * The deletion names a line by its text. Editing the row can change that text, and then the request no longer
 * matches anything -- so the row would either be freed by accident or quietly lose the request. Settling it first
 * (accept or drop) is the only way in, and the sentence says which.
 */
export const DELETE_WAITING_MESSAGE = '此条目有待确认的删除，请先采纳或忽略后再编辑'

/**
 * Whether this click may open the editor, given what the row is already holding.
 * @param deletionWaiting - the row has a deletion filed against it.
 * @returns the refusal to show, or null when the click may proceed.
 */
export function blockedByDeletion(deletionWaiting: boolean): string | null {
  return deletionWaiting ? DELETE_WAITING_MESSAGE : null
}

export function beginEdit(open: EditorSlot | null, next: EditorSlot): EditStart {
  if (open === null) return { slot: next }
  if (sameSlot(open, next)) return { slot: open }
  return { slot: open, refusal: ONE_EDITOR_MESSAGE }
}

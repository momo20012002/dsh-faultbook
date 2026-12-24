export interface EntryFormState {
  error: string
  cause: string
  /** The solution, one per row: the editor's own shape, cleaned into strings only when the form is applied. */
  solution: string[]
  tags: string
  evidence: string
}

/**
 * The form with nothing filled in — the one starting point every way into this form spreads its own fields on
 * top of: the empty add form, a row being edited, a fault spotted in the miss list.
 *
 * It exists because a form state assembled by hand at one entry point drifts from the type: `editMiss` once
 * left `tags` out, and the render died on `form.tags.split`. Every field of `EntryFormState` is listed here, so
 * a new field makes this function fail to type-check, and every entry point picks it up by spreading.
 */
export function emptyForm(): EntryFormState {
  return {
    error: '',
    cause: '',
    solution: [],
    // No default label: the box starts empty and the form refuses to save without one, because every label
    // line is a label and the first is the most important one -- there is no "nobody chose" word any more.
    tags: '',
    evidence: '',
  }
}

/**
 * The form one unanswered question opens: the wording only.
 *
 * The cause and the solution are the part only the reader knows, so they stay empty; what the question buys is
 * the error, already typed, so the same sentence does not have to be pasted twice.
 */
export function formForMiss(miss: { key?: unknown; asked?: unknown }): EntryFormState {
  return { ...emptyForm(), error: String(miss.asked ?? '') }
}

/** The fields a save hands on, in the shape both paths (list, book) take. */
export interface EntryFields {
  error: string
  cause: string
  solution: string[]
  /** The whole label box: one label per line, exactly as typed. Labels are the only label field. */
  tags: string
  evidence: string | null
}

export interface EntryFormProps {
  form: EntryFormState
  editing: boolean
  /** True once the form differs from the row it opened with: leaving needs a second click. */
  dirty?: boolean
  /** Labels already used, offered as one-click chips under the box. */
  tagHints?: string[]
  formRef: { current?: { scrollIntoView?: (options?: Record<string, unknown>) => void } | null }
  onChange: (patch: Partial<EntryFormState>) => void
  onCancel: () => void
  /** Write into the book now (edit mode's primary action). */
  onSaveToBook: (fields: EntryFields) => void
  onSave: () => void
  /** The card's own heading: 新增条目 / 编辑条目 / 补写答案. */
  title?: string
  /** The one sentence under that heading, saying what a save of this card does. */
  note?: string
  /**
   * True while the card is folded to its title line.
   *
   * Folding is folding, not cancelling: the body is not drawn, but the form state and the editor slot stay exactly
   * as they are, so unfolding brings back the same text, the same red lines and the same unsaved changes.
   */
  collapsed?: boolean
  /** Fold or unfold from the title line. Present only where the card can be folded. */
  onToggle?: () => void
}

const MAX_TEXT = 2000

const MAX_EVIDENCE = 1000

/**
 * What a save still needs, in the order the table draws its five boxes.
 *
 * A person's entry carries all five: the labels say where the answer belongs, the wording is what a lookup
 * matches, the cause is why, the solution are what to do, and the evidence is what proves it. No field name
 * carries a mark -- `*` and 「· 可空」 are gone -- so this check and its red lines are what say a box is
 * required, and the hint inside a box only says what belongs in it.
 *
 * A model's proposal is deliberately not held to this: `faultbook_propose` writes a draft with no evidence,
 * and with no label at all when it names no pack. AI 先收录、后由人补 -- the row exists so the next
 * person can find it, and the person who edits it fills in what is missing under this same check. Do not
 * "fix" that asymmetry: adding the check to the proposal path would refuse a draft for being a draft.
 */
export function formErrors(form: EntryFormState, solution: string[]): Record<string, string> {
  const found: Record<string, string> = {}
  // Every line is a label and the first one is the most important; there is no separate classification, so
  // the message says what to do rather than what to call it.
  if (!form.tags.trim()) found.tags = '至少填写一行标签，第一行为主标签'
  if (!form.error.trim()) found.error = '填写一行原始错误'
  else if (form.error.trim().length > MAX_TEXT) found.error = `原始错误最多 ${MAX_TEXT} 字`
  if (!form.cause.trim()) found.cause = '填写故障原因'
  else if (form.cause.trim().length > MAX_TEXT) found.cause = `故障原因最多 ${MAX_TEXT} 字`
  if (solution.length === 0) found.solution = '至少填写一步解决方案'
  if (!form.evidence.trim()) found.evidence = '填写依据'
  else if (form.evidence.length > MAX_EVIDENCE) found.evidence = `依据最多 ${MAX_EVIDENCE} 字`
  return found
}

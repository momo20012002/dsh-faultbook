/**
 * The solution editor's behaviour, as plain functions.
 *
 * Kept apart from the component so it can be tested without a DOM (and without pulling react into a test): a
 * paste collapsing into one row, Enter not adding a row, or a deletion losing the caret are the four things
 * that regress, and every one of them is a list operation.
 */

/** The solution as the form keeps them: trimmed, empty rows dropped, in display order. */
export function cleanSteps(solution: string[]): string[] {
  return solution.map((step) => String(step ?? '').trim()).filter(Boolean)
}

/** Pasted text as one row per non-empty line: three log lines become three solution, not one. */
export function splitPastedSteps(text: string): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** Insert one empty row after `index`, and say which row the caret belongs to. */
export function insertStepAfter(solution: string[], index: number): { solution: string[]; focus: number } {
  const next = solution.slice()
  const at = Math.max(0, Math.min(index + 1, next.length))
  next.splice(at, 0, '')
  return { solution: next, focus: at }
}

/** Remove one row; an editor left with nothing keeps one placeholder row. */
export function removeStepAt(solution: string[], index: number): { solution: string[]; focus: number } {
  const next = solution.filter((_, i) => i !== index)
  if (next.length === 0) return { solution: [''], focus: 0 }
  return { solution: next, focus: Math.min(index, next.length - 1) }
}

/** Replace the row being edited with the lines just pasted, one row each. */
export function pasteIntoStep(solution: string[], index: number, text: string): { solution: string[]; focus: number } {
  const lines = splitPastedSteps(text)
  if (lines.length === 0) return { solution, focus: index }
  const next = solution.slice()
  next.splice(index, 1, ...lines)
  return { solution: next, focus: index + lines.length - 1 }
}

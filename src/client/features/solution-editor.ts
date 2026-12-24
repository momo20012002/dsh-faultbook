import { styles } from '../style.js'
import { colors } from '../components.js'
import { h } from '../h.ts'
import { cleanSteps, insertStepAfter, pasteIntoStep, removeStepAt } from './solution.js'
import type { DomEvent } from '../panel-shared.js'

const { useEffect, useRef, useState } = require('react')

/**
 * The solution a fix is made of, one row each.
 *
 * A textarea was the wrong shape for this: a person cannot see where a step begins, an empty last line looks
 * like nothing happened, and the box never grows. Here every step is its own field with a number drawn from
 * its position, so the number is presentation only -- what the form hands on is the step text, never `1. `.
 * The list operations live in `solution.ts`, where they can be tested without a DOM.
 */

export interface StepsEditorProps {
  solution: string[]
  onChange: (solution: string[]) => void
  /** What the fields are called for a screen reader, e.g. `解决步骤`. */
  label: string
  /** True after a save was refused for this field: only then is the empty list worth a red line. */
  invalid?: boolean
  /** The unit in 「第 N 步」 / 「删除第 N 步」: 步 for a solution, 条 for the raw error. */
  unit?: string
  placeholder?: string
  /** Takes the first row's field, so a refused save can bring the cursor back here. */
  inputRef?: { current?: unknown }
}

/**
 * The solution editor: a number, a one-line field and a delete button per row.
 *
 * Enter adds the next step (from any row), a pasted block splits into solution, and the delete button removes one.
 * There is no add button: Enter is the only way a step is added, so the list always draws at least one row --
 * otherwise a new form would have no field to type the first step into.
 *
 * The delete button is hidden until its row is hovered or focused: in a 400px sidebar it would otherwise take
 * a third of every step. It is hidden with `visibility`, so showing it never moves the text.
 */
export function StepsEditor({
  solution,
  onChange,
  label,
  invalid,
  unit = '步',
  placeholder = '填写一步可执行的操作',
  inputRef,
}: StepsEditorProps) {
  // `require('react')` is untyped, so each state type is asserted on the initial value rather than through a
  // generic call, which the compiler rejects on an any-typed function.
  const inputs = useRef([] as Array<HTMLTextAreaElement | null>)
  const [focus, setFocus] = useState(null as { index: number; seq: number } | null)
  const [hovered, setHovered] = useState(null as number | null)
  const [focused, setFocused] = useState(null as number | null)
  const [buttonFocused, setButtonFocused] = useState(null as number | null)

  // A form with no solution opens on one blank row. The 「+ 添加一步」 button used to be the only way to get a first
  // field, so a new form had nowhere to type and Enter had nothing to act on; once the button is gone the row
  // itself is the way in. The blank row is derived, not stored: nothing enters `solution` until a character is
  // typed, and `cleanSteps` still counts an empty line as no step at all.
  const rows = solution.length === 0 ? [''] : solution

  useEffect(() => {
    if (focus === null) return
    const input = inputs.current[focus.index]
    input?.focus()
    const end = input?.value?.length ?? 0
    input?.setSelectionRange?.(end, end)
  }, [focus])

  // Height follows the wrapped text: measuring sets it to `auto` for one frame, and the scroll offset is put
  // back right after so the row does not jump while typing. `rows` covers every step, so a step that gained a
  // word, and a step whose row is new, are both measured.
  useEffect(() => {
    for (const box of inputs.current) {
      if (!box || box.style === undefined) continue
      const top = Number(box.scrollTop) || 0
      box.style.height = 'auto'
      box.style.height = `${Number(box.scrollHeight) || 0}px`
      box.scrollTop = top
    }
  }, [solution])

  const commit = (next: string[], at: number) => {
    onChange(next)
    setFocus({ index: at, seq: Date.now() })
  }

  const row = (value: string, index: number) => {
    const shown = hovered === index || focused === index || buttonFocused === index
    return h(
      'div',
      {
        key: 'step-' + index,
        // The ordinal sits on the first line: a wrapped step is several lines tall, and a number centred down
        // the middle of it no longer reads as the line its step starts on.
        style: { display: 'flex', alignItems: 'flex-start', gap: 4, minHeight: 24 },
        onMouseEnter: () => setHovered(index),
        onMouseLeave: () => setHovered((old: number | null) => (old === index ? null : old)),
      },
      // The ordinal is drawn the way the read views draw it (the row's solution and the trial card): accent,
      // semibold, `${n}.` inside the same monospace face, and sized by its own text. A fixed slot with the
      // number right-aligned was a second, quieter style for the same list -- and it held the plain 11px panel
      // font, so the number did not look like part of the step at all.
      h(
        'span',
        {
          style: {
            flex: '0 0 auto',
            fontSize: 12,
            fontFamily: 'ui-monospace, Consolas, monospace',
            fontWeight: 600,
            color: colors.accent,
            fontVariantNumeric: 'tabular-nums',
          },
          'aria-hidden': true,
        },
        `${index + 1}.`,
      ),
      // The rule belongs to the cell, not to the input: the field and its delete icon are one box, so the button
      // sits at the end of the line instead of hanging past it. The ordinal stays outside, and the box never
      // changes width when the icon appears -- it is hidden with `visibility`, which keeps its 18px.
      h(
        'div',
        {
          style: {
            display: 'flex',
            // The delete icon belongs on the step's first line, beside the ordinal: a wrapped step is taller than
            // the icon, and a centred icon drifts down between two lines instead of marking where the step starts.
            alignItems: 'flex-start',
            gap: 4,
            flex: '1 1 auto',
            minWidth: 0,
            borderBottom: '1px solid rgba(127,127,127,0.25)',
          },
        },
        // A step is a sentence, and a sentence read through a one-line box is a mail slot: it wraps inside the
        // field and the box grows to hold every line it took. Enter still adds the next step, so a line break is
        // never what Enter means here.
        h('textarea', {
          ref: (el: HTMLTextAreaElement | null) => {
            inputs.current[index] = el
            if (index === 0 && inputRef) inputRef.current = el
          },
          className: 'fb-field',
          rows: 1,
          style: {
            ...styles.fieldBare,
            flex: '1 1 auto',
            minWidth: 0,
            padding: '2px 0',
            resize: 'none',
            overflowY: 'hidden',
            lineHeight: '18px',
          },
          'aria-label': `${label} 第 ${index + 1} ${unit}`,
          // What the removed 「写第一步」 sentence used to say, on the row it was talking about.
          placeholder: value === '' ? placeholder : undefined,
          value,
          onFocus: () => setFocused(index),
          onBlur: () => setFocused((old: number | null) => (old === index ? null : old)),
          onChange: (e: DomEvent) => {
            const next = rows.slice()
            next[index] = e.target?.value ?? ''
            onChange(next)
            // The box grows in the same frame as the character that needs the room, not one render later.
            const box = e.current
            if (box && box.style) {
              box.style.height = 'auto'
              box.style.height = `${Number(box.scrollHeight) || 0}px`
            }
          },
          onKeyDown: (e: { key?: string; preventDefault?: () => void }) => {
            if (e.key !== 'Enter') return
            e.preventDefault?.()
            const next = insertStepAfter(rows, index)
            commit(next.solution, next.focus)
          },
          onPaste: (e: { clipboardData?: { getData?: (kind: string) => string }; preventDefault?: () => void }) => {
            const text = e.clipboardData?.getData?.('text') ?? ''
            if (!/[\r\n]/.test(text)) return
            e.preventDefault?.()
            const next = pasteIntoStep(rows, index, text)
            commit(next.solution, next.focus)
          },
        }),
        h(
          'button',
          {
            key: 'drop',
            // An icon, not a button: no frame, no padding of its own, one fixed 18px slot. It takes no width from
            // the row when hidden, and the row's text never moves when it appears.
            className: 'fb-step-del',
            style: {
              border: 'none',
              background: 'transparent',
              padding: 0,
              width: 18,
              height: 18,
              lineHeight: '18px',
              fontSize: 13,
              cursor: 'pointer',
              color: colors.faint,
              visibility: shown ? 'visible' : 'hidden',
            },
            title: `删除第 ${index + 1} ${unit}`,
            'aria-label': `删除第 ${index + 1} ${unit}`,
            // Keep the button alive through the input's blur: without this the row hides on mousedown and the
            // click lands on nothing.
            onMouseDown: (e: { preventDefault?: () => void }) => e.preventDefault?.(),
            onClick: () => {
              const next = removeStepAt(rows, index)
              commit(next.solution, next.focus)
            },
            onFocus: () => setButtonFocused(index),
            onBlur: () => setButtonFocused((old: number | null) => (old === index ? null : old)),
          },
          '×',
        ),
      ),
    )
  }

  const empty = cleanSteps(rows).length === 0

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
    ...rows.map((value: string, index: number) => row(value, index)),
    empty && invalid === true
      ? h('div', { style: { fontSize: 11, color: colors.danger, padding: '2px 0' } }, '至少写一步修复')
      : null,
  )
}

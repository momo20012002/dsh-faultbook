import { styles } from '../style.js'
import { colors } from '../components.js'
import { h } from '../h.ts'
import type { DomEvent } from '../panel-shared.js'
const { useEffect, useRef } = require('react')

/** One line of text, as the box sizes it. */
const LINE = 18

/** The textarea's own 2px top and bottom padding. */
const PAD = 4

/**
 * A text box that grows with what is in it.
 *
 * A fixed 52px box scrolls internally the moment a log is pasted, and the reader then edits a sentence through a
 * mail slot. The box takes as many rows as the text needs, with no ceiling, and `resize: vertical` stays for the
 * one time the guess is wrong.
 */
export function Area(props: {
  value: string
  minRows: number
  placeholder?: string
  label: string
  invalid?: boolean
  inputRef?: { current?: unknown }
  onChange: (value: string) => void
}) {
  const own = useRef(null)
  const ref = props.inputRef ?? own
  useEffect(() => {
    const el = ref.current as {
      style?: Record<string, unknown>
      scrollHeight?: number
      scrollTop?: number
      selectionStart?: number | null
      selectionEnd?: number | null
      setSelectionRange?: (start: number, end: number) => void
    } | null
    if (el === null || el === undefined || el.style === undefined) return
    // Measuring sets height to auto for one frame; the caret and the scroll offset are restored right after so
    // typing in a growing box does not jump.
    const top = Number(el.scrollTop) || 0
    const start = el.selectionStart ?? null
    const end = el.selectionEnd ?? null
    el.style.height = 'auto'
    const min = props.minRows * LINE + PAD
    el.style.height = `${Math.max(Number(el.scrollHeight) || min, min)}px`
    el.scrollTop = top
    if (start !== null && end !== null) el.setSelectionRange?.(start, end)
  }, [props.value, props.minRows])
  return h('textarea', {
    ref,
    // Without rows the browser gives an empty textarea two rows, and the effect below then measures that
    // two-row intrinsic height as if the text needed it.
    rows: props.minRows,
    className: 'fb-resize fb-field',
    style: {
      ...styles.fieldBare,
      display: 'block',
      lineHeight: `${LINE}px`,
      height: props.minRows * LINE + PAD,
      resize: 'vertical',
      ...(props.invalid ? { borderColor: colors.danger } : undefined),
    },
    'aria-label': props.label,
    'aria-invalid': props.invalid ? true : undefined,
    placeholder: props.placeholder,
    value: props.value,
    onChange: (e: DomEvent) => props.onChange(e.target?.value ?? ''),
  })
}

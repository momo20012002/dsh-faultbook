import { ACTION_DANGER, colors } from '../components.js'
import { h } from '../h.ts'

/**
 * The one shape every block of 更多 shares: a header (with an optional action on the right), one
 * sentence saying what the block is for, then its content rows.
 *
 * The three blocks used to each carry their own title row and their own spacing, so the card read as three
 * different screens stacked. These builders are plain markup, not state: the panel's render shim expands
 * builders, not components. Sizes stay at 13 for a block title and 11 for a sentence — the section heading
 * above is 14, and a block must never grow into it.
 */

/** A block header: title at 13, an optional action pinned to the right edge (a 22px header button). */
export function dataBlockHeader(title: string, action?: unknown, note?: unknown) {
  return h(
    'div',
    // The 8px right padding is the action slot: every control lands 17 from the card's edge, not 9.
    { style: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 22, margin: '2px 0 0', paddingRight: 8 } },
    h('span', { style: { fontSize: 13, fontWeight: 600, letterSpacing: 0.3, lineHeight: '18px' } }, title),
    h('span', { style: { flex: '1 1 auto' } }),
    // A caption that belongs to the header without being an action: it sits next to the control on the right.
    note ?? null,
    action ?? null,
  )
}

/** The content row's metrics, exported so a row with its own layout still starts from the same shape. */
export const dataBlockRowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minHeight: 26,
  padding: '1px 8px 1px 0',
  marginTop: 6,
}

/** The content row: one item per row, no divider; height and whitespace do the separating. */
export function dataBlockRow(...children: unknown[]) {
  return h('div', { style: dataBlockRowStyle }, ...children)
}

/** The fold chevron: the same 14px shape and column width the section heading uses. */
export function dataBlockChevron(open: boolean) {
  return h(
    'span',
    {
      style: { width: 14, flex: '0 0 auto', fontSize: 14, lineHeight: 1, color: colors.muted },
    },
    open ? '▾' : '▸',
  )
}

export interface RowButtonOptions {
  /**
   * The element that carries the press. A `span` never takes focus on a pointer press, so the host's global
   * focus ring has nothing to paint; use it for an action a mouse press alone is expected to trigger.
   */
  as?: 'button' | 'span'
  title?: string
  /** For screen readers when the visible label is too short to carry the consequence. */
  ariaLabel?: string
  disabled?: boolean
  /** The second click of a destructive action: same height as the plain one, red text and a red edge. */
  danger?: boolean
  /** Filled colour meant to be the one thing on the row: same box, nothing changes but the paint. */
  filled?: boolean
  onClick?: (event?: RowButtonEvent) => void
  /** A press whose browser focus would leave a ring: stop the default on mousedown. */
  onMouseDown?: (event?: RowButtonEvent) => void
  /** The button was focused again (for instance when its window comes back to the front). */
  onFocus?: (event?: RowButtonEvent) => void
  /** Rendered inside the button instead of the plain label (a width-stable label group, for instance). */
  content?: unknown
  /** A class on the button itself, when one rule suppresses its focus ring (see panel.ts). */
  className?: string
  /** Size a button that has to fill a slot the block decides (a shared action column, for instance). */
  style?: Record<string, unknown>
}

/** The slice of a click event a row button needs to tell a pointer press from the keyboard. */
export interface RowButtonEvent {
  detail?: number
  currentTarget?: { blur?: () => void } | null
  preventDefault?: () => void
}

/**
 * A button inside a content row: 11px and 20px tall, two pixels shorter than a header action, so position and
 * size carry the hierarchy. Colour is saved for the one destructive state, and even then only as words and an
 * edge: a filled box at this size drops a block of colour into a line of small type, which reads heavier than
 * every action above it and wider than the words inside it.
 */
export function rowButton(label: string, options: RowButtonOptions = {}) {
  const {
    as = 'button',
    title,
    ariaLabel,
    disabled = false,
    danger = false,
    filled = false,
    onClick,
    onMouseDown,
    onFocus,
    content,
    className,
    style,
  } = options
  const accent = filled || danger
  const tag = as === 'span' ? 'span' : 'button'
  const buttonStyle = {
    fontSize: 11,
    lineHeight: '16px',
    padding: '1px 6px',
    borderRadius: 5,
    border: `1px solid ${accent ? ACTION_DANGER : 'rgba(127,127,127,0.45)'}`,
    background: filled ? ACTION_DANGER : 'transparent',
    color: filled ? '#fff' : danger ? ACTION_DANGER : 'inherit',
    fontWeight: accent ? 600 : 400,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    fontFamily: 'inherit',
    whiteSpace: 'nowrap',
    flex: '0 0 auto',
    ...(as === 'span' ? { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } : {}),
    ...style,
  }
  return h(
    tag,
    {
      style: buttonStyle,
      ...(as === 'span'
        ? {
            role: 'button',
            tabIndex: -1,
            'aria-disabled': disabled ? true : undefined,
          }
        : { disabled }),
      title,
      'aria-label': ariaLabel,
      ...(className ? { className } : {}),
      onClick: (event?: RowButtonEvent) => {
        if (disabled) return
        onClick?.(event)
      },
      ...(onMouseDown ? { onMouseDown: (event?: RowButtonEvent) => onMouseDown(event) } : {}),
      ...(onFocus ? { onFocus: (event?: RowButtonEvent) => onFocus(event) } : {}),
    },
    content ?? label,
  )
}

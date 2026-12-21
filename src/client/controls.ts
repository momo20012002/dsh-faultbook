import { ACTION_PRIMARY, colors, field } from './components.js'
import type { DomEvent } from './panel-shared.js'
const { createElement: h, useEffect, useRef, useState } = require('react')

/**
 * Capsule choice for a small set of named states: every label lives inside the pill, the chosen half
 * carries the accent. Used instead of a native select, whose popup the shell draws in its own colours
 * and which therefore cannot be made legible from here at all.
 */
export function Segmented({
  value,
  options,
  onChange,
  title,
}: {
  value?: string
  options: { value: string; label: string; title?: string; disabled?: boolean }[]
  onChange?: (value: string) => void
  title?: string
}) {
  return h(
    'div',
    {
      title,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        flex: '0 0 auto',
        padding: 2,
        gap: 2,
        borderRadius: 999,
        border: `1px solid ${colors.border}`,
        background: colors.bg2,
      },
    },
    options.map((option) => {
      const active = option.value === value
      return h(
        'button',
        {
          key: option.value,
          type: 'button',
          disabled: option.disabled,
          'aria-pressed': active,
          title: option.title === undefined ? option.label : option.title,
          onClick: () => {
            if (!option.disabled && !active && onChange) onChange(option.value)
          },
          style: {
            // The shell's own control size: 13 at weight 500, which sits under a 14px label and above a
            // 12px description, giving the control a level of its own instead of one flat size.
            border: 'none',
            borderRadius: 999,
            padding: '4px 10px',
            fontSize: 13,
            fontWeight: 500,
            lineHeight: 1.4,
            font: 'inherit',
            whiteSpace: 'nowrap',
            transition: 'background .15s, color .15s',
            background: active ? ACTION_PRIMARY : 'transparent',
            color: active ? '#fff' : colors.muted,
            cursor: option.disabled || active ? 'default' : 'pointer',
            opacity: option.disabled ? 0.5 : 1,
          },
        },
        option.label,
      )
    }),
  )
}

/**
 * The anchored sheet the header's gear opens: the shell's surface for a set-once preference, hung under
 * the row that opened it and bounded by whatever width the column offers.
 *
 * A press outside closes it instead of a scrim, for the reason `Dropdown` gives below: this panel's root
 * carries a backdrop-filter, so it is the containing block for position:fixed children and a
 * "full-screen" scrim would cover only the panel — a press beside it would leave the sheet open.
 *
 * `ignore` names the control that opened it. That press belongs to the opener, which toggles the sheet
 * shut itself; without this the outside-press close would unmount the sheet and the opener's toggle
 * would immediately reopen it, leaving the button unable to dismiss what it opened.
 * @param onClose - called on a press outside both the sheet and the opener.
 * @param ignore - ref to the opener's element.
 */
export function Popover({
  label,
  onClose,
  ignore,
  returnFocus,
  width,
  children,
}: {
  label?: string
  onClose?: () => void
  ignore?: { current?: { contains?: (node: unknown) => boolean } | null }
  returnFocus?: { current?: unknown }
  width?: number | string
  children?: unknown
}) {
  const boxRef = useRef(null as { contains?: (node: unknown) => boolean } | null)
  const sheetRef = useRef(
    null as { focus?: () => void; querySelector?: (selector: string) => { focus?: () => void } | null } | null,
  )
  useEffect(() => {
    const sheet = sheetRef.current
    const first = sheet?.querySelector?.(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    first?.focus?.()
    return () => {
      const target = returnFocus?.current as { focus?: () => void } | undefined
      if (target?.focus) target.focus()
    }
  }, [returnFocus])
  useEffect(() => {
    if (!onClose) return undefined
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    if (!onClose) return undefined
    const onDown = (e: Event) => {
      const box = boxRef.current
      const opener = ignore && ignore.current
      if (opener && opener.contains && opener.contains(e.target)) return
      if (box && !box.contains(e.target)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose, ignore])
  // The wrapper stays unpositioned on purpose: the sheet below anchors to the caller's own relative box.
  return h(
    'div',
    { ref: boxRef },
    h(
      'div',
      {
        ref: sheetRef,
        role: label ? 'dialog' : undefined,
        'aria-label': label,
        style: {
          position: 'absolute',
          right: 0,
          top: '100%',
          marginTop: -6,
          width: width ?? 'min(322px, 100%)',
          maxHeight: 'calc(100vh - 96px)',
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          zIndex: 21,
          boxSizing: 'border-box',
          background: colors.sheet,
          border: `1px solid ${colors.border}`,
          borderRadius: 10,
          padding: 10,
          boxShadow: 'var(--dsw-shadow-lv3, 0 8px 24px rgba(0,0,0,.45))',
        },
      },
      children,
    ),
  )
}

/** The same chevron the sibling plugin draws, so the two panels' controls look alike. */
const CHEVRON =
  '<svg viewBox="0 0 1024 1024" width="14" height="14" fill="currentColor" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M256 384l256 256 256-256H256z"/></svg>'

/**
 * A dropdown that can also be typed into.
 *
 * A free-form path has no enumerable set and a menu alone would take
 * typing away. The list still picks; the chevron becomes a click target of its own so typing and opening
 * stay separate gestures. Closing is on an outside press rather than a scrim, because this panel's root
 * carries a backdrop-filter and a "full-screen" scrim would cover only the panel.
 */
export function Dropdown({
  value,
  placeholder,
  options,
  onChange,
  editable,
  title,
  width,
  label,
  height,
  chevron: showChevron = true,
  compact = false,
  flush = false,
}: {
  value?: string
  placeholder?: string
  options: { value: string; label: string }[]
  onChange?: (v: string) => void
  editable?: boolean
  title?: string
  /** The accessible name; the visible title is not reliable across screen readers. */
  label?: string
  /** How much of the row the control takes; a table cell offers all of it, a toolbar only what it needs. */
  width?: number | string
  /** A fixed box height, for a row whose neighbour is a button that must line up with it. */
  height?: number
  /**
   * Whether the chevron is drawn. On by default: it is the only thing that says a box opens a list. A dense row
   * of two-word pickers turns it off and keeps the narrower box, where the arrow's 20px cost more than the hint
   * it gave -- the border, the pointer cursor and the tooltip still say the same thing.
   */
  chevron?: boolean
  /**
   * Sized like a heading button rather than like a field: 24 high, 8px side padding, and as wide as its own text.
   *
   * A heading's controls end on one edge. A picker carrying a fixed 76 sits wider or narrower than the two-word
   * buttons beside it, so the row's right edge comes out ragged -- and a control that is a different size for no
   * reason reads as a different kind of thing. Off by default: a picker in a form is a field, and fields fill.
   */
  compact?: boolean
  /**
   * No frame of its own: a picker that shares an input group's outer border. The group draws the box and the
   * divider; the picker only stretches to its height and shows its label and chevron.
   */
  flush?: boolean
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  const boxRef = useRef(null as { contains?: (node: unknown) => boolean } | null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e: Event) => {
      const box = boxRef.current
      if (box && !box.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const chevron = (rotate: boolean, style: Record<string, unknown>, onClick?: () => void, size = 14) =>
    h('span', {
      style: {
        ...style,
        display: 'inline-flex',
        alignItems: 'center',
        color: colors.faint,
        transform: rotate ? 'rotate(180deg)' : 'none',
        transition: 'transform .12s',
      },
      onClick,
      dangerouslySetInnerHTML: {
        __html: CHEVRON.replace('width="14" height="14"', `width="${size}" height="${size}"`),
      },
    })
  return h(
    'div',
    {
      ref: boxRef,
      style: compact
        ? // As wide as its own label, like the buttons beside it -- unless a width is named, which is how a picker
          // under a wider row above it lines its left edge up with that row's first word.
          { position: 'relative', display: 'inline-block', width: width ?? 'auto', flex: '0 0 auto' }
        : flush
          ? {
              position: 'relative',
              width: width ?? '100%',
              flex: '0 0 auto',
              display: 'flex',
              alignItems: 'stretch',
            }
          : { position: 'relative', width: width ?? '100%', flex: '0 0 auto' },
    },
    editable
      ? h('input', {
          className: 'fb-field',
          // border-box explicitly: with content-box the width plus this padding pushed the field past the cell.
          style: {
            ...field,
            display: 'block',
            boxSizing: 'border-box',
            paddingRight: 26,
            color: colors.fg,
            width: '100%',
            textAlign: 'left',
            // The vertical padding goes when a height is asked for: with border-box, 28 - 2 borders - 12 padding
            // would leave 14px for a 12px line and clip it.
            ...(height === undefined ? undefined : { height, paddingTop: 0, paddingBottom: 0 }),
          },
          value: value ?? '',
          placeholder: placeholder || '选择…',
          title: title || placeholder,
          'aria-label': label || title || placeholder,
          spellCheck: false,
          onChange: (e: DomEvent) => {
            if (onChange) onChange(String(e.target?.value ?? ''))
          },
          onKeyDown: (e: DomEvent) => {
            if (e.key === 'Escape' && open) {
              e.stopPropagation?.()
              setOpen(false)
            }
          },
        })
      : h(
          'button',
          {
            style: compact
              ? {
                  // The heading button's box, borrowed whole: 24 high, 8px a side, 11px type on a 22px line.
                  // Anything less and the picker stands a pixel off the two buttons it lines up with. The width
                  // fills its wrapper: with a width named, the button is that wide and the label sits at its left.
                  display: 'flex',
                  alignItems: 'center',
                  boxSizing: 'border-box',
                  width: '100%',
                  height: 24,
                  padding: '0 8px',
                  lineHeight: '22px',
                  fontSize: 11,
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  background: colors.bg2,
                  color: colors.fg,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }
              : {
                  ...field,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  color: colors.fg,
                  cursor: 'pointer',
                  width: '100%',
                  ...(flush
                    ? {
                        height: '100%',
                        padding: '0 6px',
                        fontSize: 12,
                        lineHeight: '16px',
                        background: 'transparent',
                        border: 'none',
                        borderRadius: 0,
                        borderLeft: `1px solid ${colors.border}`,
                      }
                    : height === undefined
                      ? undefined
                      : { height, paddingTop: 0, paddingBottom: 0 }),
                },
            title: title || (current ? current.label : placeholder),
            'aria-label': label || title || placeholder,
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            onClick: () => setOpen((o: boolean) => !o),
            onKeyDown: (e: DomEvent) => {
              if (e.key === 'Escape' && open) {
                e.stopPropagation?.()
                setOpen(false)
              }
            },
          },
          h(
            'span',
            { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            current ? current.label : placeholder || '选择…',
          ),
          // Inside the error, at its right end: a sibling of the button is laid out on the next line.
          showChevron
            ? chevron(
                open,
                flush ? { marginLeft: 2, flex: '0 0 auto' } : { marginLeft: 6, flex: '0 0 auto' },
                undefined,
                flush ? 10 : 14,
              )
            : null,
        ),
    editable
      ? chevron(
          open,
          {
            position: 'absolute',
            right: 4,
            top: 0,
            bottom: 0,
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 4px',
            cursor: 'pointer',
          },
          () => setOpen((o: boolean) => !o),
        )
      : null,
    open
      ? h(
          'div',
          {
            role: 'listbox',
            'aria-label': label || title || placeholder || '选项',
            style: {
              position: 'absolute',
              zIndex: 10,
              left: 0,
              // Attached to the box: the list's top edge meets the box's bottom edge, no gap and no second
              // frame, so it reads as one control opening downward.
              top: '100%',
              boxSizing: 'border-box',
              // Never narrower than the box it opens from, and never narrower than its longest option: the
              // four-character labels wrapped inside a 64px box read as stacked single characters.
              minWidth: '100%',
              width: 'max-content',
              maxWidth: 240,
              whiteSpace: 'nowrap',
              overflowX: 'hidden',
              // The list sits over rows of other text: an opaque surface keeps that text from showing through
              // the menu and reading as part of its options.
              background: colors.solid,
              borderRadius: '0 0 6px 6px',
              padding: 2,
              boxShadow: 'var(--dsw-shadow-lv3, 0 6px 18px rgba(0,0,0,.5))',
              maxHeight: 200,
              overflowY: 'auto',
            },
          },
          options.map((o) =>
            h(
              'div',
              {
                key: o.value,
                role: 'option',
                'aria-selected': o.value === value,
                style: {
                  padding: '2px 8px',
                  borderRadius: 4,
                  cursor: 'pointer',
                  // Same 12 as the box it opens from (输入关键词) and the 筛选 / 查询 buttons beside it.
                  fontSize: 12,
                  textAlign: 'center',
                  background: o.value === value ? colors.accentSoft : 'transparent',
                  color: colors.fg,
                },
                title: o.value,
                onClick: () => {
                  if (onChange) onChange(o.value)
                  setOpen(false)
                },
                onMouseEnter: (e: DomEvent) => {
                  if (e.currentTarget?.style) e.currentTarget.style.background = colors.accentSoft
                },
                onMouseLeave: (e: DomEvent) => {
                  if (e.currentTarget?.style)
                    e.currentTarget.style.background = o.value === value ? colors.accentSoft : 'transparent'
                },
              },
              o.label,
            ),
          ),
        )
      : null,
  )
}

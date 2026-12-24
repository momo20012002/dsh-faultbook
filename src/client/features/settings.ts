import { colors } from '../components.js'
import { h } from '../h.ts'

/**
 * One bordered block inside 更多.
 *
 * The panel's first-level sections are separated by a rule, and a rule inside a rule reads as a table.
 * Each of the section's three blocks (改动 / 回收站 / 高级) instead gets its own frame, so the blocks are
 * told apart by shape rather than by another line.
 *
 * The frame sits on the host's own layer colour, one step above the panel background, so the block reads as
 * a surface instead of as a rectangle drawn on the page. It is the same token the rest of the plugin uses,
 * which keeps the block correct in the light theme too.
 */
export function dataCard(...children: unknown[]) {
  return h(
    'div',
    {
      style: {
        background: colors.surface,
        border: '1px solid rgba(127,127,127,0.22)',
        borderRadius: 8,
        padding: '6px 9px',
        marginBottom: 8,
      },
    },
    ...children,
  )
}

/**
 * A row drawn as a bar, the same construction 使用情况 uses for a measured fact: a tinted strip, rounded,
 * label on the left, control on the right. Rows inside a data card need this because the card's own frame
 * is one step too far up to separate them.
 */
export const barStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  padding: '5px 8px',
  marginBottom: 4,
  borderRadius: 6,
  background: 'rgba(127,127,127,0.09)',
}

export function BarRow(...children: unknown[]) {
  return h('div', { style: barStyle }, ...children)
}

/**
 * One settings row: the label, one short hint beside it, the control on the right. Nothing else.
 *
 * The sheet used to carry no explanation on screen at all — every sentence lived in the row's tooltip, which
 * turned out to be the same as not writing it: a reader cannot hover what they cannot name. So the clause is
 * on screen, and the sheet is wide enough (see the popover's width) to keep it on the label's own line.
 *
 * A row states its label and what the setting does; it does not also report its own state (已关闭, 重启生效,
 * 86/30). That is what the control shows — a switch reads 开 or 关 by itself — and the rest of it belongs in the
 * tooltip, which carries the running count, the cost and the restart.
 */
function rowShape(label: string, control: unknown, parts: { title?: string; hint?: string } = {}) {
  const { title, hint } = parts
  return h(
    'div',
    {
      title: title || hint || label,
      style: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 26, padding: '1px 0' },
    },
    h(
      'span',
      { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 6 } },
      h('span', { style: { flex: '0 0 auto', fontSize: 13 } }, label),
      // One line, ellipsised rather than wrapped: a sentence that folds onto a second row turns a settings
      // list back into prose.
      hint
        ? h(
            'span',
            {
              style: {
                flex: '0 1 auto',
                minWidth: 0,
                fontSize: 11,
                color: colors.faint,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            hint,
          )
        : null,
    ),
    h('span', { style: { display: 'flex', alignItems: 'center', gap: 5, flex: '0 0 auto' } }, control),
  )
}

/** A settings row whose hint beside the label says what it does, with `tip` holding the rest. */
export function tipRow(label: string, control: unknown, tip: string, hint?: string) {
  return rowShape(label, control, { title: tip, hint })
}

/** A pill switch: the same control the panel uses elsewhere, without the 开/关 word. */
export function Switch({ on, title, onClick }: { on: boolean; title: string; onClick: () => void }) {
  return h(
    'button',
    {
      style: {
        position: 'relative',
        width: 32,
        height: 18,
        // Border inside the box, like every other control that ends a heading row. Without it the 1px edge is
        // added outside, so the switch sat 2px further right than the button below it and the two rows' right
        // edges did not meet.
        boxSizing: 'border-box' as const,
        padding: 0,
        borderRadius: 999,
        cursor: 'pointer',
        background: on ? colors.accent : 'transparent',
        border: `1px solid ${on ? colors.accent : 'rgba(148,163,184,.35)'}`,
      },
      title,
      'aria-label': title,
      'aria-pressed': on,
      onClick,
    },
    h('span', {
      style: {
        position: 'absolute',
        // The track's inside is 30 x 16 once the 1px border is part of the box, so a 12px knob with 2px of air
        // sits at 2 (off) or 30 - 12 - 2 = 16 (on), and 2 down from the inside top edge.
        top: 2,
        left: on ? 16 : 2,
        width: 12,
        height: 12,
        borderRadius: '50%',
        background: on ? '#fff' : colors.muted,
        transition: 'left .12s ease',
      },
    }),
  )
}

/**
 * A number with its unit, drawn as one box the same size as the switch beside it.
 *
 * The unit lives inside the box: outside it, the field and the 条 were two boxes of different widths, and
 * the pair stopped lining up with the 60px switch on the rows below.
 */
export function NumberField({
  value,
  unit = '条',
  maxLength = 4,
  min = 1,
  max,
  width = 60,
  title,
  onChange,
}: {
  value: number
  unit?: string
  maxLength?: number
  min?: number
  max?: number
  width?: number
  title: string
  onChange: (next: number) => void
}) {
  return h(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        boxSizing: 'border-box' as const,
        flex: '0 0 auto',
        width,
        height: 24,
        padding: '0 4px 0 6px',
        borderRadius: 5,
        border: '1px solid rgba(127,127,127,0.45)',
        background: 'transparent',
      },
      title,
    },
    h('input', {
      className: 'fb-field',
      // Text, not `type=number`: the number input draws stepper arrows that eat a third of a 44px field.
      type: 'text',
      inputMode: 'numeric',
      maxLength,
      style: {
        flex: '1 1 auto',
        minWidth: 0,
        border: 0,
        background: 'transparent',
        color: 'inherit',
        caretColor: 'currentColor',
        padding: 0,
        textAlign: 'center',
        fontSize: 12,
      },
      value: String(value),
      onChange: (ev: { target?: { value?: string } }) => {
        const raw = String(ev.target?.value ?? '').trim()
        // A cleared field is not zero: "not set yet" must not become a real 0.
        if (!/^\d+$/.test(raw) || Number(raw) < min) return
        if (max !== undefined && Number(raw) > max) return
        onChange(Number(raw))
      },
    }),
    h('span', { style: { flex: '0 0 auto', fontSize: 11, color: colors.faint } }, unit),
  )
}

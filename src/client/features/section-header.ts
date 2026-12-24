import { styles } from '../style.js'
import { colors, btnGhost } from '../components.js'
import { h } from '../h.ts'

/**
 * The one heading shape every section uses.
 *
 * Three sections had grown three versions of the same row: the count capsule carried `条` in two places and
 * `条 · 已确认` in the third, the buttons were 20px here and 26px there, and the right edges never lined up. A
 * reader scanning top-down should not have to re-learn the row each time, so the shape lives in one place.
 *
 * The heading also states the view: a filter and a non-default order show up as capsules beside the count, so
 * "12 of 86, only build, ordered by hits" is readable without opening the toolbar.
 */

/** Every header button is the same box, so the right edges line up across sections. */
export const headerBtn = {
  ...btnGhost,
  height: 24,
  padding: '0 8px',
  lineHeight: '22px',
  boxSizing: 'border-box' as const,
}

export interface HeaderTag {
  label: string
  title: string
  /** Present when the capsule can be taken off by clicking it. */
  onClick?: () => void
}

export interface SectionHeaderProps {
  title: string
  /** Chevron state; omit to render a heading that cannot fold. */
  open?: boolean
  onToggle?: () => void
  toggleTitle?: string
  /** The count capsule, already worded for this section (`4 条待处理`, `12 条问法`, `86 条`). */
  count?: string
  /** What the count means, when a number alone could be read as a different total. */
  countTitle?: string
  /** The current view: a filter, a non-default order. Falsy entries are skipped. */
  tags?: (HeaderTag | false | null | undefined)[]
  /** Something that belongs beside the count itself (how many rows are ticked), rendered right after it. */
  afterCount?: unknown
  actions?: unknown[]
}

/**
 * Build the heading itself.
 *
 * A plain builder rather than a component, like `BarRow` next door: a heading is markup, not state, and the
 * panel's render shim only expands builders.
 */
export function sectionHeader(props: SectionHeaderProps) {
  const { title, open, onToggle, toggleTitle, count, countTitle, tags = [], actions = [] } = props
  const chevron = h(
    'span',
    { style: { width: 14, flex: '0 0 auto', fontSize: 14, lineHeight: 1, color: colors.muted } },
    open ? '▾' : '▸',
  )
  const label = h('span', { style: { fontSize: 14, fontWeight: 600, letterSpacing: 0.3 } }, title)
  return h(
    'div',
    { style: { ...styles.row, flexWrap: 'wrap', marginBottom: 0, minHeight: 26 } },
    onToggle
      ? h(
          'button',
          {
            type: 'button',
            'aria-expanded': open,
            title: toggleTitle ?? (open ? `收起${title}` : `展开${title}`),
            onClick: onToggle,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              margin: 0,
              padding: 0,
              background: 'transparent',
              border: 0,
              cursor: 'pointer',
              color: 'inherit',
              font: 'inherit',
            },
          },
          chevron,
          label,
        )
      : h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, chevron, label),
    count ? h('span', { style: { ...styles.pill, color: colors.faint }, title: countTitle }, count) : null,
    props.afterCount ?? null,
    ...tags
      .filter((tag): tag is HeaderTag => Boolean(tag))
      .map((tag, index) =>
        h(
          'span',
          {
            key: `tag-${index}`,
            style: {
              ...styles.pill,
              flex: '0 0 auto',
              color: colors.muted,
              cursor: tag.onClick ? 'pointer' : 'default',
            },
            title: tag.title,
            ...(tag.onClick ? { role: 'button', tabIndex: 0, onClick: tag.onClick } : undefined),
          },
          tag.label,
        ),
      ),
    h('span', { style: { flex: '1 1 auto' } }),
    ...actions,
  )
}

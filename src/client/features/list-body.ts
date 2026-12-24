import { styles } from '../style.js'
import { colors } from '../components.js'
import { h } from '../h.ts'
import { ListRow, Pager } from '../entry-views.js'
import type { Card, Entry } from '../panel-shared.js'

export interface ListBodyProps {
  open: boolean
  all: number
  listed: Entry[]
  expanded: Set<number>
  current: number
  pageSize: number
  pages: number
  editing: boolean
  picked: Set<number>
  cardFor: (id: number) => Card | undefined
  onExpand: () => void
  onToggle: (id: number) => void
  onPick: (id: number) => void
  onEdit: (card: Card) => void
  onPage: (page: number) => void
}

/** The confirmed rows, their empty/collapsed states, and the pager. */
export function ListBody(props: ListBodyProps) {
  const {
    open,
    all,
    listed,
    expanded,
    current,
    pageSize,
    pages,
    editing,
    picked,
    cardFor,
    onToggle,
    onPick,
    onEdit,
    onPage,
  } = props
  // Folded: the heading keeps the count and the chevron, so there is no second "collapsed" row to say it.
  if (!open) return null
  if (all === 0) {
    // One line, no plate and no block padding: with the controls gone a padded box is an empty band under the
    // heading, and the sentence sits right where the first row would.
    return h('p', { style: { ...styles.faint, color: colors.muted, margin: '2px 0 6px' } }, '暂无已确认结论')
  }
  if (listed.length === 0) return h('p', { style: { ...styles.faint, color: colors.muted } }, '无匹配条目。')
  return h(
    'div',
    {},
    h(
      'ul',
      { style: { ...styles.list, marginBottom: 4 } },
      listed.map((entry: Entry, index: number) => {
        const isOpen = expanded.has(entry.id)
        return h(ListRow, {
          key: entry.id,
          entry,
          index,
          offset: current * pageSize,
          open: isOpen,
          onToggle: () => onToggle(entry.id),
          editing,
          picked: picked.has(entry.id),
          onPick: () => onPick(entry.id),
          detail: isOpen ? cardFor(entry.id) : undefined,
          // Same rule as the queue: a single page closes on the block's divider, not on its own edge.
          last: index === listed.length - 1 && pages <= 1,
          onEditField: editing
            ? () => {
                const card = cardFor(entry.id)
                if (card) onEdit(card)
              }
            : undefined,
          // No controls under the detail: the row's jobs are copying its text and reading it. Category and
          // API level are set in the full form, and retiring is done in bulk from the edit bar.
          titles: { open: '收起解决方案', closed: '展开解决方案' },
        })
      }),
    ),
    pages > 1
      ? h(Pager, {
          page: current,
          pages,
          label: `第 ${current + 1} / ${pages} 页`,
          onChange: onPage,
        })
      : null,
  )
}

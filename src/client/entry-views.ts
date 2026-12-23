import { styles } from './style.js'
import { colors } from './components.js'
import { pressToggles } from './press.js'
import { WAITING } from '../domain/state.ts'
import type { Card, DomEvent, Entry } from './panel-shared.js'
import { EntryTable } from './entry-table.js'
const { createElement: h, useRef } = require('react')

export function EntryLine({
  entry: e,
  note,
  addedSolution,
}: {
  entry: Entry
  note?: string
  /** How many solution a waiting proposal would add; the waiting list passes it, the fault list never has one. */
  addedSolution?: number
}) {
  return h(
    'div',
    { style: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, marginBottom: 2 } },
    // The wording is the anchor now. It keeps every pixel it can and truncates at the end, because the text
    // a reader scans for is the error itself.
    h(
      'span',
      {
        style: {
          flex: '1 1 0',
          minWidth: 0,
          fontSize: 13,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
        title: e.error,
      },
      e.error,
    ),
    // Every row shows its count, zero and one included: a blank cell reads as "no count yet", not "never hit".
    // Same fixed right column, so nothing shifts as the number grows.
    h(
      'span',
      {
        style: {
          fontSize: 11,
          // Just the text's width: the old fixed 56px was for「命中 N 次」, and once「命中」went the
          // column kept its width and left a gap between the column and the wording's ellipsis.
          flex: '0 0 auto',
          whiteSpace: 'nowrap',
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
          color: colors.faint,
        },
        title: `被查询命中 ${e.hitCount} 次`,
      },
      `${e.hitCount} 次`,
    ),
    // How much of a waiting proposal is new, visible without opening the row: the count is what a reader
    // decides on, and the card is already warmed for the page, so this costs no extra read.
    Number(addedSolution) > 0
      ? h(
          'span',
          {
            style: { ...styles.pill, flex: '0 0 auto' },
            title: `展开查看新增步骤及插入位置`,
          },
          `提议 +${addedSolution} 步`,
        )
      : null,
    // The same courtesy for the other kind of waiting change: a row whose only pending change is a wording would
    // otherwise read as an empty row in the queue.
    String(e.pendingWording ?? '').trim()
      ? h('span', { style: { ...styles.pill, flex: '0 0 auto' }, title: '展开可查看这条新问法' }, '提议 +1 问法')
      : null,
    // A waiting cause, same courtesy: the only pending change a row has may be this one, and a row that carries
    // it must not read as an empty row in the queue.
    String(e.pendingCause ?? '').trim()
      ? h('span', { style: { ...styles.pill, flex: '0 0 auto' }, title: '展开可查看待确认的原因' }, '提议 +1 原因')
      : null,
    typeof e.pendingEvidence === 'string' && e.pendingEvidence.trim() !== ''
      ? h('span', { style: { ...styles.pill, flex: '0 0 auto' }, title: '展开可查看待确认的依据' }, '提议 +1 依据')
      : null,
    // The third kind of waiting change, same courtesy: a row whose only pending change is a label must not read
    // as an empty row in the queue.
    Array.isArray(e.pendingTags) && e.pendingTags.length > 0
      ? h(
          'span',
          { style: { ...styles.pill, flex: '0 0 auto' }, title: '展开可查看新增标签' },
          `提议 +${e.pendingTags.length} 标签`,
        )
      : null,
    note
      ? h(
          'span',
          { style: { ...styles.pill, flex: '0 0 auto', color: colors.danger, borderColor: colors.danger } },
          note,
        )
      : null,
  )
}

/** The pager both lists use: the number on the row's centre line, the two text buttons at its right. */
export function Pager({
  page,
  pages,
  label,
  onChange,
}: {
  page: number
  pages: number
  label?: string
  onChange: (page: number) => void
}) {
  if (pages <= 1) return null
  // Three tracks with two equal flexible sides put the number on the row's exact centre line: with the
  // older flex pair the buttons' intrinsic width could take more than half, which shifted it left.
  return h(
    'div',
    {
      style: {
        ...styles.row,
        marginBottom: 0,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
        alignItems: 'center',
        gap: 6,
      },
    },
    h('span', {}),
    h(
      'span',
      { style: { ...styles.faint, textAlign: 'center', lineHeight: '18px' } },
      label ?? '第 ' + (page + 1) + ' / ' + pages + ' 页',
    ),
    h(
      'span',
      { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
      h(
        'button',
        {
          style: { ...styles.btn, opacity: page === 0 ? 0.45 : 1 },
          title: page === 0 ? '已是第一页' : '上一页',
          disabled: page === 0,
          onClick: () => onChange(Math.max(0, page - 1)),
        },
        '上一页',
      ),
      h(
        'button',
        {
          style: { ...styles.btn, opacity: page >= pages - 1 ? 0.45 : 1 },
          title: page >= pages - 1 ? '已是最后一页' : '下一页',
          disabled: page >= pages - 1,
          onClick: () => onChange(Math.min(pages - 1, page + 1)),
        },
        '下一页',
      ),
    ),
  )
}

/**
 * One row of either list: the tick in edit mode, the number, and the line that opens into its card.
 *
 * Both lists draw this, so the number gutter, the keyboard toggle and the tick's "do not open the row"
 * behaviour are written once. What differs is only what each list puts on the solution row -- an increment
 * action -- and that arrives as `actions`. A waiting row's instant rides on its card and opens as a pill
 * on the labels line, the same as a confirmed row's.
 */
export function ListRow(props: {
  entry: Entry
  index: number
  offset: number
  open: boolean
  onToggle: () => void
  editing: boolean
  picked: boolean
  onPick: () => void
  detail?: Card
  actions?: unknown
  onEditField?: () => void
  editFieldTitle?: string
  /** Handed to the open card: throw away the increment it is showing. */
  onDiscard?: () => void
  titles?: { open: string; closed: string }
  /** How many solution a waiting proposal adds; drawn on the collapsed line so the row says so without opening. */
  addedSolution?: number
  extra?: unknown
  /** Last row of a list with no pager under it: the block's own rule closes the list, so the row drops its edge. */
  last?: boolean
}) {
  const entry = props.entry
  const number = props.offset + props.index + 1
  const titles = props.titles ?? { open: '收起这一条', closed: '展开这一条' }
  const press = useRef({ at: 0, x: 0, y: 0, moved: false })
  const beginPress = (ev: DomEvent) => {
    const point = ev?.touches?.[0] ?? ev ?? {}
    press.current = { at: Date.now(), x: Number(point.clientX) || 0, y: Number(point.clientY) || 0, moved: false }
  }
  const movePress = (ev: DomEvent) => {
    if (!press.current.at) return
    const point = ev?.touches?.[0] ?? ev ?? {}
    if (Math.abs((Number(point.clientX) || 0) - press.current.x) > 6) press.current.moved = true
    if (Math.abs((Number(point.clientY) || 0) - press.current.y) > 6) press.current.moved = true
  }
  const tryToggle = () => {
    const held = press.current.at === 0 ? 0 : Date.now() - press.current.at
    const hadPress = press.current.at !== 0
    const allowed = pressToggles(held, press.current.moved, hadPress)
    press.current = { at: 0, x: 0, y: 0, moved: false }
    if (allowed) props.onToggle()
  }
  return h(
    'li',
    {
      key: entry.id,
      className: 'fb-row',
      style: props.last
        ? { ...(props.editing ? styles.itemEdit : styles.item), borderBottom: 'none' }
        : props.editing
          ? styles.itemEdit
          : styles.item,
      // Closed, the whole row opens it, so the row says 展开. Open, a click only selects text -- folding is the
      // number's job -- so the row must not promise 收起; that hint belongs to the number alone.
      title: props.open ? '正文可选中复制；点击行首编号收起' : titles.closed,
      tabIndex: 0,
      // The number button keeps its own keyboard handling; the row answers only when focus is on the row.
      onKeyDown: (ev: DomEvent) => {
        const onControl = ev?.target && String(ev.target.tagName ?? '').toUpperCase() === 'BUTTON'
        if (onControl) return
        if ((ev.key === 'Enter' || ev.key === ' ') && !props.open) {
          if (ev.preventDefault) ev.preventDefault()
          props.onToggle()
        } else if (ev.key === 'Escape' && props.open) {
          if (ev.preventDefault) ev.preventDefault()
          props.onToggle()
        }
      },
      onPointerDown: beginPress,
      onPointerMove: movePress,
      onTouchStart: beginPress,
      onTouchMove: movePress,
      // Closed, the whole row is the way in: there is nothing on it to select yet. Open, the body holds text
      // worth selecting, so folding is left to the number alone.
      onClick: props.open ? undefined : tryToggle,
    },
    props.editing
      ? h(
          // The tick gets its own cell, and that cell swallows the row's gestures: a click landing in the tick
          // column beside the box used to open the row instead of ticking it.
          'span',
          {
            style: {
              display: 'inline-flex',
              // On the row's first line, level with the number: an open row is taller than the window, and a tick
              // centred down that height pointed at no particular line of it.
              alignItems: 'flex-start',
              // Centred across, not left-aligned: the row has no left padding, so a box pushed to the column's
              // start sat flush against the panel's edge. The column is wider than the box for exactly this gap.
              justifyContent: 'center',
              // The box's own breathing room, so the tick sits level with the number rather than above it.
              paddingTop: 2,
              justifySelf: 'stretch',
              minWidth: 0,
              cursor: 'pointer',
            },
            onClick: (ev: DomEvent) => {
              if (ev && ev.stopPropagation) ev.stopPropagation()
            },
            onPointerDown: (ev: DomEvent) => {
              if (ev && ev.stopPropagation) ev.stopPropagation()
            },
            onTouchStart: (ev: DomEvent) => {
              if (ev && ev.stopPropagation) ev.stopPropagation()
            },
          },
          h('input', {
            type: 'checkbox',
            checked: props.picked,
            title: '选中这一条',
            style: styles.check,
            onChange: () => props.onPick(),
          }),
        )
      : null,
    // Only the number folds the row. The body is text a reader selects and copies; a click that lands there must
    // not collapse what is being read. A long hold on the number is not a click either.
    h(
      'button',
      {
        style: styles.indexBtn,
        title: '第 ' + number + ' 条 · ' + (props.open ? titles.open : titles.closed),
        'aria-expanded': props.open,
        'aria-label': (props.open ? '收起' : '展开') + '第 ' + number + ' 条',
        onPointerDown: beginPress,
        onPointerMove: movePress,
        onTouchStart: beginPress,
        onTouchMove: movePress,
        onClick: (ev: DomEvent) => {
          if (ev?.stopPropagation) ev.stopPropagation()
          tryToggle()
        },
      },
      String(number),
    ),
    h(
      'div',
      { style: styles.cell },
      props.open && props.detail
        ? h(
            'div',
            null,
            // The read table stays whatever the panel above is doing: the editor is one place, above the list,
            // so this row has nothing to yield to.
            h(EntryTable, {
              entry: props.detail,
              actions: props.actions,
              onCollapse: props.onToggle,
              onEditField: props.onEditField,
              editFieldTitle: props.editFieldTitle,
              onDiscard: props.onDiscard,
            }),
            props.extra,
          )
        : props.open
          ? // The card was not warm yet. Say so instead of drawing the collapsed line and swapping it a moment
            // later: a row that opens and then changes shape reads as a fault.
            h('div', { style: { ...styles.faint, marginBottom: 2 } }, '展开中…')
          : h(EntryLine, {
              entry,
              addedSolution: props.addedSolution,
              // A draft is only the question; saying so on the line stops a batch save from hiding it.
              note:
                props.detail && props.detail.state === WAITING && props.detail.solution.length === 0
                  ? '缺步骤'
                  : undefined,
            }),
    ),
  )
}

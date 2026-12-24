import { styles } from '../style.js'
import { ACTION_DANGER, swapLabel } from '../components.js'
import { h } from '../h.ts'

export interface ListSelectionProps {
  open: boolean
  editing: boolean
  allPicked: boolean
  pickedCount: number
  dropArmed: boolean
  bulkRetireArmed: boolean
  onTogglePage: () => void
  onClear: () => void
  onDrop: () => void
  onBulkRetire: () => void
}

/**
 * One line of 22px controls: a toolbar inside a row.
 *
 * They carry the same hairline box `styles.btn` draws -- the bar reads as a set of controls again -- but at the
 * toolbar's size: 11px type in a 22px box, so the line stays one height and never wraps.
 */
const barBtn = {
  ...styles.btn,
  fontSize: 11,
  height: 22,
  padding: '0 6px',
  lineHeight: '20px',
  boxSizing: 'border-box' as const,
  whiteSpace: 'nowrap' as const,
  display: 'inline-grid',
}
/**
 * Quiet until the second click: red words in a red edge, fills in only on press. A filled red box here would
 * own the row — the other three controls are hairlines, and this one sat wider and louder than all of them.
 */
const dangerQuiet = { ...barBtn, color: ACTION_DANGER, borderColor: 'rgba(229,72,77,0.5)' } as const
/** The armed state: the same box, the edge solid, the words the only red that is left. */
const barBtnDanger = { ...barBtn, color: ACTION_DANGER, borderColor: ACTION_DANGER } as const

/**
 * Select-all, clear, retire and delete for the rows under the heading. The write lives on the heading itself.
 *
 * Every control stands for as long as edit mode lasts: entering it puts the whole bar in place, and ticking
 * rows only changes what the controls can do, never where they sit. A bar that grows and shrinks moves the
 * next button out from under the pointer at the exact moment the reader is reaching for it.
 *
 * There is no "merge two" here: the merge feature and its `entries.merge` endpoint have been removed.
 */
export function ListSelection(props: ListSelectionProps) {
  const {
    open,
    editing,
    allPicked,
    pickedCount,
    dropArmed,
    bulkRetireArmed,
    onTogglePage,
    onClear,
    onDrop,
    onBulkRetire,
  } = props
  if (!open || !editing) return null
  const none = pickedCount === 0
  /** In place but inert: it keeps its slot and says on hover why it cannot act yet. */
  const resting = (inert: boolean) => (inert ? { opacity: 0.5, cursor: 'not-allowed' as const } : undefined)
  return h(
    'div',
    {
      // One row, always, and packed from the left: reserved space in the middle of a toolbar is just a hole.
      // If the panel is ever narrower than the bar it scrolls sideways instead of folding.
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        marginBottom: 4,
        flexWrap: 'nowrap',
        overflowX: 'auto',
        scrollbarWidth: 'none',
      },
    },
    h(
      'button',
      {
        style: barBtn,
        title: allPicked ? '取消勾选本页' : '勾选本页的全部条目',
        onClick: onTogglePage,
      },
      // Two words, no qualifier: a batch bar reads as commands, so the label names the action and nothing else.
      // "which page" and "how many" are stated by the heading; a button that repeats them reads as a sentence.
      swapLabel(allPicked ? '取消全选' : '全选', '取消全选'),
    ),
    // The count lives on the heading row; this bar starts with the action that makes it non-zero.
    h(
      'button',
      {
        style: { ...barBtn, ...resting(none) },
        disabled: none,
        title: none ? '未勾选条目' : '取消已勾选的条目',
        onClick: onClear,
      },
      '取消选择',
    ),
    h(
      'button',
      {
        style: { ...barBtn, ...resting(none) },
        disabled: none,
        title: none ? '未勾选条目' : '将选中的条目移入回收站，可在「更多」中恢复',
        onClick: onBulkRetire,
      },
      swapLabel(bulkRetireArmed ? '确认' : '移入回收站', '确认'),
    ),
    h(
      'button',
      {
        // Armed changes the words and the paint, never the box: the button keeps its height and its padding, so
        // the row does not jump under the pointer at the moment of the second press.
        style: { ...(dropArmed ? barBtnDanger : dangerQuiet), ...resting(none) },
        disabled: none,
        title: none
          ? '未勾选条目'
          : dropArmed
            ? '再次点击将彻底删除这些条目，且无法撤销'
            : '从故障手册中彻底删除选中的条目，需再次点击确认；如需保留，请先「移入回收站」',
        onClick: onDrop,
      },
      // The ticks above already say how many; a number in the label reads as a warning to dismiss.
      swapLabel(dropArmed ? '确认删除' : '删除', '确认删除'),
    ),
  )
}

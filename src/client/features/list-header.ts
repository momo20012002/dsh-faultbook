import { h } from '../h.ts'
import { colors } from '../components.js'
import { Dropdown } from '../controls.js'
import { scopeLabel, SORT_OPTIONS } from '../toolbar.js'
import { sectionHeader, headerBtn, type HeaderTag } from './section-header.js'

/**
 * How wide the sort picker is drawn: the width of the waiting heading's right end.
 *
 * 「自动保存」 reads at 11px (four characters, ~44), then a 6px gap, then the 32px switch -- so the two rows end
 * on the same edge only if the picker is as wide as that whole group. A reading choice takes the room its
 * neighbours above it take; sized to its own four characters it would start 20-odd pixels to the right of them.
 */
const SORT_PICKER_WIDTH = 82

export interface ListHeaderProps {
  open: boolean
  all: number
  total: number
  filtering: boolean
  adding: boolean
  editing: boolean
  /** True when the rows came from the word fallback: the heading has to say so. */
  loose?: boolean
  /** Rewrites applied to the list but not yet written: the heading offers to write them. */
  pendingCount?: number
  onSavePending?: () => void
  /** The labels the list is narrowed to by a `标签:build` token in the box; empty shows everything. */
  filterTags?: string[]
  /** The field the filter box looks in; `all` is every field and says nothing extra. */
  scope?: string
  /** The order this list is read in; the picker sits beside the row's own controls, because it is about them. */
  sort?: string
  onSort?: (value: string) => void
  onToggleOpen: () => void
  onEdit: () => void
  onAdd: () => void
  onClearTags?: () => void
  onClearScope?: () => void
  /** How many rows are ticked for a batch action: the number belongs to this list, so it reads on this line. */
  pickedCount?: number
}

/**
 * The confirmed-list heading: the title, the count, what the view is narrowed to, and two quiet controls.
 *
 * The title itself folds the list -- a sidebar tool reads like a tree, so the label carries the chevron and
 * the whole heading is the control. Add and edit read as one pair of secondary actions.
 */
export function ListHeader(props: ListHeaderProps) {
  const {
    open,
    all,
    total,
    filtering,
    adding,
    editing,
    loose = false,
    pendingCount = 0,
    pickedCount = 0,
    onSavePending,
    filterTags = [] as string[],
    scope = 'all',
    sort = 'newest',
    onSort,
    onClearTags,
    onClearScope,
  } = props
  const count = filtering ? `${total} / ${all} 条` : `${all} 条`
  const off = adding || editing
  const scopeText = scopeLabel(scope)
  const tags: HeaderTag[] = []
  // The view, said out loud: without these the heading reads "86 条" while the list shows four of them.
  // One capsule per label the filter named: reading "构建 Windows" without saying they are both required
  // would look like a single label that happens to have a space in it.
  for (const label of filterTags) {
    tags.push({
      label,
      title: `只显示带此标签的条目${filterTags.length > 1 ? '（多个标签同时满足）' : ''}；点击恢复全部条目`,
      onClick: onClearTags,
    })
  }
  if (scope !== 'all' && scopeText) {
    tags.push({ label: `只搜${scopeText}`, title: '点击改为搜索全部字段', onClick: onClearScope })
  }
  // A word match is not what the reader typed: say it where the other view labels already live, so an
  // approximate list never reads as an exact one. No click: clearing the box is the reader's own gesture.
  if (loose) {
    tags.push({ label: '按词匹配', title: '未整串命中，下列为按词匹配的近似结果' })
  }
  // A rewrite lives in the list until the one save writes it. Saying so on the heading matters: without it the
  // reader sees "it did not change" and never learns there is a save still to press.
  if (pendingCount > 0) {
    tags.push({
      label: `${pendingCount} 条待审核建议`,
      title: '查看待审核建议',
      onClick: onSavePending,
    })
  }
  return sectionHeader({
    title: '已确认结论',
    open,
    onToggle: props.onToggleOpen,
    count,
    tags,
    actions: [
      all > 0
        ? h(
            'button',
            {
              key: 'edit',
              style: {
                ...headerBtn,
                ...(adding ? { opacity: 0.5, cursor: 'not-allowed' } : undefined),
              },
              disabled: adding,
              title: adding
                ? '创建表单已打开，先取消或保存'
                : editing
                  ? '退出管理，并清空已勾选的条目'
                  : '勾选后可移入回收站或删除',
              onClick: props.onEdit,
            },
            editing ? '取消' : '管理',
          )
        : null,
      h(
        'button',
        {
          key: 'add',
          style: {
            ...headerBtn,
            ...(off ? { opacity: 0.5, cursor: 'not-allowed' } : undefined),
          },
          disabled: off,
          title: adding ? '创建表单已打开' : editing ? '管理中，请先点击取消' : '创建一条已确认结论',
          onClick: props.onAdd,
        },
        '创建',
      ),
      // The order belongs to this list, so it sits with this list's own controls rather than in the filter row:
      // a reader who scrolls past the box still finds it, and it cannot be mistaken for a search option. It is
      // last, after the two buttons that act on rows: the actions lead the row, a reading choice closes it.
      all > 0
        ? h(Dropdown, {
            key: 'sort',
            value: sort,
            // Same box as the two buttons before it, and the width of the waiting heading's right end above it:
            // the two rows' controls start and finish on the same two edges.
            compact: true,
            width: SORT_PICKER_WIDTH,
            title: '选择排序方式',
            label: '排序',
            options: SORT_OPTIONS,
            onChange: onSort,
          })
        : null,
    ],
    // The ticked count stands right beside the record count, not out with the buttons: "130 条记录" and "已选
    // 10 条" are the same kind of fact about this list, and reading them apart made the reader hunt for it.
    // It is there for the whole of edit mode, zero included: the bar below keeps every control in place, and
    // the count is what explains why the ones that can do nothing are grey.
    afterCount: editing
      ? h('span', { style: { fontSize: 11, color: colors.muted, whiteSpace: 'nowrap' } }, `已选 ${pickedCount} 条`)
      : null,
  })
}

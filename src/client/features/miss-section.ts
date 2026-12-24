import { styles } from '../style.js'
import { colors, swapLabel } from '../components.js'
import { LineIcon, trashGlyph } from '../icons.js'
import { h } from '../h.ts'
import { sectionHeader, headerBtn } from './section-header.js'
import { Switch } from './settings.js'
import { Pager } from '../entry-views.js'
import type { Miss } from './misses.ts'

export interface MissSectionProps {
  misses: Miss[]
  total: number
  open: boolean
  confirmClear: boolean
  /** Whether a question nothing answers is kept: the switch sits at the right end of the heading. */
  missOn: boolean
  /** The last attempt to keep a question threw, so the switch says keep but nothing is kept. */
  missBroken: boolean
  onMiss: (value: boolean) => void
  /** The page being read, its size, and how many pages there are: this list pages like the fault list. */
  page: number
  perPage: number
  pages: number
  onPage: (page: number) => void
  onToggle: () => void
  onClear: () => void
  /** Answer one question: the wording is pre-filled as the raw error. */
  onEdit: (miss: Miss) => void
  onDelete: (key: string) => void
}

/**
 * The unanswered-question strip: the questions the book could not answer, and the two things to do with one.
 *
 * 编辑 opens the panel's one editor -- the same place, above the list -- with the wording already in the raw-error
 * field; the reader (or the model) adds the cause and the solution, and saving writes a waiting row and clears the
 * question. 删除 removes this one question from the table -- it is one click and no second confirmation, because
 * the same wording is recorded again the next time nothing answers it. A
 * question with no answer is not a 待确认 row -- 待确认 is where a conclusion is decided -- so this list is the
 * only home a not-yet-answered fault has, and no separate draft state exists.
 *
 * It pages like the fault list: the same pager, the same gutter number continuing across pages, so a capped
 * 200-row table reads as pages rather than one folded link.
 */
export function MissSection(props: MissSectionProps) {
  const {
    misses,
    total,
    open,
    confirmClear,
    missOn,
    missBroken,
    onMiss,
    page,
    perPage,
    pages,
    onPage,
    onToggle,
    onClear,
    onEdit,
    onDelete,
  } = props
  return h(
    'div',
    {},
    sectionHeader({
      title: '无结果查询',
      open,
      onToggle,
      count: `${total} 条`,
      // The switch that decides whether this list fills sits at the right end of the heading, folded or not:
      // it belongs to the section rather than to what is inside it, so it stays put while the rows come and go.
      // Clear sits to its left: the switch is the setting, and a button that wipes the list should not be the
      // outermost thing on the row where a stray click lands.
      actions: [
        ...(total > 0
          ? [
              h(
                'button',
                {
                  key: 'clear',
                  style: {
                    ...headerBtn,
                    display: 'inline-grid',
                    // Both labels are two characters, so the box never changes width while it arms -- which is
                    // also why this button lines up with 保存 on the row above.
                    justifyItems: 'center',
                    ...(confirmClear ? { color: colors.danger } : undefined),
                  },
                  title: confirmClear ? '再次点击：清空无结果查询' : '清空无结果查询（需再次点击确认）',
                  onClick: onClear,
                },
                swapLabel(confirmClear ? '确认' : '清空', '清空'),
              ),
            ]
          : []),
        h(
          'span',
          {
            key: 'switch',
            style: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: '0 0 auto', marginLeft: 4 },
          },
          h('span', { style: { fontSize: 11, color: colors.muted } }, '记录查询'),
          h(Switch, {
            on: missOn,
            title: missBroken
              ? '记录失败，请检查故障手册文件'
              : missOn
                ? '点击关闭：不再记录无结果查询'
                : '点击开启：记录无结果查询',
            onClick: () => onMiss(!missOn),
          }),
        ),
      ],
    }),
    open && total === 0
      ? h('div', { style: { fontSize: 11, color: colors.muted, padding: '2px 0' } }, '暂无查询记录')
      : null,
    total > 0 && open
      ? h(
          'div',
          { style: { marginTop: 4 } },
          ...misses.map((row: Miss, index: number) => {
            // The gutter number continues from the page, the way the fault list counts its rows.
            const number = page * perPage + index + 1
            // The number column is the table's 28px minus the 8px gutter indexBtn already carries on its
            // right: the cell ends where the fault list's 28px cell ends, so the number and the wording
            // start on the same edges as the rows below.
            return h(
              'div',
              {
                key: row.key,
                style: {
                  display: 'grid',
                  gridTemplateColumns: '20px minmax(0, 1fr) auto auto',
                  alignItems: 'center',
                  gap: 8,
                  padding: '4px 0',
                },
              },
              h('span', { style: { ...styles.indexBtn, cursor: 'default' }, title: `第 ${number} 条` }, String(number)),
              h(
                'span',
                {
                  style: {
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 12,
                    color: colors.fg,
                    cursor: 'pointer',
                  },
                  title: `${row.asked}\n双击打开编辑面板，该问法已填入「原始错误」`,
                  onDoubleClick: () => onEdit(row),
                },
                String(row.asked),
              ),
              h(
                'span',
                {
                  style: { ...styles.pill, color: row.count >= 3 ? colors.danger : colors.muted },
                  title: `查询 ${row.count} 次，均未命中`,
                },
                `${row.count} 次`,
              ),
              h(
                'button',
                {
                  style: {
                    // Just the glyph: an outlined box around a row's only action made the end of every line
                    // heavier than the question it belongs to.
                    padding: 2,
                    border: 0,
                    background: 'transparent',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: colors.danger,
                    cursor: 'pointer',
                  },
                  'aria-label': `删除这条问法：${row.asked}`,
                  title: '删除这条问法；再次查询无结果时将重新记录',
                  onClick: () => onDelete(String(row.key)),
                },
                h(LineIcon, { src: trashGlyph(13), size: 13 }),
              ),
            )
          }),
          h(Pager, { page, pages, label: `第 ${page + 1} / ${pages} 页`, onChange: onPage }),
        )
      : null,
  )
}

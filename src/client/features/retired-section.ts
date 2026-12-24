import { colors } from '../components.js'
import { dataBlockRow, dataBlockRowStyle, rowButton } from './data-block.js'
import { h } from '../h.ts'
import { stamp } from './format.js'
import type { Retired } from './retired.js'

/**
 * The recycle bin's content rows. The block's header and its one-sentence description belong to the data card.
 *
 * A withdrawn answer keeps the same row as a saved version: the question on one ellipsised line, `标签 · 时间`
 * underneath. The question is a whole sentence, so it takes the width it can and never wraps; the action keeps
 * its size on the right. The cause (longer than the question) travels in the row's tooltip.
 */

/** The row's most important label: the first line of its label text, empty when it carries none. */
function firstLabelOf(tags: string): string {
  return (
    String(tags ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')[0] ?? ''
  )
}

export function RetiredSection({ retired }: { retired: Retired }) {
  const rows = retired.rows
  const more = retired.total > rows.length
  return h(
    'div',
    {},
    // The bin is a standing block now, so its empty state introduces the feature rather than reporting an
    // absence: 「暂无」 says nothing to a reader who has never withdrawn a row, and this is the only place that
    // tells them a withdrawal can be taken back. The card's own description is gone for the same reason -- one
    // sentence, said once.
    rows.length === 0
      ? dataBlockRow(h('span', { style: { fontSize: 11, color: colors.faint } }, '已撤回的条目保留在此处，可随时恢复'))
      : null,
    rows.map((row) => {
      const label = firstLabelOf(row.tags)
      return h(
        'div',
        {
          key: row.id,
          style: { ...dataBlockRowStyle, padding: '4px 8px 4px 0' },
          title: `${row.error}\n${row.cause} · ${label} · 撤回于 ${stamp(row.retiredAt)}`,
        },
        h(
          'div',
          { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' } },
          h(
            'span',
            {
              style: { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            },
            row.error,
          ),
          h(
            'span',
            {
              style: {
                fontSize: 11,
                lineHeight: '16px',
                color: colors.faint,
                marginTop: 2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            // Already inside the recycle bin, so the time needs no 撤回于: the row is only here because it was
            // withdrawn, and the short line names the most important label and the moment.
            `${label === '' ? '' : label + ' · '}${stamp(row.retiredAt)}`,
          ),
        ),
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto' } },
          rowButton(retired.busy === row.id ? '恢复中…' : '恢复', {
            disabled: retired.busy === row.id || retired.purging === row.id || Boolean(row.hasChild),
            title: row.hasChild ? '还有待确认的改动，先确认或放弃后才能恢复' : '恢复到已确认，重新参与查询',
            onClick: () => retired.restore(row.id),
          }),
          // The only irreversible action in the panel: 删除 arms, 确认删除 (red words in a red edge) is what
          // writes, and eight seconds without a second press takes the confirmation away.
          rowButton(retired.purging === row.id ? '删除中…' : retired.armed === row.id ? '确认删除' : '删除', {
            danger: retired.armed === row.id,
            disabled: retired.purging === row.id || retired.busy === row.id,
            title: retired.armed === row.id ? '再次点击彻底删除，无法撤销' : '从故障手册中删除此条，无法撤销',
            onClick: () => retired.purge(row.id),
          }),
        ),
      )
    }),
    more
      ? dataBlockRow(
          rowButton(`加载更多（还有 ${retired.total - rows.length} 条）`, {
            onClick: () => retired.loadMore(),
          }),
        )
      : null,
  )
}

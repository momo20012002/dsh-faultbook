import { styles } from '../style.js'
import { colors, field } from '../components.js'
import { Dropdown } from '../controls.js'
import { h } from '../h.ts'
import type { DomEvent } from '../panel-shared.js'
import { SCOPE_OPTIONS, FILTER_PLACEHOLDER } from '../toolbar.js'
import type { FilterScope } from '../../domain/filter.ts'

/**
 * The one height of every control in this row.
 *
 * The box and the picker inherited `field` (6px vertical padding, 12px text) and measured 30, while the two
 * buttons used `styles.btn` (3px padding, 13px text) and measured 26. Four controls, two heights, on one line. A
 * stated height with border-box is the only number a later padding change cannot quietly break.
 */
const CONTROL_HEIGHT = 28

/** The button half of that height: no vertical padding, so the label centres inside the stated box. */
const BUTTON_BOX = {
  height: CONTROL_HEIGHT,
  boxSizing: 'border-box' as const,
  display: 'inline-flex',
  alignItems: 'center',
  padding: '0 8px',
  fontSize: 12,
}

export interface ListToolbarProps {
  draft: string
  filter: string
  trialBusy: boolean
  filterRef: { current?: { focus?: () => void } | null }
  /** The field the filter box looks in: every field, or one of them. */
  filterScope: FilterScope
  onDraft: (value: string) => void
  onApply: () => void
  onClear: () => void
  onTrial: () => void
  onScope: (value: string) => void
}

/**
 * The filter box, the field it looks in, and its two buttons — one row, nothing else.
 *
 * There used to be a classification dropdown under this row. It narrowed the whole list to one pack while the
 * box above it still searched five fields, so the two controls answered different questions; the pack is typed
 * as `分类:build` in the box when it is wanted. The order of the list is not here either: it belongs to the
 * list's own heading, where it stays visible while the reader scrolls past the box.
 *
 * The field picker sits at the input's right edge rather than on a row of its own: it is part of that box's
 * meaning, and a second row whose only job was a three-word label was a row of empty space.
 */
export function ListToolbar(props: ListToolbarProps) {
  const { draft, filter, trialBusy, filterRef, filterScope, onDraft, onApply, onClear, onTrial, onScope } = props
  return h(
    'div',
    { style: { ...styles.row, marginBottom: 4, flexWrap: 'wrap' } },
    h(
      'div',
      {
        // One input group: the text box and the field picker share a border, with a divider between them.
        // The group is the box; the picker no longer draws a second frame of its own inside it.
        style: {
          display: 'flex',
          alignItems: 'stretch',
          flex: '1 1 140px',
          minWidth: 0,
          height: CONTROL_HEIGHT,
          boxSizing: 'border-box',
          border: `1px solid ${colors.border}`,
          borderRadius: 8,
          background: colors.bg2,
          position: 'relative',
        },
      },
      h(
        'div',
        { style: { position: 'relative', flex: 1, minWidth: 0, display: 'flex' } },
        h('input', {
          ref: filterRef,
          className: 'fb-field',
          style: {
            ...field,
            flex: 1,
            minWidth: 0,
            height: '100%',
            boxSizing: 'border-box',
            border: 'none',
            borderRadius: 0,
            background: 'transparent',
            paddingTop: 0,
            paddingBottom: 0,
            paddingRight: draft !== '' || filter !== '' ? 26 : undefined,
          },
          placeholder: FILTER_PLACEHOLDER,
          title: '按 / 聚焦输入框',
          value: draft,
          onChange: (e: DomEvent) => onDraft(e.target?.value ?? ''),
          onKeyDown: (ev: DomEvent) => {
            if (ev.key === 'Enter') {
              ev.preventDefault?.()
              onApply()
            }
          },
        }),
        draft !== '' || filter !== ''
          ? h(
              'button',
              {
                style: {
                  position: 'absolute',
                  right: 4,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  border: 'none',
                  background: 'transparent',
                  color: colors.faint,
                  cursor: 'pointer',
                  padding: '0 4px',
                  fontSize: 14,
                  lineHeight: 1,
                },
                title: '清空筛选，回到全部条目',
                'aria-label': '清空筛选',
                onClick: onClear,
              },
              '×',
            )
          : null,
      ),
      h(Dropdown, {
        value: filterScope,
        width: 64,
        flush: true,
        chevron: false,
        title: '选择要查找的字段',
        label: '查找范围',
        // No chevron here: the owner found it cluttered the row. The box still opens a list, and 64 fits
        // the longest option (故障原因: four 12px characters plus 6px padding a side and the 2px border).
        options: SCOPE_OPTIONS,
        onChange: onScope,
      }),
    ),
    h(
      'button',
      {
        className: 'fb-btn',
        style: { ...styles.btn, ...BUTTON_BOX },
        title: draft !== filter ? '列表仍使用上一次筛选，点击「筛选」应用当前输入' : '按输入内容筛选列表',
        onClick: onApply,
      },
      '筛选',
    ),
    h(
      'button',
      {
        className: 'fb-btn',
        style: {
          ...styles.btn,
          ...BUTTON_BOX,
          marginLeft: 'auto',
          border: `1px solid ${colors.accent}`,
          background: colors.accent,
          color: '#fff',
          opacity: trialBusy ? 0.5 : undefined,
        },
        disabled: trialBusy,
        title: '按 AI 查询故障手册的方式查询一次；不记录无结果查询，不计入命中次数',
        onClick: onTrial,
      },
      trialBusy ? '查询中…' : '查询',
    ),
  )
}

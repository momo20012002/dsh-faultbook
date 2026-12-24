import { colors } from '../components.js'
import { dataBlockRowStyle } from './data-block.js'
import { pathFieldStyle } from './db-path-section.js'
import { h } from '../h.ts'
import type { DomEvent } from '../panel-shared.js'

export interface WorkspaceRowProps {
  value: string
  onInput: (value: string) => void
  onCommit: (value: string) => void
}

/**
 * The workspace input shown only when the plugin could not resolve one itself.
 *
 * It is drawn as one more row of the 存储 card: same label column (78px, 12px muted) and the same
 * pathFieldStyle box as 故障手册路径 and 导入其他手册, so the three inputs start and end on the same edges.
 */
export function WorkspaceRow(props: WorkspaceRowProps) {
  const { value, onInput, onCommit } = props
  const commit = (event: DomEvent) => {
    const next = (event.target?.value ?? '').trim()
    onInput(next)
    onCommit(next)
  }
  return h(
    'div',
    { style: dataBlockRowStyle },
    h(
      'span',
      { style: { flex: '0 0 auto', width: 78, fontSize: 12, color: colors.muted, whiteSpace: 'nowrap' } },
      '工作区',
    ),
    h('input', {
      className: 'fb-field',
      style: { ...pathFieldStyle, flex: '1 1 auto', minWidth: 0 },
      placeholder: '故障手册所在的工作区目录，例如 D:\\code\\my-app',
      title: '故障手册所在的工作区目录',
      // Controlled: whatever the panel resolves on its own shows up here, and typing still wins.
      value,
      onInput: (event: DomEvent) => onInput(event.target?.value ?? ''),
      onBlur: commit,
      onKeyDown: (event: DomEvent) => {
        if (event.key === 'Enter') commit(event)
      },
    }),
  )
}

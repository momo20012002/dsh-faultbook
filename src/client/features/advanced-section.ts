import { h } from '../h.ts'
import { sectionHeader } from './section-header.js'

const { useRef } = require('react')

export interface AdvancedSectionProps {
  open: boolean
  onToggle: () => void
  anchorRef?: { current?: unknown }
  /** The data-management body; mounted after its first open so a half-done version list survives. */
  content?: unknown
}

/**
 * The data-management section: one fold, one body.
 *
 * It used to sit under a single "高级" fold together with the review queue. That wrapper is gone, the review
 * queue moved into 「使用情况」, and what is left is one section of the panel with the same heading and
 * spacing as every other section.
 */
export function AdvancedSection(props: AdvancedSectionProps) {
  const ever = useRef(false)
  if (props.open) ever.current = true
  return h(
    'div',
    { ref: props.anchorRef },
    sectionHeader({ title: '更多', open: props.open, onToggle: props.onToggle }),
    ever.current && props.content !== undefined
      ? // No left indent: the blocks inside carry their own frames, so they line up with the section title
        // instead of hanging off it. The indent was there to show nesting back when they were plain rows.
        h('div', { style: { margin: '0 0 6px 0', display: props.open ? undefined : 'none' } }, props.content)
      : null,
  )
}

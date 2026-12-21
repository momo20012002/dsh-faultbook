/**
 * The controls beside the filter box: which field it looks in, and the order the list is read in.
 *
 * They live here rather than inline in the panel so their labels can be checked without a renderer, and so a
 * picker and the heading's capsule read the same words.
 */
import { FIELD } from './features/labels.ts'

export interface SegmentOption {
  value: string
  label: string
}

/** What the box searches: every field, or one of them. `全部` is the default and the old behaviour. */
export const SCOPE_OPTIONS: SegmentOption[] = [
  { value: 'all', label: '全部' },
  { value: 'tags', label: FIELD.tags },
  { value: 'error', label: FIELD.error },
  { value: 'cause', label: FIELD.cause },
  { value: 'solution', label: FIELD.solution },
]

/** The chosen scope's label, for the heading's capsule. */
export function scopeLabel(value: string): string {
  return SCOPE_OPTIONS.find((option) => option.value === value)?.label ?? ''
}

/**
 * The orders the list can be read in, in the words a reader already uses in this panel.
 *
 * Three, not four: the order this book actually needs is "what did I just add" (a growing book), "what did I
 * last correct" (a book being maintained), and "what does the book lean on" (a book being audited). An order by
 * first or last hit answers a question about lookups, not about the rows, and two of those sat side by side in
 * the old menu with names that told them apart only if you already knew the difference.
 *
 * `最新` is first and is the default: it is the order the list has today, so opening the menu changes
 * nothing, and a row never moves out from under the pointer unless the reader asked for it.
 */
export const SORT_OPTIONS: SegmentOption[] = [
  { value: 'newest', label: '最新' },
  { value: 'updated', label: '最近更新' },
  { value: 'hits', label: '命中最多' },
]

/**
 * What the filter box says before anything is typed: what goes in the box, not where it looks.
 *
 * The picker beside the box names the field (全部, 标签, 原始错误…), so the prompt only says what the box takes —
 * a keyword. The old 请输入筛选条件 repeated the picker's label and read like the box wanted a condition
 * expression, when it has always taken plain words. It was a function taking the scope until every branch
 * returned this one string: a parameter that changes nothing is a claim the code cannot keep.
 */
export const FILTER_PLACEHOLDER = '输入关键词'

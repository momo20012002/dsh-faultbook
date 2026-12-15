/**
 * The filter the panel, the API and the host-side query all share: one box, one meaning.
 *
 * It sits in `domain/` because the host reads it too (`api.ts`, `app/entries.ts`, `db/browse.ts`): reading
 * the box is a pure function, and matching the rows happens in SQL, so this file holds no renderer and no
 * matcher. Two panel components read it, and neither owns it.
 */

/**
 * The range one query is matched against: every field, or the one field the 查找范围 dropdown names.
 *
 * The values are the columns' names rather than the labels on screen: 标签 is `tags` (the classification and
 * the API level read together), 原始错误 is `error`, 故障原因 is `cause`, 解决方案 is `solution`. The
 * default stays `all`, which is what the box did before the dropdown existed.
 */
export type FilterScope = 'all' | 'tags' | 'error' | 'cause' | 'solution'

/** Every scope, in the order the dropdown shows them; the first one is the default. */
export const FILTER_SCOPES: FilterScope[] = ['all', 'tags', 'error', 'cause', 'solution']

/**
 * Read a scope off a request, a prop, or a stored setting.
 * @param value - whatever was asked for.
 * @returns the scope, or `all` for anything this build does not know.
 */
export function filterScopeOf(value: unknown): FilterScope {
  const scope = String(value ?? '') as FilterScope
  return FILTER_SCOPES.includes(scope) ? scope : 'all'
}

/** What one filter box asks for: labels to narrow by, or text. Never both. */
export interface FilterQuery {
  /** Text to look for, lower-cased; empty when the box names labels. */
  readonly text: string
  /**
   * The labels the box named, lower-cased; empty when the box holds text. A list because narrowing is a list
   * everywhere else (the tool's `tags`, the query's `tagClause`), even though this box can only hold one at a
   * time -- the shape has to match what the filter means, not what one input can type.
   */
  readonly tags: string[]
}

/**
 * Read the filter box.
 *
 * `标签:build` (or `domain=build`, or the older `分类:build`) narrows to the rows carrying that label and
 * takes the whole box: it is not also a text search for the word before the colon. Anything else is text.
 *
 * The label was called 分类 while the first label line was treated as a classification. Labels are one
 * ordered list now, so the word in front is 标签; the two older spellings still work because a reader who
 * learned them should not have their habit quietly stop matching.
 *
 * One label per box, on purpose: a single input that has to split on spaces cannot hold a label with a space
 * in it (`环境:Windows 11`), and narrowing is one question at a time here.
 * @param input - whatever is in the filter box.
 * @returns the query the host is asked with.
 */
export function parseFilter(input: unknown): FilterQuery {
  const needle = String(input ?? '')
    .trim()
    .toLowerCase()
  const packed = /^(?:标签|分类|domain)\s*[:=]\s*(.*)$/.exec(needle)
  if (packed === null) return { text: needle, tags: [] }
  // A bare `标签:` names nothing: it narrows nothing rather than searching for the literal text, because a
  // reader who typed the prefix and stopped has not asked for a label yet.
  const chosen = packed[1].trim()
  return { text: '', tags: chosen === '' ? [] : [chosen] }
}

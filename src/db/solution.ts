/**
 * The solution column holds JSON text, and every reader of it goes through here.
 *
 * A row this build wrote always parses. A row that arrived through a snapshot, an import, or a hand edit may
 * not, and a read path that throws on it takes the whole panel down for one bad cell. So the parse is
 * defensive in exactly one place: an unreadable or non-array value reads as "no solution", which every caller
 * already handles (a draft is a question with no solution yet).
 *
 * `null` and `''` are the column's own empty forms: it is nullable, and an older row may carry `''` instead
 * of `'[]'`.
 */
export function parseSolution(text: unknown): string[] {
  if (typeof text !== 'string' || text === '') return []
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.map((step) => String(step)) : []
  } catch {
    return []
  }
}

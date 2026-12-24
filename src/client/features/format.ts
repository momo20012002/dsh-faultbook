/** Local date and time, for a version row: a commit time is UTC, a reader thinks in local time. */
export function stamp(at: number): string {
  const when = new Date(Number(at))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`
}

/** How a row was reached, in the reader's words rather than the query's. */
export function matchLabel(match: string): string {
  if (match === 'code') return '数字码'
  // "原文" alone sat at the end of the line and read like a link to the wording; it is the channel's name.
  if (match === 'exact') return '原文匹配'
  if (match === 'phrase' || match === 'like') return '短语'
  if (match === 'token') return '关键词'
  if (match === 'shape') return '模板'
  if (match === 'fuzzy') return '接近'
  return '命中'
}

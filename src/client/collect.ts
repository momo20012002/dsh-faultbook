/**
 * Reading the waiting list to the end.
 *
 * The host hands the list over a page at a time, which is what keeps a big table cheap to open. A caller
 * that acts on every waiting row -- 保存, for one -- must therefore walk the pages: one request only ever
 * carries one page, and acting on that alone would quietly leave the rest behind.
 */

import { WAITING } from '../domain/state.ts'

/** The shape a page arrives in; only these two fields matter to the walk. */
export interface PageOf<T> {
  entries?: T[]
  pages?: number
}

/**
 * Collect every waiting row, page by page, until the host has no more to give.
 * @param list - asks the host for one page; the caller supplies its own transport.
 * @param options - page size and a ceiling that keeps a broken host from paging forever.
 * @returns the rows in the order the host returned them.
 */
export async function collectWaiting<T>(
  list: (payload: { state: number; page: number; pageSize: number }) => Promise<PageOf<T> | null | undefined>,
  options: { pageSize?: number; maxPages?: number } = {},
): Promise<T[]> {
  const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize ?? 100) || 100))
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? 500) || 500)
  const rows: T[] = []
  for (let page = 0; page < maxPages; page += 1) {
    const value = await list({ state: WAITING, page, pageSize })
    const carried = Array.isArray(value?.entries) ? value!.entries! : []
    rows.push(...carried)
    // A short page is the last page; a full page is only the last page when the host says so.
    const pages = Number(value?.pages) || 1
    if (carried.length < pageSize || page + 1 >= pages) break
  }
  return rows
}

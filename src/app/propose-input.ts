import type { DatabaseSyncLike } from '../db/schema.ts'
import { getAttribution } from '../db/entries.ts'
import { setPendingWording } from '../db/pending-changes.ts'
import { eventOf, eventStateOf } from '../domain/proposal-state.ts'
import { MAX_EVIDENCE, MAX_TAG_LINE, MAX_TAG_LINES, MAX_TEXT } from '../domain/limits.ts'
import type { EntryInput, EntryResult } from '../contracts/proposal.ts'

export function attachWording(
  db: DatabaseSyncLike,
  id: number,
  raw: unknown,
): { ok: true; id: number; error: string; pending: boolean; changed: boolean } | { ok: false; error: string } {
  const key = Number(id)
  if (!Number.isInteger(key) || key <= 0) return { ok: false, error: '缺少条目 id' }
  const row = getAttribution(db, key)
  if (row === null) return { ok: false, error: `id ${key} 不存在` }
  const held = setPendingWording(db, key, raw)
  if (!held.ok) return { ok: false, error: held.error }
  // The answer itself is untouched: what comes back is what the book still answers from, and `pending` says the
  // sentence is waiting. A caller that reads only `error` must not believe its wording is live.
  return { ok: true, id: key, error: row.error, pending: true, changed: held.changed }
}

export function findingOf(
  db: DatabaseSyncLike,
  input: EntryInput,
): {
  finding?: {
    error: string
    cause: string
    solution: string[]
    evidence: string | null
    tags: string
  }
  error?: string
} {
  const id = Number(input?.id)
  // Labels are one list now, in order of importance: the first one is the most important, not a separate
  // "classification" with extras behind it. `domain` used to be that second word and is gone -- it made the
  // caller learn two names for one thing, and the first label was always what it meant.
  const labels: string[] = []
  if (input?.tags !== undefined) {
    if (!Array.isArray(input.tags)) return { error: 'tags 必须是字符串数组' }
    if (input.tags.length > MAX_TAG_LINES) return { error: `tags 最多 ${MAX_TAG_LINES} 行` }
    for (const raw of input.tags) {
      if (typeof raw !== 'string') return { error: 'tags 必须是字符串数组' }
      const line = raw.trim()
      if (line === '') continue
      if (/[\r\n]/.test(line)) return { error: '一行一个标签：tags 的每一项不能含换行' }
      if (line.length > MAX_TAG_LINE) return { error: `tags 每行最多 ${MAX_TAG_LINE} 字符` }
      if (!labels.includes(line)) labels.push(line)
    }
  }
  const tags = labels.join('\n')
  let error = ''
  let cause = String(input?.cause ?? '').trim()
  if (Number.isInteger(id) && id > 0) {
    // A caller that just looked the row up has its id: no need to paste the 8 KB log again.
    if (String(input?.error ?? '').trim()) return { error: 'id 与 error 只能给一个' }
    const row = getAttribution(db, id)
    if (row === null) return { error: `id ${id} 不存在` }
    error = row.error
    if (!cause) cause = row.cause
  } else {
    error = String(input?.error ?? '').trim()
    if (!error) return { error: '缺少 error 或 id' }
  }
  if (error.length > MAX_TEXT) return { error: `error 最多 ${MAX_TEXT} 字符` }
  if (!cause) return { error: '缺少 cause' }
  if (cause.length > MAX_TEXT) return { error: `cause 最多 ${MAX_TEXT} 字符` }
  const solution = Array.isArray(input?.solution) ? input.solution.map((s) => String(s).trim()).filter(Boolean) : []
  if (solution.length === 0) return { error: 'solution 至少一步' }
  if (solution.some((step) => step.length > MAX_TEXT)) return { error: `solution 最多 ${MAX_TEXT} 字符` }
  const evidence = String(input?.evidence ?? '').trim()
  if (evidence.length > MAX_EVIDENCE) return { error: `evidence 最多 ${MAX_EVIDENCE} 字符` }
  // No tag check here on purpose: this path is 先收录后补 -- a draft is taken as it comes, because the AI
  // standing in front of the failure is the one who knows it, and refusing a draft for being a draft loses the
  // question. The required-label rule sits on the confirmation instead (`entries.confirm`).
  return { finding: { error, cause, solution, evidence: evidence === '' ? null : evidence, tags } }
}

type AmendPatch = {
  error?: string
  cause?: string
  solution?: string[]
  evidence?: string | null
  tags?: string | null
}

export function amendOf(entry: EntryInput): AmendPatch | { refusal: string } {
  const patch: { error?: string; cause?: string; solution?: string[]; evidence?: string | null; tags?: string | null } =
    {}
  // The wording a person will search by. A draft may carry several lines (a stack that came in as one entry),
  // so a correction replaces the whole column rather than refusing the second line.
  if (entry.error !== undefined) {
    const wording = String(entry.error).replace(/\r\n/g, '\n').trim()
    if (wording === '') return { refusal: '修正提案时 error 不能为空' }

    patch.error = wording
  }
  if (entry.cause !== undefined) {
    const cause = String(entry.cause).trim()
    if (cause === '') return { refusal: '修正提案时 cause 不能为空' }
    if (cause.length > MAX_TEXT) return { refusal: `cause 最多 ${MAX_TEXT} 字符` }
    patch.cause = cause
  }
  if (entry.solution !== undefined) {
    if (!Array.isArray(entry.solution)) return { refusal: 'solution 必须是字符串数组' }
    const solution = entry.solution.map((step) => String(step).trim()).filter(Boolean)
    if (solution.length === 0) return { refusal: 'solution 至少一步' }
    if (solution.some((step) => step.length > MAX_TEXT)) return { refusal: `solution 最多 ${MAX_TEXT} 字符` }
    patch.solution = solution
  }
  // Labels on a waiting row are the caller's to fix: a proposal may have gone in without them (先收录后补),
  // and nobody else knows what it should be filed under until a person confirms it.
  if (entry.tags !== undefined) {
    if (!Array.isArray(entry.tags)) return { refusal: 'tags 必须是字符串数组' }
    if (entry.tags.length > MAX_TAG_LINES) return { refusal: `tags 最多 ${MAX_TAG_LINES} 行` }
    const labels: string[] = []
    for (const raw of entry.tags) {
      if (typeof raw !== 'string') return { refusal: 'tags 必须是字符串数组' }
      const line = raw.trim()
      if (line === '') continue
      if (/[\r\n]/.test(line)) return { refusal: '一行一个标签：tags 的每一项不能含换行' }
      if (line.length > MAX_TAG_LINE) return { refusal: `tags 每行最多 ${MAX_TAG_LINE} 字符` }
      if (!labels.includes(line)) labels.push(line)
    }
    patch.tags = labels.join('\n')
  }
  if (entry.evidence !== undefined) {
    const evidence = String(entry.evidence).trim()
    if (evidence.length > MAX_EVIDENCE) return { refusal: `evidence 最多 ${MAX_EVIDENCE} 字符` }
    patch.evidence = evidence === '' ? null : evidence
  }
  return patch
}

export function stateOf(saved: {
  merged: boolean
  confirmed: boolean
  proposed: number
  changed: boolean
  filled?: boolean
}): EntryResult['state'] {
  return eventStateOf(eventOf(saved))
}

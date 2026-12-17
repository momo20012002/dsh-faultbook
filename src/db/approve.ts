import { parseSolution } from './solution.ts'
import { labelLines } from '../domain/tags.ts'
import { MAX_EVIDENCE } from '../domain/limits.ts'
import type { DatabaseSyncLike } from './schema.ts'
import { DELETION, INCREMENT, LIVE, RETIRED } from './schema.ts'
import { messageOf } from '../domain/error.ts'
import { forgetMissFor } from './miss.ts'
import { appendSolution } from '../domain/solution-merge.ts'
import { markDataWritten } from './write-track.ts'

import { hasChild, hasDeletion } from './retire.ts'

export function acceptProposal(db: DatabaseSyncLike, id: number): void {
  const child = db
    .prepare('SELECT id, error, cause, solution, tags, evidence FROM faults WHERE parent_id = ? AND state = 2')
    .get(id) as
    { id: number; error: string; cause: string; solution: string; tags: string; evidence: string | null } | undefined
  if (child === undefined) return
  const row = db.prepare('SELECT error, cause, solution, tags, evidence FROM faults WHERE id = ?').get(id) as
    { error: string; cause: string; solution: string; tags: string; evidence: string | null } | undefined
  if (row === undefined) return
  const solution = appendSolution(parseSolution(row.solution), parseSolution(child.solution))
  // A waiting wording joins the answer's own list the same way a waiting step joins its solution: a person accepted
  // it, so a lookup with those words answers from this row from now on.
  const waiting = String(child.error ?? '').trim()
  const wordings =
    waiting === '' || row.error.split('\n').some((line) => line.trim() === waiting)
      ? row.error
      : [...row.error.split('\n'), waiting].join('\n')
  // Labels join the same way, and only ever at the end: adding a label must never move the one a person put
  // first, because the first line is the row's most important label.
  const labels = appendSolution(labelLines(row.tags), labelLines(child.tags)).join('\n')
  // A waiting cause replaces the one on file rather than joining it: a person who accepts a second diagnosis is
  // saying the row now reads that way, not that it reads both ways at once. An empty one leaves the row alone,
  // which is also what "keep the old conclusion" is.
  const diagnosis = String(child.cause ?? '').trim()
  const cause = diagnosis === '' ? row.cause : diagnosis
  // Evidence joins only when the answer carries none: it says what a conclusion rests on, so a source fills an
  // empty field rather than replacing what a person already put there.
  const mine = String(row.evidence ?? '').trim()
  const incoming = String(child.evidence ?? '').trim()
  const heldEvidence = mine === '' && incoming !== '' ? incoming : row.evidence
  db.prepare(
    "UPDATE faults SET error = ?, cause = ?, solution = ?, tags = ?, evidence = ?, updated_at = strftime('%s','now') WHERE id = ?",
  ).run(wordings, cause, JSON.stringify(solution), labels, heldEvidence, id)
  db.prepare('DELETE FROM faults WHERE id = ?').run(child.id)
  markDataWritten()
}
export function acceptDeletion(
  db: DatabaseSyncLike,
  id: number,
): { removed: number; kind: 'wording' | 'solution' } | null {
  const child = db.prepare('SELECT id, error FROM faults WHERE parent_id = ? AND state = ?').get(id, DELETION) as
    { id: number; error: string } | undefined
  if (child === undefined) return null
  // One line per target, each as `<kind>:<text>`.
  const targets = String(child.error ?? '')
    .split('\n')
    .map((one) => one.trim())
    .filter((one) => one !== '')
    .map((one) => {
      const cut = one.indexOf(':')
      return cut < 0
        ? { kind: 'wording' as const, text: '' }
        : {
            kind: (one.slice(0, cut) === 'solution' ? 'solution' : 'wording') as 'wording' | 'solution',
            text: one.slice(cut + 1).trim(),
          }
    })
  const kind = targets[0]?.kind ?? 'wording'
  const row = db.prepare('SELECT error, solution FROM faults WHERE id = ?').get(id) as
    { error: string; solution: string } | undefined
  if (row === undefined) {
    db.prepare('DELETE FROM faults WHERE id = ?').run(child.id)
    return { removed: 0, kind }
  }
  // Each named line goes, the first that matches. A row that happens to carry the same sentence twice loses one
  // copy, not both: the request named a line, and the second copy is a different position on the row. A line that
  // is no longer there simply does not match -- the row was edited between the request and the accept, and
  // guessing which one meant the same thing is not something to do.
  let removed = 0
  if (kind === 'wording') {
    const current = String(row.error ?? '').split('\n')
    const drop = new Set(targets.map((one) => one.text).filter((one) => one !== ''))
    // How many lines would be left after the ones this request named go. A row with no wording left is one no
    // lookup can find, so the count is taken before anything is written rather than discovered halfway through.
    const staying = current.filter((line) => line.trim() !== '' && !drop.has(line.trim())).length
    const kept: string[] = []
    for (const line of current) {
      if (drop.has(line.trim()) && staying > 0) {
        removed += 1
        drop.delete(line.trim())
        continue
      }
      kept.push(line)
    }
    if (removed > 0) {
      db.prepare("UPDATE faults SET error = ?, updated_at = strftime('%s','now') WHERE id = ?").run(
        kept.join('\n').trim(),
        id,
      )
    }
  } else {
    const current = parseSolution(row.solution).map((step) => String(step))
    const drop = new Set(targets.map((one) => one.text).filter((one) => one !== ''))
    // A solution may not be emptied either: at least one step has to stay, or the row answers with no fix.
    const staying = current.filter((step) => !drop.has(step.trim())).length
    const kept = current.filter((step) => {
      if (!drop.has(step.trim()) || staying === 0) return true
      drop.delete(step.trim())
      return false
    })
    removed = current.length - kept.length
    if (removed > 0) {
      db.prepare("UPDATE faults SET solution = ?, updated_at = strftime('%s','now') WHERE id = ?").run(
        JSON.stringify(kept),
        id,
      )
    }
  }
  db.prepare('DELETE FROM faults WHERE id = ?').run(child.id)
  markDataWritten()
  return { removed, kind }
}
export function rejectProposal(db: DatabaseSyncLike, id: number): void {
  const info = db.prepare('DELETE FROM faults WHERE parent_id = ? AND state IN (?, ?)').run(id, INCREMENT, DELETION)
  if (Number((info as { changes?: number }).changes ?? 0) > 0) markDataWritten()
}
export interface UpdateResult {
  ok: boolean
  error?: string
}
export function updateAttribution(
  db: DatabaseSyncLike,
  id: number,
  patch: {
    error?: string
    cause?: string
    solution?: string[]
    /**
     * The label text as the form holds it: replaces the stored text whole.
     *
     * It is the only way an update touches labels. There is no `apiLevel` / `domain` field here: the API version
     * is one line inside this text, not a column of its own, so a second door would have to rebuild the text from
     * two words and would drop any other label line the row carries.
     */
    tags?: string
    evidence?: string | null
  },
): UpdateResult {
  const row = db.prepare('SELECT id, error, tags, cause, solution, evidence FROM faults WHERE id = ?').get(id) as
    | {
        id: number
        error: string
        tags: string
        cause: string
        solution: string
        evidence: string | null
      }
    | undefined
  if (row === undefined) return { ok: false, error: '条目不存在' }

  const error =
    patch.error === undefined || patch.error.trim() ? String(patch.error ?? row.error).trim() : String(row.error)
  // The labels are one text. Only an explicit `tags` replaces it; an edit that says nothing about labels (a fix
  // to the cause, a review kept) must not touch it, and nothing here rebuilds it from two words.
  const tags =
    patch.tags !== undefined && patch.tags.trim() !== '' ? String(patch.tags).replace(/\r\n/g, '\n').trim() : row.tags
  // An omitted field keeps what is recorded. A step list that is given must still be a real fix: an
  // update that empties it would write a confirmed row a lookup then answers with no solution.
  const cause = patch.cause === undefined ? String(row.cause) : String(patch.cause).trim()
  if (!cause) return { ok: false, error: '根因不能为空' }
  let solution: string[]
  if (patch.solution === undefined) {
    solution = parseSolution(row.solution)
  } else {
    solution = patch.solution.map((s) => String(s).trim()).filter(Boolean)
  }
  if (!Array.isArray(solution) || solution.length === 0) return { ok: false, error: '至少写一步修复' }

  // Evidence is provenance a person may correct or clear; an omitted field keeps the recorded text.
  let evidence = row.evidence
  if (patch.evidence !== undefined) {
    const next = patch.evidence === null ? '' : String(patch.evidence).trim()
    if (next.length > MAX_EVIDENCE) return { ok: false, error: `依据最多 ${MAX_EVIDENCE} 字符` }
    evidence = next || null
  }

  if (error !== row.error) {
    // Wording is identity among the rows that hold wording. An increment (state = 2) holds none, so it can
    // never be the row this edit collides with -- say so here as well, so the check reads the same as the index.
    const clash = db.prepare('SELECT id FROM faults WHERE error = ? AND id <> ? AND state IN (0, 1)').get(error, id)
    if (clash !== undefined) return { ok: false, error: '同一原始错误已存在' }
  }

  // A person who writes the solution has taken the row over: whatever a model proposed for it is answered.
  // Keeping the proposal would let a later 保存 push solution back into the sentence the person just removed.
  // An edit that does not touch the solution leaves the increment alone -- the reader only renamed or relabelled.
  const keepsProposal = patch.solution === undefined
  try {
    db.prepare(
      `UPDATE faults
                 SET error = ?, tags = ?, cause = ?, solution = ?, evidence = ?, updated_at = strftime('%s','now')
               WHERE id = ?`,
    ).run(error, tags, cause, JSON.stringify(solution), evidence, id)
    if (!keepsProposal) rejectProposal(db, id)
  } catch (error) {
    // Another writer may have claimed the wording between the check above and this statement; the unique
    // index is what actually guarantees it, so its refusal is reported in the same words as the check.
    if (/UNIQUE constraint failed: faults\.error/.test(messageOf(error))) {
      return { ok: false, error: '同一原始错误已存在' }
    }
    throw error
  }
  // The old wording was a question too; renaming the row must not leave its miss behind.
  if (error !== row.error) forgetMissFor(db, row.error)
  forgetMissFor(db, error)
  markDataWritten()
  return { ok: true }
}
export function confirmAttribution(db: DatabaseSyncLike, id: number): boolean {
  // Two states behind one verb: a pending row becomes confirmed, and a confirmed row with solution waiting
  // takes them in. The panel offers 保存 for both, because to the reader they are the same decision.
  const row = db
    .prepare('SELECT error, solution, tags, state, retired_at, parent_id FROM faults WHERE id = ?')
    .get(id) as
    | { error: string; solution: string; tags: string; state: number; retired_at: number; parent_id: number | null }
    | undefined
  if (row === undefined) return false
  // The waiting list shows the increment as its own row, so 保存 arrives with the child's id as often as with the
  // parent's. Confirming it means the same thing either way -- its solution join the answer and the child row goes --
  // so a child id is answered by confirming its parent. The label rule below does not apply: a child carries only
  // the increment, and the labels it needs are the ones already on the answer it joins.
  if (row.state === INCREMENT && row.parent_id !== null) return confirmAttribution(db, Number(row.parent_id))
  // A deletion waiting beside an answer is also answered through the answer: accepting it is what removes
  // the line, and the row itself stays.
  if (row.state === DELETION && row.parent_id !== null) return confirmAttribution(db, Number(row.parent_id))
  // 保存 on a withdrawn row is the reader putting it back. They are looking at the fix a model proposed beside it
  // and saying yes to it, which is exactly the judgement the withdrawal was waiting for -- so this is the one
  // path that clears the retirement, and it is a person's press by construction.
  if (row.state === RETIRED) {
    if (!hasChild(db, id)) return false
    acceptProposal(db, id)
    db.prepare("UPDATE faults SET state = 1, retired_at = 0, updated_at = strftime('%s','now') WHERE id = ?").run(id)
    forgetMissFor(db, row.error)
    markDataWritten()
    return true
  }
  // A draft that only carries the question is not a conclusion: writing it in would answer a lookup with
  // an empty fix, which is worse than the miss it came from.
  const solution = parseSolution(row.solution)
  if (row.state !== LIVE && solution.length === 0) return false
  // No labels, no confirmation. A draft may arrive without them (先收录后补: the AI takes the finding down
  // before the wording is settled), but a row in the fault list must be findable by label -- every label line
  // is a label and the first is the most important one, so an empty box means nobody has decided yet.
  if (row.state !== LIVE && String(row.tags ?? '').trim() === '') return false
  if (row.state === LIVE && (hasChild(db, id) || hasDeletion(db, id))) {
    // Deletions run first, additions second. A deletion names a line by its text, not by position: if a proposed
    // step were added to the solutions first, the list the deletion searched would be the one it was not filed
    // against. Removing first keeps both halves working on the list they were written for.
    const cut = acceptDeletion(db, id)
    if (hasChild(db, id)) acceptProposal(db, id)
    if (cut?.removed) {
      const after = db.prepare('SELECT error FROM faults WHERE id = ?').get(id) as { error: string } | undefined
      forgetMissFor(db, String(after?.error ?? row.error))
    } else {
      forgetMissFor(db, row.error)
    }
    return true
  }
  db.prepare("UPDATE faults SET state = 1, updated_at = strftime('%s','now') WHERE id = ?").run(id)
  forgetMissFor(db, row.error)
  markDataWritten()
  return true
}
export function rejectAttribution(db: DatabaseSyncLike, id: number): boolean {
  const row = db.prepare('SELECT state FROM faults WHERE id = ?').get(id) as { state: number } | undefined
  if (row === undefined || row.state === RETIRED) return false
  if (row.state === LIVE) {
    if (!hasChild(db, id) && !hasDeletion(db, id)) return false
    rejectProposal(db, id)
    return true
  }
  db.prepare('DELETE FROM faults WHERE id = ?').run(id)
  markDataWritten()
  return true
}
export function deleteAttribution(db: DatabaseSyncLike, id: number): boolean {
  const row = db.prepare('SELECT id FROM faults WHERE id = ?').get(id) as { id: number } | undefined
  if (row === undefined) return false
  // The increment is part of this answer: leaving an orphan child behind would keep a row that points at
  // nothing, and it would show up in no list at all.
  rejectProposal(db, id)
  db.prepare('DELETE FROM faults WHERE id = ?').run(id)
  markDataWritten()
  return true
}

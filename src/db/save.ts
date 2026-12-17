import { tokensOf } from './similar.ts'
import { parseSolution } from './solution.ts'
import type { DatabaseSyncLike, NewAttribution } from './schema.ts'
import { INCREMENT, LIVE, RETIRED, WAITING } from './schema.ts'

import { forgetMissFor } from './miss.ts'
import { appendSolution, saneHitCount, saneSource } from '../domain/solution-merge.ts'
import { setPendingRemedy, setPendingCause } from './pending-changes.ts'
import { markDataWritten } from './write-track.ts'
import { messageOf } from '../domain/error.ts'
import { FaultbookError } from '../contracts/fault.ts'

export interface SaveResult {
  id: number
  /** True when the fault was already on file and this save added to that row instead of a new one. */
  merged: boolean
  /** Solutions that instead hang on a confirmed row as an increment, waiting for a person to accept them. */
  proposed: number
  /** True when the row this save added to is already confirmed, so nothing about it changed on the spot. */
  confirmed: boolean
  /**
   * Whether this call changed the table at all. A repeated save is not a write: the row already carries the
   * same sentence and the same solution, and saying so is what keeps the caller from believing it recorded
   * something new.
   */
  changed: boolean
  /** True when this save turned a draft (a question with no solution) into a real finding. */
  filled?: boolean
  /** What a merge added, for a panel that wants to say so instead of only "merged". */
  appendedSteps?: string[]
  appendedDiagnosis?: boolean
  /** True when the row this save would have touched is retired, and the caller asked to leave it alone. */
  skippedRetired?: boolean
  /**
   * True when this save landed on a withdrawn row: its wording is on record but the conclusion was taken away.
   *
   * Nothing was revived and nothing is answered from it -- the solution that came in wait beside the row, and a
   * person's 保存 is what puts it back. The flag exists so a caller does not read `merged: true` as "already
   * answered" and stop.
   */
  retired?: boolean
  /**
   * True when this save opened a new row. A caller that asked to leave existing rows alone (`skipExisting`)
   * reads `false` here to mean "already on file, nothing written".
   */
  added: boolean
}

/**
 * The code of the row this wording is a longer (or differently packaged) version of.
 *
 * The measure is containment of the shorter wording in the longer one, not coverage of the new wording: the
 * model writes *more* words than the row it is restating (`依赖版本冲突导致安装失败` against a stored
 * `依赖版本冲突`), and asking how much of the long text the short row contains would answer 41%, not 100%.
 * The shorter side has to sit almost entirely inside the longer one, and has to be at least four tokens long
 * -- a three-token phrase like `安装失败` is too generic to identify a fault, and merging into whichever row
 * happens to contain it is worse than a duplicate.
 * @param db - the table to ask.
 * @param error - the new wording.
 * @returns the row whose wording contains it, or null when none does.
 */
function rowFromSimilar(db: DatabaseSyncLike, error: string): number | null {
  const mine = new Set(tokensOf(error))
  if (mine.size < 4) return null
  const probes = [...mine].slice(0, 8)
  const clause = probes.map(() => '(error LIKE ? OR cause LIKE ? OR solution LIKE ?)').join(' OR ')
  const args = probes.flatMap((token) => {
    const piece = '%' + token.replace(/[\\%_]/g, (m) => '\\' + m) + '%'
    return [piece, piece, piece]
  })
  const candidates = db.prepare(`SELECT id, error FROM faults WHERE ${clause} LIMIT 300`).all(...args) as unknown as {
    id: number
    error: string
  }[]
  let best: { id: number; score: number } | null = null
  for (const candidate of candidates) {
    const theirs = new Set(tokensOf(candidate.error))
    if (theirs.size === 0) continue
    const [small, large] = mine.size <= theirs.size ? [mine, theirs] : [theirs, mine]
    if (small.size < 4) continue
    let shared = 0
    for (const token of small) if (large.has(token)) shared += 1
    const score = shared / small.size
    if (score >= 0.85 && (best === null || score > best.score)) best = { id: Number(candidate.id), score }
  }
  return best === null ? null : best.id
}

type WordingHit = {
  id: number
  error: string
  cause: string
  solution: string
  tags: string
  state: number
  retired_at: number
  source: string | null
  evidence: string | null
}

/**
 * Find the row a wording belongs to, for a caller that is adding to the book itself.
 *
 * Two readings of "already on file": the wording as a whole, or one of its lines. A fault jotted down as one
 * error line and later met again as that line inside a pasted log is one fault, so either side landing
 * entirely inside the other counts. The wording as a whole is checked first so the exact row wins.
 */
function findByWording(db: DatabaseSyncLike, columns: string, error: string): WordingHit | undefined {
  return db
    .prepare(
      columns +
        `error = ? OR instr(char(10) || error || char(10), char(10) || ? || char(10)) > 0
         OR instr(char(10) || ? || char(10), char(10) || error || char(10)) > 0
         ORDER BY state DESC, hit_count DESC, id DESC`,
    )
    .get(error, error, error) as WordingHit | undefined
}

/**
 * Find the row a wording belongs to, for an import from another book.
 *
 * An import walks a book in batches and decides with nobody watching, so it only trusts what cannot be
 * argued with: the very same wording. One book may keep a fault's two variants as two entries while the
 * other keeps them in one row; matching a line would then either collapse two entries here into one or
 * pick arbitrarily between them. A row it cannot settle is a row it leaves alone.
 */
function findOnFileExactly(db: DatabaseSyncLike, columns: string, error: string): WordingHit | undefined {
  return db.prepare(columns + 'error = ? ORDER BY state DESC, hit_count DESC, id DESC').get(error) as
    WordingHit | undefined
}

export function saveAttribution(db: DatabaseSyncLike, input: NewAttribution): SaveResult {
  // Labels live in one text (one per line); there is no neutral default label. A restored or imported row
  // brings its own tags text, and a caller that gives none stores an empty label text.
  const tags = typeof input.tags === 'string' && input.tags.trim() !== '' ? input.tags : ''
  // Provenance a restored row brings with it. A book exported as JSON carries its sources, categories and
  // usage history; writing them back is what makes the import a restore rather than a lossy copy.
  const source = saneSource(input.source)
  // What the conclusion rests on, in the proposer's words. Same shape as a source (a line of text), so the
  // same trim applies: a blank line is the same as none.
  const evidence = saneSource(input.evidence)
  // `state` = 2 rows are increments: they hold no wording, so they are never what a save lands on.
  const columns =
    'SELECT id, error, cause, solution, tags, state, retired_at, source, evidence FROM faults WHERE state IN (0, 1, 3) AND '
  type Hit = {
    id: number
    error: string
    cause: string
    solution: string
    tags: string
    state: number
    retired_at: number
    source: string | null
    evidence: string | null
  }
  // A row may carry several wordings, one per line: the same fault seen twice with different tool output is
  // one fault. An import joins only on the wording as a whole: a book here that keeps one fault's two variants
  // as two entries must not collapse them into one, and one source row that holds both variants cannot be told
  // which of the two it means. So a merge adds a row, never splits one.
  // Wording is identity across packs: a person adding the same fault under another pack still means one
  // fault, and a proposal with no pack must find the confirmed row wherever it lives. The labels do not take
  // part: a merge from another book whose wording is already on file is the same fault, whatever labels it
  // came under (`idx_faults_error` would not hold two rows with one wording anyway).
  // An import reads a book it did not write and decides with nobody watching, so it asks its own question
  // and only accepts one answer: is this very wording on file? The wider reading above stays with the caller
  // that adds to the book itself -- a person can see the entry it lands on, an import cannot.
  const byTrigger =
    input.skipExisting === true ? findOnFileExactly(db, columns, input.error) : findByWording(db, columns, input.error)
  // Wording still has an identity: a device number no other row claims, or a stored wording that contains
  // almost all of this one. Both find a row id, so a merge does not depend on a generated name existing.
  // An import turns both off: it reads books in batches, and a wrong merge there is invisible -- the source
  // row's solution become a silent increment on an unrelated answer here. A duplicate is visible and can be
  // merged by hand; a wrong merge cannot be seen at all. So an import joins only on the wording itself.
  const rowById = (id: number | null): Hit | undefined =>
    id === null ? undefined : (db.prepare(columns + 'id = ?').get(id) as Hit | undefined)
  const near = input.skipFuzzy === true ? undefined : rowById(rowFromSimilar(db, input.error))
  const existing = byTrigger ?? near
  const incoming = input.solution ?? []
  const retired = existing !== undefined && existing.state === RETIRED // A merge from another book reads rows it did not write: landing on a withdrawn row here would revive an
  // answer a person took away. Such a row is skipped and counted, not written.
  if (existing !== undefined && retired && input.skipRetired) {
    return {
      id: Number(existing.id),
      merged: true,
      proposed: 0,
      confirmed: false,
      changed: false,
      added: false,
      skippedRetired: true,
    }
  }
  // An import never writes into a row it did not open. Having matched the very same wording, it stops here:
  // no cause, no step, no label, no evidence moves onto a row a person drew.
  if (input.skipExisting === true && existing !== undefined) {
    return {
      id: Number(existing.id),
      merged: true,
      proposed: 0,
      confirmed: false,
      changed: false,
      added: false,
    }
  }
  // A withdrawn row is the one case where a machine may still add to it. Its wording is on record, its conclusion
  // was taken away, and a proposal that carries a fix is exactly what would bring the row back -- so the solution
  // wait beside it like any other increment. What the machine may not do is bring it back itself: `confirmed`
  // stays false here, and a person's 保存 is what clears the withdrawal.
  if (retired && (input.state ?? 0) !== 1) {
    const fresh = incoming.filter((step) => !parseSolution(existing.solution).includes(step))
    if (fresh.length > 0) {
      setPendingRemedy(db, Number(existing.id), fresh)
      forgetMissFor(db, input.error)
    }
    return {
      id: Number(existing.id),
      merged: true,
      proposed: fresh.length,
      confirmed: false,
      changed: fresh.length > 0,
      added: false,
      retired: true,
    }
  }

  if (existing !== undefined) {
    const stored = parseSolution(existing.solution)
    // A confirmed row is not edited by a machine: the new solution hang on it as an increment until a person
    // accepts them. A row still waiting is edited in place, because the same person reviews it anyway.
    if (existing.state === LIVE && (input.state ?? 0) === WAITING) {
      // The increment goes to the child row (`setPendingRemedy`), which owns the one-child rule; the answer
      // itself is not written here at all. Evidence is provenance, not a conclusion: filling a missing one
      // does not rewrite the cause and is safe to accept even while the solution wait for a person.
      const child = db
        .prepare('SELECT solution, cause FROM faults WHERE parent_id = ? AND state = ?')
        .get(existing.id, INCREMENT) as { solution: string; cause: string } | undefined
      const waiting = parseSolution(child?.solution)
      const fresh = incoming.filter((step) => !stored.includes(step) && !waiting.includes(step))
      // A cause is a conclusion, so it waits beside the answer like the solution do: the same sentence arriving
      // again is not a change, and one already on file -- on the row or already waiting -- is not news either.
      // This is the whole difference from a draft, which still takes a conclusion in place.
      const arrived = String(input.cause ?? '').trim()
      const known = [existing.cause, child?.cause ?? ''].some(
        (text) =>
          text !== '' &&
          String(text)
            .split('\n')
            .some((line) => line.trim() === arrived),
      )
      const cancelled = child !== undefined && String(child.cause ?? '').trim() === arrived
      const heldCause = arrived !== '' && !known && !cancelled
      const filledEvidence = evidence !== null && existing.evidence === null
      if (fresh.length > 0) setPendingRemedy(db, Number(existing.id), fresh)
      if (heldCause) setPendingCause(db, Number(existing.id), arrived)
      if (filledEvidence) {
        db.prepare(
          "UPDATE faults SET evidence = COALESCE(evidence, ?), updated_at = strftime('%s','now') WHERE id = ?",
        ).run(evidence, existing.id)
        markDataWritten()
      }
      // The wording that just arrived now has solution somewhere -- on the row, or waiting beside it -- and both
      // are offered to a caller as `pending`. An increment still counts: the fix is on file, it is only not
      // confirmed yet. Evidence alone does not, since it answers nothing.
      if (fresh.length > 0) forgetMissFor(db, input.error)
      return {
        id: Number(existing.id),
        merged: true,
        proposed: fresh.length,
        confirmed: true,
        changed: fresh.length > 0 || filledEvidence || heldCause,
        added: false,
      }
    }
    // A draft starts as the question with a placeholder cause and no solution. When the solution arrive, the
    // placeholder is replaced instead of being appended to: the row should read as a finding, not a note.
    const draftFill = existing.state === WAITING && stored.length === 0 && incoming.length > 0
    const previous = String(existing.cause).trim()
    const cause = draftFill
      ? input.cause
      : !previous
        ? input.cause
        : previous.includes(input.cause)
          ? existing.cause
          : previous + '\n' + input.cause
    // A row keeps the wording it already had; the conclusion is what changes. Two books may hold the same fault
    // under different wordings, and the day one book keeps two variants as two entries while the other keeps
    // them as one, no rule can say which pairing is right. So wording is never added to a row that is already
    // here: the row that matched keeps its words, and an entry here is never split or merged away.
    const solution = appendSolution(stored, incoming)
    const appendedSteps = solution.filter((step) => !stored.includes(step))
    // Written to the row anyway (the statement below is unconditional), so whether anything *changed* has to
    // be decided from the values: a repeat of the same conclusion is not a write, and reporting it as one is
    // what made a caller repeat itself.
    // A manual add that lands on a waiting row is the person confirming it: leaving it waiting would make
    // the panel report success while a lookup still only offers `proposed`.
    const confirming = existing.state === WAITING && (input.state ?? 0) === LIVE
    // An existing row keeps its labels: the first line is the row's most important label, and no writer may
    // move a person's ranking. A merge from another book does not reach this branch at all (`skipExisting`).
    const labels = existing.tags
    const changed =
      draftFill ||
      confirming ||
      cause !== existing.cause ||
      JSON.stringify(solution) !== existing.solution ||
      labels !== existing.tags ||
      (source !== null && existing.source === null) ||
      (evidence !== null && existing.evidence === null)
    // A merge never overwrites a provenance the row already has; it only fills what is missing, the same
    // rule a pack import follows.
    // A row keeps its own wording, which is what found it: nothing here writes `error`.
    db.prepare(
      "UPDATE faults SET cause = ?, solution = ?, tags = ?, source = COALESCE(source, ?), evidence = COALESCE(evidence, ?), updated_at = strftime('%s','now') WHERE id = ?",
    ).run(cause, JSON.stringify(solution), labels, source, evidence, existing.id)
    if (confirming || retired) {
      // A manual add may restore a withdrawn answer; clearing the marker is part of that confirmation,
      // otherwise the row would stay invisible to every query despite reporting success.
      db.prepare("UPDATE faults SET state = 1, retired_at = 0, updated_at = strftime('%s','now') WHERE id = ?").run(
        existing.id,
      )
    }
    // Same rule as a new row: solution are what let a lookup answer, so a row carrying them has answered the
    // question, whichever path wrote them. A merge that only fills evidence answers nothing and leaves the
    // question where it is.
    if ((input.state ?? 0) === 1 || incoming.length > 0) forgetMissFor(db, input.error)
    if (changed || confirming || retired) markDataWritten()
    return {
      id: Number(existing.id),
      merged: true,
      proposed: 0,
      confirmed: existing.state === LIVE || confirming,
      changed,
      filled: draftFill,
      appendedSteps,
      appendedDiagnosis: cause !== existing.cause,
      added: false,
    }
  }

  // hit_count starts at 1: the entry is the row's first use, so a fresh row reads 「命中 1 次」 rather than
  // claiming nobody ever needed it. A restored row keeps the count it was exported with.
  let info: { lastInsertRowid?: number | bigint }
  try {
    info = db
      .prepare(
        `INSERT INTO faults (error, cause, solution, tags, state, hit_count, source, evidence)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.error,
        input.cause,
        JSON.stringify(incoming),
        tags,
        input.state ?? 0,
        saneHitCount(input.hitCount),
        source,
        evidence,
      )
  } catch (error) {
    // The wording is the row's identity. Two inserts can still race past the check above; the index is what
    // settles it, and the caller needs the same sentence the sequential path gives it — as a bad request
    // (400), not an internal failure.
    if (/UNIQUE constraint failed: faults\.error/.test(messageOf(error))) {
      throw new FaultbookError('bad-request', '同一原始错误已存在')
    }
    throw error
  }
  // A row that carries solution is a proposal, and a proposal is what a lookup offers instead of a miss: it is
  // found by `proposed`, and that branch returns before the miss is noted -- so a miss left on file can never be
  // written again and never be cleared. Only a row with no solution at all is still "nothing on record", and that
  // one keeps its question: deleting it there would hide the fault from both lists.
  if ((input.state ?? 0) === 1 || incoming.length > 0) forgetMissFor(db, input.error)
  markDataWritten()
  return { id: Number(info.lastInsertRowid), merged: false, proposed: 0, confirmed: false, changed: true, added: true }
}

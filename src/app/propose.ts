import { saveAttribution } from '../db/save.ts'
import {
  clearPendingCause,
  clearPendingEvidence,
  clearPendingSolution,
  clearPendingTags,
  clearPendingWording,
  setPendingCause,
  setPendingEvidence,
  setPendingRemedy,
  setPendingTags,
} from '../db/pending-changes.ts'
import { amendProposal, getAttribution } from '../db/entries.ts'
import { bookCounts } from '../db/stats.ts'
import { allTags } from '../db/tags.ts'
import { labelLines } from '../domain/tags.ts'
import type { DatabaseSyncLike } from '../db/schema.ts'
import { longEntryChars, storeFor } from '../book/store.ts'
import { noteFor } from '../domain/proposal-state.ts'
import { MAX_BATCH, entryChars } from '../domain/limits.ts'
import { attachWording, findingOf, amendOf, stateOf } from './propose-input.ts'
import type { EntryInput, EntryResult } from '../contracts/proposal.ts'

const LONG_ENTRY_HINT =
  'every hit pays this length: trim the cause and keep the solution to one command each, then send {id, cause|solution} to rewrite your own proposal before a person accepts it'

function proposeAll(db: DatabaseSyncLike, asked: EntryInput[]) {
  const total = asked.length
  const rejected: { index: number; error: string }[] = []
  const accepted: {
    error: string
    cause: string
    solution: string[]
    evidence: string | null
    tags: string
    inputId?: number
  }[] = []
  const acceptedIndex: number[] = []
  /** One row's raw errors gain a wording; these never go through saveAttribution. */
  const attachAsk: {
    index: number
    id: number
    wording: string
    solution?: unknown
    tags?: unknown
    cause?: unknown
    evidence?: unknown
  }[] = []
  /** A confirmed row's waiting change that may name several columns at once (solution, labels). */
  const awaiting: { index: number; id: number; entry: EntryInput }[] = []
  /** Corrections to a proposal nobody has confirmed yet; these replace fields in place. */
  const amendAsk: { index: number; id: number; entry: EntryInput }[] = []
  /** A wording this caller filed and wants back before anyone accepted it. */
  const withdrawAsk: { index: number; id: number }[] = []
  // `domain` is deliberately absent: labels are one ordered list, and a caller that still sends the old
  // second name gets a named refusal instead of a silently ignored field.
  const allowed = new Set(['id', 'tags', 'error', 'cause', 'solution', 'evidence'])
  // One id, one act, per call. The same row twice in one batch has no reading: the two entries would write the
  // same waiting row from two directions, and whichever ran first would decide what the caller meant. Saying so
  // costs a round; guessing right is not something a reader could check afterwards.
  const seenId = new Map<number, number>()
  asked.forEach((entry, index) => {
    const unknown = Object.keys(entry ?? {}).filter((key) => !allowed.has(key))
    if (unknown.length > 0) {
      rejected.push({
        index,
        error: `未知字段: ${unknown.join(', ')}（允许 id/tags/error/cause/solution/evidence；标签只走 tags，第一项最重要）`,
      })
      return
    }
    const named = Number(entry?.id)
    if (Number.isInteger(named) && named > 0) {
      const first = seenId.get(named)
      if (first !== undefined) {
        rejected.push({
          index,
          error: `id ${named} 在这一批里出现了两次（第 ${first + 1} 条和第 ${index + 1} 条）；一条的全部改动写在同一条里`,
        })
        return
      }
      seenId.set(named, index)
    }
    // `{id,error}` is the one-call reply after a row has just solved the problem: the sentence that came in
    // is added there, so the next identical question finds it. A miss is not its error -- at a miss there is
    // nothing to say the row fits.
    const attachId = Number(entry?.id)
    const wantsWording = Number.isInteger(attachId) && attachId > 0 && String(entry?.error ?? '').trim() !== ''
    // ...but only on a confirmed row. On a draft the same field is the row's own wording being corrected, and
    // that is the amend below: one shape, two acts, told apart by the row it names.
    const attachRow = wantsWording ? getAttribution(db, attachId) : null
    const attachTarget = attachRow !== null && Number(attachRow.state) === 1
    if (wantsWording && attachTarget) {
      // A wording, some solution and a label are three columns of the same waiting row: they cannot overwrite each
      // other, so one call can carry all of them. Refusing the combination and asking for two calls bought
      // nothing a person could check -- it only made the caller pay a round to satisfy a rule about the shape of
      // the request. What stays refused is the thing that is a permission, not a split: cause and evidence on a
      // row a person confirmed.
      // A wording, some solution, a label, a cause and evidence: five columns of the same waiting row, none able to
      // overwrite another, so one call carries all of them. Evidence is provenance rather than a conclusion, which
      // is why accepting it only fills the field when the answer has none.

      attachAsk.push({
        index,
        id: attachId,
        wording: String(entry?.error),
        ...(entry?.solution !== undefined ? { solution: entry.solution } : {}),
        ...(entry?.tags !== undefined ? { tags: entry.tags } : {}),
        ...(entry?.evidence !== undefined ? { evidence: entry.evidence } : {}),
        ...(entry?.cause !== undefined ? { cause: entry.cause } : {}),
      })
      return
    }
    // `{id, cause|error|evidence|solution|tags}` rewrites a proposal nobody has confirmed yet. A draft has no
    // conclusion, so there is nothing to protect: every field is replaced, not appended. That includes the
    // wording and the whole label list -- a misread cause is not a second conclusion, a draft's solution are its
    // own, and a label a person never chose may be dropped as well as added. A confirmed row is the other side:
    // its cause/evidence are refused, its labels are add-only, its solution and wordings wait beside it.
    const amendId = Number(entry?.id)
    const amendFields =
      entry?.error !== undefined ||
      entry?.cause !== undefined ||
      entry?.evidence !== undefined ||
      entry?.solution !== undefined ||
      entry?.tags !== undefined
    // An `id` with only a wording is the append above on a confirmed row; on a draft it lands here, which is
    // where a wording that reads as a conclusion gets replaced by the words a reader actually uses.
    const onlyWording =
      amendFields &&
      entry?.cause === undefined &&
      entry?.evidence === undefined &&
      entry?.solution === undefined &&
      entry?.tags === undefined
    if (Number.isInteger(amendId) && amendId > 0 && amendFields && (!onlyWording || !attachTarget)) {
      const row = getAttribution(db, amendId)
      if (row === null) {
        rejected.push({ index, error: `id ${amendId} 不存在` })
        return
      }
      if (Number(row.state) === 1) {
        // Evidence is the permission line on a confirmed row: a person settled what the conclusion rests on, and
        // a machine does not rewrite it. A cause is different -- it waits on the child row like solution and labels
        // do, and a person accepts it there before it replaces the recorded diagnosis.
        // Nothing is refused here any more: a cause, some solution, labels and evidence each have a column on the
        // one waiting row, and a person accepts or refuses the lot.

        // A confirmed row's text is a person's confirm of what was found, and its wordings are add-only for the
        // same reason. A non-empty `error` got here: a correction that names text is a caller rewriting the answer.
        // An empty one is the other act -- taking back a wording this caller filed and nobody has accepted yet.
        // `dropWording` cannot do it, because it reads the answer's own text and a waiting wording is not there.
        if (entry?.error !== undefined) {
          const wording = String(entry.error).trim()
          if (wording !== '') {
            rejected.push({ index, error: '已确认结论的原始错误不能改，只能用 {id,error} 追加一行新问法' })
            return
          }
          // Collected, not done here: the write pass below owns the result list, and one write path keeps every
          // reply shaped the same.
          if (onlyWording) {
            withdrawAsk.push({ index, id: amendId })
            return
          }
          rejected.push({ index, error: '已确认结论的原始错误不能改，只能用 {id,error} 追加一行新问法' })
          return
        }
        awaiting.push({ index, id: amendId, entry })
        return
      } else {
        // A draft is the question with a placeholder cause and no solution: filling it is the older, different act
        // (the placeholder is replaced and the row becomes a finding), so it keeps going through the save.
        // A correction that also names the wording is a correction, not that fill: the wording is replaced where
        // it stands, and the caller does not have to file nothing but `error` to fix a misread sentence.
        const fillingDraft = entry?.solution !== undefined && (row.solution ?? []).length === 0
        if (fillingDraft && entry?.error === undefined) {
          // fall through
        } else {
          amendAsk.push({ index, id: amendId, entry })
          return
        }
      }
    }
    const { finding, error } = findingOf(db, entry)
    if (finding === undefined) rejected.push({ index, error: error ?? '条目不完整' })
    else {
      const inputId = Number(entry?.id)
      accepted.push({ ...finding, inputId: Number.isInteger(inputId) && inputId > 0 ? inputId : undefined })
      acceptedIndex.push(index)
    }
  })
  const settled: { index: number; entry: EntryResult }[] = []
  const rejectedAll = [...rejected]
  // The labels the book already uses, read once for the whole batch: what a caller invents is only visible
  // against this, and a duplicate spelling is the one cost of tagging that survives the write. Read before the
  // waiting changes are settled, because a label filed beside a confirmed row gets the same hint a new row does.
  const vocabulary = new Set(allTags(db))
  for (const ask of amendAsk) {
    const patch = amendOf(ask.entry)
    // A patch carries `error` as a field of its own now, so the failure arm is the one that says `refusal`:
    // testing `'error' in patch` would read a corrected wording as a refusal to hand back as the reason.
    if ('refusal' in patch) {
      rejectedAll.push({ index: ask.index, error: patch.refusal })
      continue
    }
    const amended = amendProposal(db, ask.id, patch)
    if (!amended.ok) rejectedAll.push({ index: ask.index, error: amended.error })
    // Still a draft: the state says it waits for a person, because correcting it did not confirm it.
    else settled.push({ index: ask.index, entry: { id: ask.id, error: amended.error, state: 'pending' } })
  }
  for (const ask of withdrawAsk) {
    // Taking back a wording nobody has accepted yet. The answer's own text is untouched, and so is whatever else
    // waits beside it -- only the one column the caller filed goes.
    const cleared = clearPendingWording(db, ask.id)
    if (!cleared.ok) {
      rejectedAll.push({ index: ask.index, error: cleared.error })
      continue
    }
    const row = getAttribution(db, ask.id)
    settled.push({
      index: ask.index,
      entry: {
        id: ask.id,
        error: row?.error ?? '',
        // `unchanged` is what the caller sees when nothing is waiting: the row answers exactly as it did before.
        state: cleared.cleared === '' ? 'unchanged' : 'amended',
        ...(cleared.cleared === '' ? {} : { withdrawn: cleared.cleared }),
      },
    })
  }
  for (const ask of attachAsk) {
    const attached = attachWording(db, ask.id, ask.wording)
    if (!attached.ok) {
      rejectedAll.push({ index: ask.index, error: attached.error })
      continue
    }
    // The three columns of one waiting row, written from the one entry that named them: a wording goes in
    // `error`, an increment in `solution`, additions in `tags`, and none of them can overwrite another. Each writer
    // lives in db/save.ts and owns its own column; this is the call that runs them together instead of asking
    // the caller to come back twice.
    let solution = 0
    let solutionWithdrawn: string[] = []
    if (ask.solution !== undefined) {
      if (!Array.isArray(ask.solution)) {
        rejectedAll.push({ index: ask.index, error: 'solution 必须是字符串数组' })
        continue
      }
      const wanted = (ask.solution as unknown[]).map((step) => String(step).trim()).filter(Boolean)
      if (wanted.length > 0) {
        setPendingRemedy(db, ask.id, wanted)
        solution = wanted.length
      } else {
        const cleared = clearPendingSolution(db, ask.id)
        if (!cleared.ok) {
          rejectedAll.push({ index: ask.index, error: cleared.error })
          continue
        }
        solutionWithdrawn = cleared.cleared
      }
    }
    let labels: string[] = []
    let tagsWithdrawn: string[] = []
    if (ask.tags !== undefined) {
      const raw = ask.tags
      if (!Array.isArray(raw) && typeof raw !== 'string') {
        rejectedAll.push({ index: ask.index, error: 'tags 必须是字符串数组' })
        continue
      }
      const wanted = (Array.isArray(raw) ? raw : String(raw).split('\n'))
        .map((label) => String(label).trim())
        .filter(Boolean)
      if (wanted.length === 0) {
        const cleared = clearPendingTags(db, ask.id)
        if (!cleared.ok) {
          rejectedAll.push({ index: ask.index, error: cleared.error })
          continue
        }
        tagsWithdrawn = cleared.cleared
      } else {
        const held = setPendingTags(db, ask.id, raw)
        if (!held.ok) {
          rejectedAll.push({ index: ask.index, error: held.error })
          continue
        }
        labels = held.changed ? held.tags : []
      }
    }
    let causeHeld = false
    if (ask.cause !== undefined) {
      const heldCause = setPendingCause(db, ask.id, ask.cause)
      if (!heldCause.ok) rejectedAll.push({ index: ask.index, error: heldCause.error })
      else causeHeld = heldCause.changed
    }
    let evidenceHeld = false
    if (ask.evidence !== undefined) {
      const heldEvidence = setPendingEvidence(db, ask.id, ask.evidence)
      if (!heldEvidence.ok) {
        rejectedAll.push({ index: ask.index, error: heldEvidence.error })
        continue
      }
      evidenceHeld = heldEvidence.changed
    }
    settled.push({
      index: ask.index,
      entry: {
        id: attached.id,
        error: attached.error,
        state: attached.changed
          ? 'wording'
          : solution > 0 || causeHeld || evidenceHeld || solutionWithdrawn.length > 0 || tagsWithdrawn.length > 0
            ? 'amended'
            : labels.length > 0
              ? 'tags'
              : 'unchanged',
        // `error` is what the row answers from, and it did not change: a caller that reads only that field would
        // believe its wording is live. The flag says the sentence is in the queue, not in the answer.
        ...(attached.changed || solution > 0 || labels.length > 0 || causeHeld || evidenceHeld
          ? { pending: true }
          : {}),
        ...(solution > 0 ? { proposed: solution } : {}),
        ...(labels.length > 0 ? { tags: labels } : {}),
        ...(solutionWithdrawn.length > 0 ? { withdrawnSolution: solutionWithdrawn } : {}),
        ...(tagsWithdrawn.length > 0 ? { withdrawnTags: tagsWithdrawn } : {}),
      },
    })
  }
  for (const ask of awaiting) {
    // Solutions, labels and a cause are three columns of the one waiting row beside this answer, so a single entry
    // that names them is written in full here. Each writer owns its column and none can overwrite another;
    // splitting the call would only make the caller pay a round for a rule the data does not have.
    let solutionAdded = 0
    let solutionWithdrawn: string[] = []
    if (ask.entry?.solution !== undefined) {
      if (!Array.isArray(ask.entry.solution)) {
        rejectedAll.push({ index: ask.index, error: 'solution 必须是字符串数组' })
        continue
      }
      const wanted = (ask.entry.solution as unknown[]).map((step) => String(step).trim()).filter(Boolean)
      if (wanted.length > 0) {
        setPendingRemedy(db, ask.id, wanted)
        solutionAdded = wanted.length
      } else {
        const cleared = clearPendingSolution(db, ask.id)
        if (!cleared.ok) {
          rejectedAll.push({ index: ask.index, error: cleared.error })
          continue
        }
        solutionWithdrawn = cleared.cleared
      }
    }
    // An empty value is the withdrawal: the same gesture as an empty `error`, so a caller that filed a wrong
    // cause or source can take it back instead of waiting for a person to refuse it.
    let causeHeld = false
    if (ask.entry?.cause !== undefined) {
      const wantedCause = String(ask.entry.cause ?? '').trim()
      const heldCause =
        wantedCause === '' ? clearPendingCause(db, ask.id) : setPendingCause(db, ask.id, ask.entry.cause)
      if (!heldCause.ok) {
        rejectedAll.push({ index: ask.index, error: heldCause.error })
        continue
      }
      causeHeld = 'changed' in heldCause ? heldCause.changed : heldCause.cleared !== ''
    }
    let evidenceHeld = false
    if (ask.entry?.evidence !== undefined) {
      const wantedEvidence = String(ask.entry.evidence ?? '').trim()
      const heldEvidence =
        wantedEvidence === '' ? clearPendingEvidence(db, ask.id) : setPendingEvidence(db, ask.id, ask.entry.evidence)
      if (!heldEvidence.ok) {
        rejectedAll.push({ index: ask.index, error: heldEvidence.error })
        continue
      }
      evidenceHeld = 'changed' in heldEvidence ? heldEvidence.changed : heldEvidence.cleared !== ''
    }
    let labels: string[] = []
    let tagsWithdrawn: string[] = []
    if (ask.entry?.tags !== undefined) {
      const raw = ask.entry.tags
      if (!Array.isArray(raw) && typeof raw !== 'string') {
        rejectedAll.push({ index: ask.index, error: 'tags 必须是字符串数组' })
        continue
      }
      const wanted = (Array.isArray(raw) ? raw : String(raw).split('\n'))
        .map((label) => String(label).trim())
        .filter(Boolean)
      if (wanted.length === 0) {
        const cleared = clearPendingTags(db, ask.id)
        if (!cleared.ok) {
          rejectedAll.push({ index: ask.index, error: cleared.error })
          continue
        }
        tagsWithdrawn = cleared.cleared
      } else {
        const held = setPendingTags(db, ask.id, raw)
        if (!held.ok) {
          rejectedAll.push({ index: ask.index, error: held.error })
          continue
        }
        labels = held.changed ? held.tags : []
      }
    }
    const row = getAttribution(db, ask.id)
    settled.push({
      index: ask.index,
      entry: {
        id: ask.id,
        error: row?.error ?? '',
        // `tags` is what the row answers by, unchanged: the labels a caller wrote are waiting beside it.
        tags: row === null ? [] : labelLines(row.tags),
        ...(labels.length > 0 ? { firstUseTags: labels.filter((label) => !vocabulary.has(label)) } : {}),
        // `amended` is what naming a confirmed row meant before this branch existed, and what a caller reads it
        // as: something was added beside an answer it already knew. `tags` stays its own word because the only
        // change was the labels.
        state:
          labels.length > 0 &&
          solutionAdded === 0 &&
          !causeHeld &&
          !evidenceHeld &&
          solutionWithdrawn.length === 0 &&
          tagsWithdrawn.length === 0
            ? 'tags'
            : solutionAdded > 0 || causeHeld || evidenceHeld || solutionWithdrawn.length > 0 || tagsWithdrawn.length > 0
              ? 'amended'
              : 'unchanged',
        ...(labels.length > 0 || solutionAdded > 0 || causeHeld || evidenceHeld ? { pending: true } : {}),
        ...(solutionAdded > 0 ? { proposed: solutionAdded } : {}),
        ...(solutionWithdrawn.length > 0 ? { withdrawnSolution: solutionWithdrawn } : {}),
        ...(tagsWithdrawn.length > 0 ? { withdrawnTags: tagsWithdrawn } : {}),
      },
    })
  }
  // Nothing reaches the table, and `ok: true` would claim otherwise. Validation refuses one entry at a time,
  // so say that: each of these failed on its own terms, not because a sibling did. An all-or-nothing rollback
  // only exists further down, inside the write, and the sentence there names it -- a caller who reads this one
  // as "one bad entry sank the batch" retries the wrong thing.
  if (accepted.length === 0) {
    return {
      ok: settled.length > 0,
      entries: settled.sort((a, b) => a.index - b.index).map((item) => item.entry),
      rejected: rejectedAll,
      ...(settled.length > 0
        ? { note: noteFor(settled.map((item) => item.entry.state)) }
        : {
            error: `这 ${total} 条各自不合格，没有一条写进书里：看 rejected 里每条自己的原因（逐条判定，不是一条坏了连坐全批）。只有全部合格后在写库阶段出错才会整批回滚，那种情况会回 failed 列出索引。`,
          }),
    }
  }
  if (accepted.length > 0) {
    // Read once per call: the reader's threshold, 0 for off.
    const longLimit = longEntryChars(db)
    db.exec('BEGIN')
    try {
      for (const [position, entry] of accepted.entries()) {
        // The row says who proposed it: the panel otherwise has no way to tell a machine's claim from a
        // person's own entry, and the fallback label it shows is 「人工确认」.
        const saved = saveAttribution(db, { ...entry, state: 0, source: '模型提议' })
        // Whether this is a duplicate is answered by the write itself, not guessed beside it: a wording already
        // on file lands as `merged`/`unchanged` on that row and says which, while a genuinely new one becomes a
        // waitable row. A second opinion from the suggestion pass (the old `similar` list) only ever restated
        // that guess in weaker words -- it shared the pointer threshold meant for a reader, so it offered rows
        // that shared a tool's name (`deveco`, `ohosTest`) or reached through a fix's wording, and a caller
        // reads a pointer in a *write* as "already answered" and stops. One answer, from the writer.
        // Only an inserted row keeps the labels the caller wrote: a merge into an existing row does not write
        // `tags` at all, so there is nothing new to review there.
        const fresh = saved.merged
          ? []
          : entry.tags
              .split('\n')
              .map((label) => label.trim())
              .filter((label) => label !== '' && !vocabulary.has(label))
        // Name the row the finding landed on, not the sentence it arrived as: a merge keeps the older wording.
        const landed = getAttribution(db, saved.id)
        const base = stateOf(saved)
        // An explicit inputId with an exact repeat is a merge, not "nothing happened": the caller named the
        // row it meant to update, and the table already held that wording.
        const state =
          entry.inputId !== undefined
            ? base === 'attached'
              ? 'amended'
              : base === 'unchanged'
                ? 'merged'
                : base
            : base
        // The row a merge landed on may belong to another classification than the one the caller wrote: the
        // answer names what the book now says, not what was asked for.
        const landedLabels = landed === null ? labelLines(entry.tags) : labelLines(landed.tags)
        const extraLabels = entry.tags.split('\n').filter((label) => label.trim() !== '').length > 1
        // On a merge these labels are the joined row's, not the caller's: a write never refiles a row it joins.
        // Saying so is what stops a caller reading `tags` back as "my labels were stored" and checking again.
        const wroteLabels = entry.tags.trim() !== ''
        // The row as it now reads, measured the way a future hit pays for it. Reported on the write because
        // this is the caller's last chance to shorten it cheaply: a confirmed row refuses a cause edit.
        const landedChars = landed === null ? 0 : entryChars(landed)
        settled.push({
          index: acceptedIndex[position],
          entry: {
            id: saved.id,
            error: landed?.error ?? entry.error,
            state,
            tags: landedLabels,
            // The row this landed on was withdrawn, and nothing about that changed: the solution wait beside it and
            // 保存 in the panel is what puts it back. A caller that read only `state` would take `merged` for
            // "already answered" and stop, which is the opposite of what it needs to know.
            ...(saved.retired === true ? { retired: true, confirmed: false } : {}),
            ...(saved.merged && extraLabels ? { tagsDropped: true } : {}),
            ...(saved.merged && wroteLabels ? { tagsNote: `标签来自被并入的 #${saved.id}，不是这次传入的` } : {}),
            ...(longLimit > 0 && landedChars >= longLimit
              ? { long: { chars: landedChars, hint: LONG_ENTRY_HINT } }
              : {}),
            ...(entry.inputId !== undefined ? { mergedInto: entry.inputId } : {}),
            ...(fresh.length > 0 ? { firstUseTags: fresh } : {}),
          },
        })
      }
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* the transaction may already have ended */
      }
      // The whole batch is rolled back, so every accepted index is unwritten; saying which ones lets the
      // caller retry just those without guessing how far the loop got.
      return { ok: false, error: String((error as Error)?.message ?? error), failed: acceptedIndex }
    }
  }
  const entries = settled.sort((a, b) => a.index - b.index).map((item) => item.entry)
  const pendingCount = bookCounts(db).pending
  // A row that went in without labels is invisible to a tag filter, and the caller is the one that can still
  // add them cheaply (a confirmed row's labels belong to a person). Only rows this call created or refiled
  // count: a merge keeps the joined row's labels, so there is nothing missing there.
  const missingTags = accepted.length > 0 && settled.some((item) => labelsMissing(item.entry))
  return {
    ok: true,
    entries,
    rejected: rejectedAll,
    pendingCount,
    note: noteFor(
      entries.map((entry) => entry.state),
      { missingTags },
    ),
  }
}

function labelsMissing(entry: EntryResult): boolean {
  if (entry.state !== 'new' && entry.state !== 'pending') return false
  return (entry.tags ?? []).length === 0
}

export async function runProposal(input: { entries?: EntryInput[] } = {}, exec: unknown) {
  const asked = Array.isArray(input?.entries) ? input.entries : []
  if (asked.length === 0) return { ok: false, error: 'entries 不能为空；示例 {entries:[{error,cause,solution}]}' }
  if (asked.length > MAX_BATCH) return { ok: false, error: `一次最多 ${MAX_BATCH} 条` }
  return proposeAll(storeFor(exec), asked)
}

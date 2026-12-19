import { parseSolution } from '../db/solution.ts'
import { clearPendingDelete, setPendingDelete } from '../db/pending-changes.ts'
import { storeFor } from '../book/store.ts'

/**
 * The maintain tool's work: one way a model may take something out of the book, and nothing else.
 *
 * A model reads the book every session and is the only caller that keeps meeting the rows it wrote; when one of
 * them stops being true (a version moved, a fix was replaced) it can see that and a person cannot. What it may
 * not do is anything a person could not undo, or anything that changes an answer's content: a withdrawal is
 * reversible from the panel, a deletion is not, and the solution a person confirmed are theirs to edit.
 *
 * One action, named as a verb so a caller never has to guess which argument turns it into another:
 *
 * - `dropWording` removes one wording line from a row whose raw error carries several: a sentence that turned
 *   out to be another fault, or a log line that was pasted in twice. It is not reversible, so it is only for a
 *   line that should never have been on that row, and the note says so.
 */
export type MaintainInput = {
  action?: unknown
  id?: unknown
  /** `dropWording`: which list `lines` come from -- the raw error or the solutions. No default. */
  target?: unknown
  /** `dropWording`: the exact lines to remove, copied as stored. */
  lines?: unknown
}

export type MaintainResult =
  | {
      ok: true
      action: 'dropWording'
      id: number
      dropped: string
      /** How many lines the row keeps afterwards -- not how many this call removed, which is in `note`. */
      remaining: number
      /** The removal waits for a person: the wording still answers until they accept it. */
      pending: boolean
      note: string
    }
  | { ok: false; error: string }

/**
 * Apply one maintenance action to the book a session reads.
 *
 * The shape of the answer is the shape of the failure: a caller that sent the wrong action, a row that is not
 * there, a line that is not on the row -- each comes back as `ok: false` with the reason a person would read,
 * never as a silent success.
 *
 * `retire` is not one of them. Withdrawing an answer is a person's decision: it takes a conclusion out of the set
 * a lookup answers from, and only the reader knows whether the fix stopped holding or whether it never applied
 * to this case. A model asking for it is told where it belongs rather than being quietly refused, because the
 * same model is the one that has to keep using the row afterwards.
 */
export function runMaintain(input: MaintainInput, exec: unknown): MaintainResult {
  const action = typeof input?.action === 'string' ? input.action.trim() : ''
  const id = Number(input?.id)
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: '缺少条目编号（id）' }
  const lines = Array.isArray(input?.lines) ? input.lines.map((one) => String(one ?? '')) : []
  if (action === 'retire') {
    return {
      ok: false,
      error:
        '撤回整条只能由人在面板「更多 → 回收站」里做：它决定一条答案是否还作数，而这件事只有读者能判断。写错了就改它，方案变了就 propose 补一步',
    }
  }
  const target = typeof input?.target === 'string' ? input.target.trim() : ''
  if (action === 'dropWording') return dropOne(id, lines, target, exec)
  return { ok: false, error: 'action 只能是 dropWording' }
}

/**
 * Remove one wording line from a row that carries several.
 *
 * The line has to be on the row exactly, and the row has to keep at least one: a fault with no wording is one
 * no lookup can find, which is worse than the wrong sentence it started with. A row with a single line is
 * therefore refused here -- that row is retired or rewritten, not edited down to nothing.
 */
function dropOne(id: number, asked: string[], target: unknown, exec: unknown): MaintainResult {
  const lines = asked.map((one) => one.replace(/\r\n/g, '\n').trim()).filter((one) => one !== '')
  // An empty list is the withdrawal: the same gesture as an empty `error` on a proposal. A caller that filed a
  // removal by mistake can take it back instead of waiting for a person to refuse it in the panel.
  if (lines.length === 0) {
    const cancelled = clearPendingDelete(storeFor(exec), id)
    if (!cancelled.ok) return { ok: false, error: cancelled.error }
    return {
      ok: true,
      action: 'dropWording',
      id,
      dropped: '',
      remaining: 0,
      pending: cancelled.cleared !== '',
      note:
        cancelled.cleared === ''
          ? 'nothing was waiting to be removed on this row'
          : 'the removal request is withdrawn; the lines are still there and still answer',
    }
  }
  if (lines.some((one) => one.includes('\n'))) return { ok: false, error: '一次一行：lines 的每一项只能是一行' }
  const db = storeFor(exec)
  const row = db.prepare('SELECT error, solution, state FROM faults WHERE id = ?').get(id) as
    { error: string; solution: string; state: number } | undefined
  if (row === undefined) return { ok: false, error: `第 ${id} 条不存在` }
  if (row.state !== 1) {
    const why = row.state === 3 ? '这条已撤回，恢复后再改' : '这条还没确认；待确认的行直接在面板里改写即可'
    return { ok: false, error: why }
  }
  const wordings = String(row.error ?? '')
    .split('\n')
    .map((one) => one.trim())
    .filter((one) => one !== '')
  const solutions = parseSolution(row.solution)
    .map((step) => String(step).trim())
    .filter((one) => one !== '')
  // Which list the line comes from is the caller's to say. This used to look for it when the caller did not --
  // the same sentence can be on both lists, and a removal that lands on the wrong one takes out the wrong thing.
  // So there is no default: a missing target is refused by name, which costs one call and beats guessing.
  const kind = target === 'solution' ? 'solution' : target === 'wording' ? 'wording' : null
  if (kind === null) {
    return { ok: false, error: '缺少 target：说清删的是原始错误里的行（wording）还是解决方案里的步骤（solution）' }
  }
  const list = kind === 'solution' ? solutions : wordings
  const where = kind === 'solution' ? '解决方案里' : '原始错误里'
  // Every line is checked before anything is written. A batch that filed two of three and refused the third would
  // leave the caller unsure what is waiting on the row, and the row cannot be edited until it is settled.
  const missing = lines.filter((one) => !list.includes(one))
  if (missing.length > 0) {
    return { ok: false, error: `第 ${id} 条的${where}没有这几行：${missing.join(' / ')}` }
  }
  const left = list.filter((one) => !lines.includes(one)).length
  if (left === 0) {
    return {
      ok: false,
      error:
        kind === 'wording'
          ? `第 ${id} 条删完就没有问法能找到它了，要撤掉整条请用 retire`
          : `第 ${id} 条的解决方案不能删空，至少留一步`,
    }
  }
  // Nothing is written to the row. Taking a line out is a person's call: the request waits on a child of its
  // own until they accept it.
  const held = setPendingDelete(db, id, kind, lines)
  if (!held.ok) return { ok: false, error: held.error }
  const noun = kind === 'solution' ? 'step' : 'wording'
  return {
    ok: true,
    action: 'dropWording',
    id,
    dropped: lines.join('\n'),
    remaining: left,
    pending: true,
    note: `filed for removal; ${lines.length === 1 ? `that ${noun} still reads` : `those ${lines.length} ${noun}s still read`} until a person accepts it in the panel. The row keeps its other ${left} ${noun}${left === 1 ? '' : 's'} either way.`,
  }
}

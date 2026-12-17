import type { DatabaseSyncLike } from './schema.ts'
import { tokensOf } from './similar.ts'
import { parseSolution } from './solution.ts'
import { labelLines } from '../domain/tags.ts'
import { MAX_EVIDENCE, MAX_TEXT } from '../domain/limits.ts'
import { DELETION, INCREMENT, LIVE, RETIRED } from './schema.ts'
import { markDataWritten } from './write-track.ts'

export function setPendingRemedy(db: DatabaseSyncLike, id: number, solution: string[]): void {
  const fresh = solution.map((step) => String(step).trim()).filter(Boolean)
  if (fresh.length === 0) return
  const parent = db.prepare('SELECT id, solution FROM faults WHERE id = ? AND state IN (1, 3)').get(id) as
    { id: number; solution: string } | undefined
  // Only a row that is an answer, or was one, can carry an increment: a draft, or a row that is gone, is nothing
  // to wait beside. A withdrawn row qualifies because a proposal beside it is exactly how it would come back --
  // the solution wait, and a person's 保存 is what revives it.
  if (parent === undefined) return
  const existing = db
    .prepare('SELECT id, solution FROM faults WHERE parent_id = ? AND state = ?')
    .get(id, INCREMENT) as { id: number; solution: string } | undefined
  const already = existing === undefined ? [] : (JSON.parse(existing.solution || '[]') as string[])
  const onFile = new Set([...parseSolution(parent.solution), ...already])
  const added = fresh.filter((step) => !onFile.has(step))
  if (added.length === 0) return
  const merged = JSON.stringify([...already, ...added])
  if (existing !== undefined) {
    db.prepare("UPDATE faults SET solution = ?, updated_at = strftime('%s','now') WHERE id = ?").run(
      merged,
      existing.id,
    )
    markDataWritten()
    return
  }
  // The child takes the next id the table hands out. Borrowing the parent's id (parent + 2^20) was a mistake:
  // AUTOINCREMENT continues from the highest id ever used, so one child pushed every later entry into the
  // millions. `parent_id` is what says who this row belongs to, and it is the only place that pairing lives.
  db.prepare(
    `INSERT INTO faults (error, cause, solution, tags, parent_id, hit_count, state)
     VALUES ('', '', ?, '', ?, 0, 2)`,
  ).run(merged, id)
  markDataWritten()
}
export function setPendingCause(
  db: DatabaseSyncLike,
  id: number,
  raw: unknown,
): { ok: true; cause: string; changed: boolean } | { ok: false; error: string } {
  const cause = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (cause === '') return { ok: false, error: '缺少要确认的故障原因' }
  if (cause.length > MAX_TEXT) return { ok: false, error: `故障原因最多 ${MAX_TEXT} 字符` }
  const parent = db.prepare('SELECT cause FROM faults WHERE id = ? AND state = 1').get(id) as
    { cause: string } | undefined
  if (parent === undefined) {
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = 3').get(id) as { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论追加故障原因' }
      : { ok: false, error: '这条已撤回，恢复后再追加' }
  }
  if (String(parent.cause ?? '').trim() === cause) return { ok: true, cause, changed: false }
  const child = db.prepare('SELECT id, cause FROM faults WHERE parent_id = ? AND state = 2').get(id) as
    { id: number; cause: string } | undefined
  if (child !== undefined && String(child.cause ?? '').trim() === cause) return { ok: true, cause, changed: false }
  if (child !== undefined && String(child.cause ?? '').trim() !== '') {
    return { ok: false, error: '这条已经挂着一个待确认的故障原因，等用户处理完再追加' }
  }
  if (child !== undefined) {
    db.prepare("UPDATE faults SET cause = ?, updated_at = strftime('%s','now') WHERE id = ?").run(cause, child.id)
  } else {
    db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, parent_id, hit_count, state)
       VALUES ('', ?, '[]', '', ?, 0, 2)`,
    ).run(cause, id)
  }
  markDataWritten()
  return { ok: true, cause, changed: true }
}
export function setPendingEvidence(
  db: DatabaseSyncLike,
  id: number,
  raw: unknown,
): { ok: true; evidence: string; changed: boolean } | { ok: false; error: string } {
  const evidence = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (evidence === '') return { ok: false, error: '缺少要补的依据' }
  if (evidence.length > MAX_EVIDENCE) return { ok: false, error: `依据最多 ${MAX_EVIDENCE} 字符` }
  const parent = db.prepare('SELECT evidence FROM faults WHERE id = ? AND state = ?').get(id, LIVE) as
    { evidence: string | null } | undefined
  if (parent === undefined) {
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = ?').get(id, RETIRED) as
      { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论补依据' }
      : { ok: false, error: '这条已撤回，恢复后再补' }
  }
  // The answer already says what it rests on: the same sentence again is not news.
  if (String(parent.evidence ?? '').trim() === evidence) return { ok: true, evidence, changed: false }
  const child = db.prepare('SELECT id, evidence FROM faults WHERE parent_id = ? AND state = ?').get(id, INCREMENT) as
    { id: number; evidence: string | null } | undefined
  if (child !== undefined && String(child.evidence ?? '').trim() === evidence) {
    return { ok: true, evidence, changed: false }
  }
  if (child !== undefined && String(child.evidence ?? '').trim() !== '') {
    return { ok: false, error: '这条已经挂着一个待确认的依据，等用户处理完再补' }
  }
  if (child !== undefined) {
    db.prepare("UPDATE faults SET evidence = ?, updated_at = strftime('%s','now') WHERE id = ?").run(evidence, child.id)
  } else {
    db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, evidence, parent_id, hit_count, state)
       VALUES ('', '', '[]', '', ?, ?, 0, 2)`,
    ).run(evidence, id)
  }
  markDataWritten()
  return { ok: true, evidence, changed: true }
}
export function clearPendingWording(
  db: DatabaseSyncLike,
  id: number,
): { ok: true; cleared: string } | { ok: false; error: string } {
  const parent = db.prepare('SELECT id FROM faults WHERE id = ? AND state = ?').get(id, LIVE) as
    { id: number } | undefined
  if (parent === undefined) {
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = ?').get(id, RETIRED) as
      { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论撤回待确认的问法' }
      : { ok: false, error: '这条已撤回，恢复后再改' }
  }
  const child = db.prepare('SELECT id, error FROM faults WHERE parent_id = ? AND state = ?').get(id, INCREMENT) as
    { id: number; error: string } | undefined
  const waiting = String(child?.error ?? '').trim()
  if (child === undefined || waiting === '') return { ok: true, cleared: '' }
  db.prepare("UPDATE faults SET error = '', updated_at = strftime('%s','now') WHERE id = ?").run(child.id)
  dropChildIfEmpty(db, child.id)
  markDataWritten()
  return { ok: true, cleared: waiting }
}
function dropChildIfEmpty(db: DatabaseSyncLike, childId: number): void {
  const row = db.prepare('SELECT error, cause, solution, tags, evidence FROM faults WHERE id = ?').get(childId) as
    | {
        error: string | null
        cause: string | null
        solution: string | null
        tags: string | null
        evidence: string | null
      }
    | undefined
  if (row === undefined) return
  const blank = (value: string | null): boolean => String(value ?? '').trim() === ''
  const steps = parseSolution(row.solution ?? '[]')
    .map((step) => String(step).trim())
    .filter((step) => step !== '')
  if (blank(row.error) && blank(row.cause) && blank(row.tags) && blank(row.evidence) && steps.length === 0) {
    db.prepare('DELETE FROM faults WHERE id = ?').run(childId)
  }
}
function clearWaiting(
  db: DatabaseSyncLike,
  id: number,
  kind: 'delete' | 'evidence' | 'cause' | 'solution' | 'tags',
): { ok: true; cleared: string } | { ok: false; error: string } {
  const parent = db.prepare('SELECT id, state FROM faults WHERE id = ?').get(id) as
    { id: number; state: number } | undefined
  const at = parent === undefined ? -1 : Number(parent.state)
  // A solution increment is also allowed on a retired row (that is how it comes back), so its withdrawal is too.
  if (at !== LIVE && !(kind === 'solution' && at === RETIRED)) {
    return at === RETIRED
      ? { ok: false, error: '这条已撤回，恢复后再改' }
      : { ok: false, error: '只能给已确认结论撤回待确认的改动' }
  }
  if (kind === 'delete') {
    const child = db.prepare('SELECT id, error FROM faults WHERE parent_id = ? AND state = ?').get(id, DELETION) as
      { id: number; error: string } | undefined
    const waiting = String(child?.error ?? '').trim()
    if (child === undefined || waiting === '') return { ok: true, cleared: '' }
    // The row itself goes: `hasDeletion` asks whether one exists, so a blank one would keep the answer locked.
    db.prepare('DELETE FROM faults WHERE id = ?').run(child.id)
    db.prepare("UPDATE faults SET updated_at = strftime('%s','now') WHERE id = ?").run(id)
    markDataWritten()
    return { ok: true, cleared: waiting }
  }
  if (kind === 'solution' || kind === 'tags') {
    const column = kind === 'solution' ? 'solution' : 'tags'
    const child = db
      .prepare(`SELECT id, ${column} AS held FROM faults WHERE parent_id = ? AND state = ?`)
      .get(id, INCREMENT) as { id: number; held: string | null } | undefined
    const raw = String(child?.held ?? '').trim()
    const waiting = kind === 'solution' ? parseSolution(raw).length > 0 : raw !== ''
    if (child === undefined || !waiting) return { ok: true, cleared: '' }
    const empty = kind === 'solution' ? '[]' : ''
    db.prepare(`UPDATE faults SET ${column} = ?, updated_at = strftime('%s','now') WHERE id = ?`).run(empty, child.id)
    dropChildIfEmpty(db, child.id)
    markDataWritten()
    return { ok: true, cleared: raw }
  }
  const column = kind === 'evidence' ? 'evidence' : 'cause'
  const child = db
    .prepare(`SELECT id, ${column} AS held FROM faults WHERE parent_id = ? AND state = ?`)
    .get(id, INCREMENT) as { id: number; held: string | null } | undefined
  const waiting = String(child?.held ?? '').trim()
  if (child === undefined || waiting === '') return { ok: true, cleared: '' }
  db.prepare(`UPDATE faults SET ${column} = '', updated_at = strftime('%s','now') WHERE id = ?`).run(child.id)
  dropChildIfEmpty(db, child.id)
  markDataWritten()
  return { ok: true, cleared: waiting }
}
export function clearPendingDelete(db: DatabaseSyncLike, id: number) {
  return clearWaiting(db, id, 'delete')
}
export function clearPendingEvidence(db: DatabaseSyncLike, id: number) {
  return clearWaiting(db, id, 'evidence')
}
export function clearPendingCause(db: DatabaseSyncLike, id: number) {
  return clearWaiting(db, id, 'cause')
}
export function clearPendingSolution(
  db: DatabaseSyncLike,
  id: number,
): { ok: true; cleared: string[] } | { ok: false; error: string } {
  const result = clearWaiting(db, id, 'solution')
  if (!result.ok) return result
  return { ok: true, cleared: parseSolution(result.cleared) }
}
export function clearPendingTags(
  db: DatabaseSyncLike,
  id: number,
): { ok: true; cleared: string[] } | { ok: false; error: string } {
  const result = clearWaiting(db, id, 'tags')
  if (!result.ok) return result
  return { ok: true, cleared: labelLines(result.cleared) }
}
export function setPendingWording(
  db: DatabaseSyncLike,
  id: number,
  raw: unknown,
): { ok: true; wording: string; changed: boolean } | { ok: false; error: string } {
  const wording = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (wording === '') return { ok: false, error: '缺少要追加的原始错误' }
  if (wording.includes('\n')) return { ok: false, error: '一次只追加一行原始错误' }
  if (wording.length > 300) return { ok: false, error: '追加的原始错误最多 300 字符' }
  const parent = db.prepare('SELECT error FROM faults WHERE id = ? AND state = 1').get(id) as
    { error: string } | undefined
  if (parent === undefined) {
    // A withdrawn row is its own answer: it cannot take an increment either, and saying so beats "not found".
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = 3').get(id) as { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论追加原始错误' }
      : { ok: false, error: '这条已撤回，恢复后再追加' }
  }
  const lines = parent.error
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.includes(wording)) return { ok: true, wording: parent.error, changed: false }
  if (lines.length >= 20) return { ok: false, error: '原始错误已到 20 行上限，先合并旧说法再追加' }
  const child = db.prepare('SELECT id, error FROM faults WHERE parent_id = ? AND state = 2').get(id) as
    { id: number; error: string } | undefined
  // Already waiting: the same sentence twice is one wording, and the second call says so instead of adding it.
  if (child !== undefined && String(child.error ?? '').trim() === wording) {
    return { ok: true, wording, changed: false }
  }
  // Relevance is decided against the row's own wordings, not against the one already waiting: a sentence about a
  // different fault is refused by name however full the child is, and a sentence that does belong is told the
  // real reason it cannot go in yet.
  const shared = tokensOf(wording).some((token) => tokensOf(parent.error).includes(token))
  if (!shared) {
    return {
      ok: false,
      error: '这句和该条目的原始错误没有共同词，判断不是同一故障；如确是新故障，请用 error+cause+solution 新建',
    }
  }
  if (child !== undefined && String(child.error ?? '').trim() !== '') {
    return { ok: false, error: '这条已经挂着一条待确认的新问法，等用户处理完再追加' }
  }
  if (child !== undefined) {
    db.prepare("UPDATE faults SET error = ?, updated_at = strftime('%s','now') WHERE id = ?").run(wording, child.id)
  } else {
    db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, parent_id, hit_count, state)
       VALUES (?, '', '[]', '', ?, 0, 2)`,
    ).run(wording, id)
  }
  markDataWritten()
  return { ok: true, wording, changed: true }
}
export function setPendingTags(
  db: DatabaseSyncLike,
  id: number,
  raw: unknown,
): { ok: true; tags: string[]; changed: boolean } | { ok: false; error: string } {
  const asked = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : []
  const wanted = asked.map((label) => String(label).trim()).filter((label) => label !== '')
  if (wanted.length === 0) return { ok: false, error: '缺少要追加的标签' }
  const parent = db.prepare('SELECT tags FROM faults WHERE id = ? AND state = 1').get(id) as
    { tags: string } | undefined
  if (parent === undefined) {
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = 3').get(id) as { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论追加标签' }
      : { ok: false, error: '这条已撤回，恢复后再追加' }
  }
  const have = new Set(labelLines(parent.tags))
  const fresh = wanted.filter((label) => !have.has(label))
  if (fresh.length === 0) return { ok: true, tags: [], changed: false }
  const child = db.prepare('SELECT id, tags FROM faults WHERE parent_id = ? AND state = 2').get(id) as
    { id: number; tags: string } | undefined
  // What is already waiting counts as "on its way", so the same label filed twice is one line, and a second call
  // for it answers `changed: false` instead of stacking a duplicate.
  const waiting = child === undefined ? [] : labelLines(child.tags)
  const added = fresh.filter((label) => !waiting.includes(label))
  if (added.length === 0) return { ok: true, tags: [], changed: false }
  const next = [...waiting, ...added].join('\n')
  if (child !== undefined) {
    db.prepare("UPDATE faults SET tags = ?, updated_at = strftime('%s','now') WHERE id = ?").run(next, child.id)
  } else {
    db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, parent_id, hit_count, state)
       VALUES ('', '', '[]', ?, ?, 0, 2)`,
    ).run(next, id)
  }
  markDataWritten()
  return { ok: true, tags: added, changed: true }
}
export function setPendingDelete(
  db: DatabaseSyncLike,
  id: number,
  kind: 'wording' | 'solution',
  texts: string[],
): { ok: true; target: string; changed: boolean } | { ok: false; error: string } {
  const asked = Array.isArray(texts) ? texts : [texts]
  const lines = asked.map((one) => String(one ?? '').trim()).filter((one) => one !== '')
  if (lines.length === 0) return { ok: false, error: '缺少要删掉的行' }
  const parent = db.prepare('SELECT id FROM faults WHERE id = ? AND state = ?').get(id, LIVE) as
    { id: number } | undefined
  if (parent === undefined) {
    const gone = db.prepare('SELECT id FROM faults WHERE id = ? AND state = ?').get(id, RETIRED) as
      { id: number } | undefined
    return gone === undefined
      ? { ok: false, error: '只能给已确认结论提删除' }
      : { ok: false, error: '这条已撤回，恢复后再改' }
  }
  const target = lines.map((one) => `${kind}:${one}`).join('\n')
  const child = db.prepare('SELECT id, error FROM faults WHERE parent_id = ? AND state = ?').get(id, DELETION) as
    { id: number; error: string } | undefined
  if (child !== undefined && String(child.error ?? '').trim() === target) {
    return { ok: true, target, changed: false }
  }
  if (child !== undefined && String(child.error ?? '').trim() !== '') {
    return { ok: false, error: '这条已经挂着一个待确认的删除，等用户处理完再提' }
  }
  if (child !== undefined) {
    db.prepare("UPDATE faults SET error = ?, updated_at = strftime('%s','now') WHERE id = ?").run(target, child.id)
  } else {
    db.prepare(
      `INSERT INTO faults (error, cause, solution, tags, parent_id, hit_count, state)
       VALUES (?, '', '[]', '', ?, 0, ?)`,
    ).run(target, id, DELETION)
  }
  markDataWritten()
  return { ok: true, target, changed: true }
}

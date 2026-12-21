import { FaultbookError } from '../contracts/fault.ts'

/** One host call. Bodies are plain JSON; the shape of a result belongs to its endpoint. */
export type PanelCall = (method: string, body?: Record<string, unknown>) => Promise<Record<string, unknown>>

/** A response the panel cannot read: the reader gets a plain sentence, the field name goes to the log. */
function badResponse(action: string, detail: string): FaultbookError {
  console.error(`[dsh-faultbook] ${detail}`)
  return new FaultbookError('bad-request', `${action}失败：返回内容不符合预期`)
}

export async function callUpdate(
  call: PanelCall,
  payload: {
    id: number
    error?: string
    cause?: string
    solution?: string[]
    tags?: string
    evidence?: string | null
  },
): Promise<{ id: number; updated: boolean }> {
  return (await call('entries.update', payload)) as { id: number; updated: boolean }
}

export async function callDiscard(
  call: PanelCall,
  ids: number[],
  mode: 'delete' | 'reject',
): Promise<import('../contracts/api.ts').DiscardResponse> {
  return (await call('entries.discard', {
    ids,
    mode,
  })) as unknown as unknown as import('../contracts/api.ts').DiscardResponse
}

export async function callConfirm(
  call: PanelCall,
  ids: number[],
): Promise<import('../contracts/api.ts').ConfirmResponse> {
  return (await call('entries.confirm', { ids })) as unknown as import('../contracts/api.ts').ConfirmResponse
}

export async function callList(
  call: PanelCall,
  payload: Record<string, unknown>,
): Promise<import('../contracts/api.ts').ListResponse> {
  const value = await call('entries.list', payload)
  if (!Array.isArray(value.entries)) throw badResponse('读取', '列表响应缺少 entries')
  return value as unknown as import('../contracts/api.ts').ListResponse
}

export async function callSettingsWarmup(
  call: PanelCall,
  minEntries?: number,
): Promise<import('../contracts/api.ts').WarmupResponse> {
  const value = await call('settings.warmup', minEntries === undefined ? undefined : { minEntries })
  if (typeof value.minEntries !== 'number') throw badResponse('读取设置', '设置响应缺少 minEntries')
  return value as unknown as import('../contracts/api.ts').WarmupResponse
}

/** The length at which a hit or a proposal calls an entry long; 0 is off. */
export async function callSettingsLongEntry(call: PanelCall, chars?: number): Promise<{ chars: number }> {
  const value = await call('settings.longEntry', chars === undefined ? undefined : { chars })
  if (typeof value.chars !== 'number') throw badResponse('读取设置', '设置响应缺少 longEntry.chars')
  return { chars: value.chars }
}

export async function callSettingsMiss(call: PanelCall, enabled?: boolean) {
  const value = await call('settings.miss', enabled === undefined ? undefined : { enabled })
  if (typeof value.missLog !== 'boolean') throw badResponse('读取设置', '设置响应缺少 missLog')
  return value as { missLog?: boolean; missBroken?: boolean }
}

export async function callMissClear(call: PanelCall): Promise<void> {
  await call('entries.miss.clear')
}

export async function callMissRemove(
  call: PanelCall,
  key: string,
): Promise<import('../contracts/api.ts').MissRemoveResponse> {
  const value = await call('entries.miss.remove', { key })
  if (typeof value.removed !== 'number') throw badResponse('删除', '删除响应缺少 removed')
  return value as unknown as import('../contracts/api.ts').MissRemoveResponse
}

/**
 * Commit one version. The note is the sentence the reader typed to name it; empty means no note at all, so the
 * request carries no field and the commit message stays the bare `snap`.
 */
export async function callHistorySnap(
  call: PanelCall,
  note = '',
): Promise<import('../contracts/api.ts').HistorySnapResponse> {
  const message = String(note ?? '').trim()
  const value = await call('history.snap', message === '' ? {} : { note: message })
  if (typeof value.ok !== 'boolean' || typeof value.changed !== 'boolean') {
    throw badResponse('提交', '提交响应缺少 ok/changed')
  }
  // A commit hash is the whole point of the answer: without it the panel cannot say which version was written.
  if (value.changed && typeof value.commit !== 'string') throw badResponse('提交', '提交响应缺少 commit')
  return value as unknown as import('../contracts/api.ts').HistorySnapResponse
}

export async function callHistoryLog(call: PanelCall): Promise<import('../contracts/api.ts').HistoryLogResponse> {
  const value = await call('history.log')
  if (!Array.isArray(value.versions)) throw badResponse('读取提交历史', '提交历史响应缺少 versions')
  // The branch is a caption, not the answer: a host that cannot name one still lists the versions. Only a real
  // string is kept, so an empty one (detached HEAD) is told apart from a missing one (git could not answer).
  return {
    versions: value.versions,
    ...(typeof value.branch === 'string' ? { branch: value.branch } : {}),
  } as unknown as import('../contracts/api.ts').HistoryLogResponse
}

export async function callHistorySuggest(
  call: PanelCall,
): Promise<import('../contracts/api.ts').HistorySuggestResponse> {
  const value = await call('history.suggest')
  if (typeof value.note !== 'string' || typeof value.changed !== 'boolean') {
    throw badResponse('生成提交说明', '摘要响应缺少 note/changed')
  }
  return value as unknown as import('../contracts/api.ts').HistorySuggestResponse
}

export async function callHistoryRestore(
  call: PanelCall,
  rev: string,
): Promise<import('../contracts/api.ts').HistoryRestoreResponse> {
  const value = await call('history.restore', { rev })
  if (typeof value.ok !== 'boolean' || typeof value.rev !== 'string') {
    throw badResponse('回退', '回退提交响应缺少 ok/rev')
  }
  return value as unknown as import('../contracts/api.ts').HistoryRestoreResponse
}

export async function callMisses(
  call: PanelCall,
  limit: number,
  offset = 0,
): Promise<import('../contracts/api.ts').MissesResponse> {
  const value = await call('entries.misses', { limit, offset })
  if (!Array.isArray(value.rows)) throw badResponse('读取无结果查询', '无结果查询响应缺少 rows')
  return value as unknown as import('../contracts/api.ts').MissesResponse
}

export async function callTrial(call: PanelCall, text: string): Promise<import('../contracts/api.ts').TrialResponse> {
  const value = await call('entries.trial', { text })
  if (typeof value.result !== 'object') throw badResponse('查询', '查询响应缺少 result')
  return value as unknown as import('../contracts/api.ts').TrialResponse
}

/**
 * Every label the live book uses. A host older than this build answers `unknown method`; the caller falls back
 * to the labels of the page it already has instead of losing the chip row.
 */
export async function callTags(call: PanelCall): Promise<string[]> {
  const value = await call('entries.tags', {})
  if (!Array.isArray(value?.tags)) throw badResponse('读取标签', '标签响应缺少 tags')
  return (value.tags as unknown[]).map(String)
}

/**
 * Wait until the host says the book moved.
 *
 * One request stays open on the host's side until a tool writes (or the window closes with nothing to say), which
 * is how an open panel learns about a write it never made. `false` is not a failure: it means nothing happened.
 */
export async function callBookWait(call: PanelCall): Promise<boolean> {
  const value = await call('events.wait', {})
  return value?.changed === true
}

export async function callRetired(
  call: PanelCall,
  limit = 20,
  offset = 0,
): Promise<import('../contracts/api.ts').RetiredResponse> {
  const value = await call('entries.retired', { limit, offset })
  if (!Array.isArray(value.rows)) throw badResponse('读取回收站', '回收站响应缺少 rows')
  return value as unknown as import('../contracts/api.ts').RetiredResponse
}

export async function callRestoreRetired(
  call: PanelCall,
  id: number,
): Promise<import('../contracts/api.ts').RetiredActionResponse> {
  const value = await call('entries.retired.restore', { id })
  if (typeof value.restored !== 'boolean') throw badResponse('恢复', '恢复响应缺少 restored')
  return { ok: true }
}

export async function callPurgeRetired(
  call: PanelCall,
  id: number,
): Promise<import('../contracts/api.ts').PurgeRetiredResponse> {
  const value = await call('entries.retired.purge', { id })
  // The host refuses a live row and an id that no longer exists, so a false answer is not a success that can be
  // shown as one.
  if (value.purged !== true) throw badResponse('彻底删除', '彻底删除响应缺少 purged')
  return value as unknown as import('../contracts/api.ts').PurgeRetiredResponse
}

export async function callBulkRetire(
  call: PanelCall,
  ids: number[],
): Promise<{ retired: number; skipped: number[]; heldBackByPending: number[] }> {
  const value = await call('entries.bulkRetire', { ids })
  if (typeof value.retired !== 'number') throw badResponse('移入回收站', '批量移入回收站响应缺少 retired')
  return value as unknown as { retired: number; skipped: number[]; heldBackByPending: number[] }
}

export async function callOpenFolder(call: PanelCall): Promise<import('../contracts/api.ts').OpenFolderResponse> {
  const value = await call('db.openFolder')
  if (typeof value.ok !== 'boolean' || typeof value.dir !== 'string') {
    throw badResponse('打开文件夹', '打开文件夹响应缺少 ok/dir')
  }
  return value as unknown as import('../contracts/api.ts').OpenFolderResponse
}
/**
 * Ask the host which book this workspace reads, and whether it is there.
 *
 * The request carries no `path`: a field that says nothing is not a switch back to the default one. Sending
 * `{path: ''}` read as a write — the host answered `exists: true` for whatever it resolved, so the panel drew a
 * path with no file behind it and never offered 新建.
 */
export async function callDbPath(call: PanelCall): Promise<import('../contracts/api.ts').DbPathResponse> {
  const value = await call('db.path')
  if (typeof value.dbPath !== 'string') throw badResponse('读取故障手册路径', '数据库路径响应缺少 dbPath')
  return value as unknown as import('../contracts/api.ts').DbPathResponse
}

/** Switch this workspace to the path in the field, or back to the default one for an empty field. */
export async function callSwitchDbPath(
  call: PanelCall,
  path: string,
): Promise<import('../contracts/api.ts').DbPathResponse> {
  const value = await call('db.path', { path })
  if (typeof value.dbPath !== 'string') throw badResponse('切换故障手册路径', '数据库路径响应缺少 dbPath')
  return value as unknown as import('../contracts/api.ts').DbPathResponse
}
/** The merge envelope, whether it is the preview's promise or the execution's result. */
function mergeOf(
  value: Record<string, unknown>,
  action: string,
  detail: string,
): import('../contracts/api.ts').MergeBookResponse {
  if (typeof value.total !== 'number' || typeof value.added !== 'number' || typeof value.merged !== 'number') {
    throw badResponse(action, detail)
  }
  // A host that predates this field answers without it, and a row the preview could not fill a field for is
  // exactly the one this count exists to keep out of the book, so it reads as 0 rows.
  const lacking = Array.isArray(value.lacking) ? value.lacking.map((part) => String(part)) : []
  return {
    ...value,
    incomplete: Number(value.incomplete) || 0,
    lacking,
  } as unknown as import('../contracts/api.ts').MergeBookResponse
}

export async function callMergePreview(
  call: PanelCall,
  path: string,
): Promise<import('../contracts/api.ts').MergeBookResponse> {
  return mergeOf(await call('db.mergePreview', { path }), '预览导入', '预览响应缺少总数或新增数')
}

export async function callMergeFrom(
  call: PanelCall,
  path: string,
): Promise<import('../contracts/api.ts').MergeBookResponse> {
  return mergeOf(await call('db.mergeFrom', { path }), '导入', '导入响应缺少新增数')
}

export async function callAdd(
  call: PanelCall,
  payload: {
    error: string
    cause: string
    solution: string[]
    tags?: string
    evidence?: string | null
  },
): Promise<{ id: number; merged: boolean; appended: { cause: boolean; solution: string[] } }> {
  const value = await call('entries.add', payload)
  if (typeof value.id !== 'number') throw badResponse('添加', '添加响应缺少 id')
  return value as {
    id: number
    merged: boolean
    appended: { cause: boolean; solution: string[] }
  }
}
export async function callRestore(
  call: PanelCall,
  cards: unknown[],
): Promise<{ restored: number; truncated: boolean }> {
  const value = await call('entries.restore', { cards })
  if (typeof value.restored !== 'number') throw badResponse('恢复', '恢复响应缺少 restored')
  return value as { restored: number; truncated: boolean }
}

import { hostService, type Ctx } from '../contracts/ctx.ts'
import { asRecord } from '../contracts/guards.ts'
import { FaultbookError } from '../contracts/fault.ts'
import { isAbsolute, normalize, resolve } from 'node:path'

/** How many detached sessions' folders are kept: a panel only ever draws a handful, and headers never change. */
const STORED_CWD_LIMIT = 256

export function createApiContext(ctx?: Ctx) {
  const log = ctx?.logger

  /**
   * A panel request carries no tool-call session, so its workspace is resolved here, in one order:
   *
   * 1. a live session's working directory, read through the sessions service -- the same `header.cwd` a tool
   *    call reads, and the one that follows a `cd`;
   * 2. the stored header of a detached session, read through `sessionPersistence`, for the session the panel is
   *    drawing while the host holds no agent for it;
   * 3. the header of the session an exec carries, for a tool call;
   * 4. only then the workspace the caller sent, which is what the panel is showing.
   *
   * Guessing from the process cwd would put the table somewhere the tools never look, so an unresolved request
   * is refused rather than defaulted.
   */
  /** A detached session's folder, read once from its stored header. Headers do not change, so both answers stay. */
  const storedCwd = new Map<string, string>()

  /** The session id a panel call carries, when it carries one. */
  const sessionIdOf = (payload: unknown): string => {
    const body = asRecord(payload) ?? {}
    return typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  }

  /** A live session's working directory, which is what its own tools read and what follows a `cd`. */
  const sessionCwdOf = (sessionId: string): string => {
    try {
      const get = (ctx as { get?: (name: string) => unknown } | undefined)?.get
      if (typeof get !== 'function') return ''
      // The host's sessions face is the native one: `get(id)` and `list()`, both functions. The store shape
      // below belongs to the CLIENT face; a host never answers that way, so reading it here was dead code.
      const sessions = get.call(ctx, 'sessions') as { list?: () => unknown; get?: (id: string) => unknown } | undefined
      const one = sessions?.get?.(sessionId) as { header?: { cwd?: unknown }; cwd?: unknown } | undefined
      const live = one?.header?.cwd ?? one?.cwd
      if (typeof live === 'string' && live) return live
      const rows = typeof sessions?.list === 'function' ? sessions.list() : []
      if (!Array.isArray(rows)) return ''
      const row = rows.find((item: unknown) => (item as { id?: unknown } | null)?.id === sessionId) as
        { cwd?: unknown; workspace?: unknown } | undefined
      const cwd = row?.cwd ?? row?.workspace
      return typeof cwd === 'string' ? cwd : ''
    } catch {
      return ''
    }
  }
  /**
   * The folder a call named -- or empty, when it named none.
   *
   * This is only what the caller sent, and what it sends is a client's hint: the panel passes the folder it is
   * showing so that a display and a read cannot disagree. It is not a claim to outrank the host, which is what
   * every row above it in `workspaceFor` is.
   */
  const namedWorkspace = (payload: unknown): string => {
    const body = asRecord(payload) ?? {}
    return typeof body.workspace === 'string' ? body.workspace.trim() : ''
  }

  /**
   * The folder this call is about, in one order, with the caller's hint as the last resort.
   *
   * 1. A live session's working directory: it follows a `cd` and is what the session's own tools read up here.
   * 2. The stored header of a detached session -- the one the panel is showing but the host has no agent for.
   *    Read from the persistence record rather than decoded out of the log, so it costs one header.
   * 3. The header of the session an exec carries.
   * 4. The workspace the caller sent. The panel sends the folder it is showing, so a display and a read agree;
   *    it sits last because it is a hint from a client, and the host's own answer is what a display should then
   *    correct itself to.
   *
   * Empty when none of them answers, and the caller refuses rather than guessing from the process cwd.
   */
  const workspaceFor = async (payload: unknown, given?: unknown): Promise<string> => {
    const sessionId = sessionIdOf(payload)
    if (sessionId) {
      const live = sessionCwdOf(sessionId)
      if (live) return live
      const stored = await storedSessionCwd(sessionId)
      if (stored) return stored
    }
    // A tool call's own session: there is nothing to ask the host that the session does not already say, and a
    // call made outside any session to a resume path must not go looking for a stored record first.
    const carried = given === undefined || given === null ? '' : (asSession(given)?.cwd ?? '')
    if (carried) return carried
    const named = namedWorkspace(payload)
    if (!named) log?.warn('[dsh-faultbook] 无法确定工作区:调用方没有带 workspace,宿主也没有这个会话')
    return named
  }

  /**
   * A detached session's folder, from its stored header.
   *
   * The panel is drawn for whichever session is open, and a session the host holds no agent for still has a
   * record on disk with its header -- the same `header.cwd` the live path reads, written once when the session
   * was made. That header never changes, so one read per session id is all it will ever need.
   *
   * Only the header is looked at, not the log: this runs while a panel is drawing, and decoding whole records
   * there is the cost that makes a cold start feel slow.
   */
  const storedSessionCwd = async (sessionId: string): Promise<string> => {
    if (storedCwd.has(sessionId)) return storedCwd.get(sessionId) ?? ''
    let found = ''
    try {
      const persistence = hostService<{ stat?: (id: string, options?: unknown) => unknown }>(
        ctx as Ctx,
        'sessionPersistence',
      )
      const record = persistence?.stat?.(sessionId, {})
      const settled = record instanceof Promise ? await record : record
      const header = (settled as { header?: { cwd?: unknown } } | null | undefined)?.header
      if (typeof header?.cwd === 'string') found = header.cwd
    } catch {
      found = ''
    }
    // Kept both ways: a session header does not change, so an empty answer is just as final as a folder.
    if (storedCwd.size >= STORED_CWD_LIMIT) storedCwd.delete(storedCwd.keys().next().value as string)
    storedCwd.set(sessionId, found)
    return found
  }

  /** The session an exec carries, when it carries one. */
  const asSession = (given: unknown): { cwd: string; id?: unknown } | null => {
    const session = (
      given as { agent?: { session?: { id?: unknown; header?: { cwd?: unknown; id?: unknown } } } } | null
    )?.agent?.session
    if (!session) return null
    const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : ''
    const id = session.id ?? session.header?.id
    if (!cwd && id === undefined) return null
    return { cwd, id }
  }
  /** Whether a session is about the workspace named: Windows paths differ in case and a trailing separator. */
  const sameFile = (session: { cwd: string } | null, workspace: string): boolean => {
    if (!session || !session.cwd) return false
    const trim = (value: string) => normalize(value).replace(/[\\/]+$/, '')
    const a = trim(session.cwd)
    const b = trim(workspace)
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  }
  /**
   * Which book a call reads: the workspace the caller named, and only failing that the tool call's own session.
   *
   * The panel is one surface shown beside whichever session is open, so it is handed the cwd of the session it
   * is showing and sends it with every call. The tool calls arrive with their own session instead. A call that
   * named a workspace used to be answered by its exec anyway, and the two disagreed -- the panel's path row
   * named one book while the list read another, silently. The named workspace wins because it is the one on
   * screen; a call that names none keeps exactly what it had: its own session, or a refusal rather than a guess.
   */
  const execFor = async (payload: unknown, given?: unknown): Promise<unknown> => {
    const workspace = await workspaceFor(payload, given)
    if (!workspace) {
      if (given !== undefined && given !== null) return given
      throw bad('无法确定这个会话的工作区')
    }
    // A full session stands in for itself only when it is already the book the workspace names: the tool paths
    // read the session id out of the exec and it is what records a miss, so a session that agrees keeps it. A
    // session pointed elsewhere is exactly the case that showed one book and read another.
    if (sameFile(asSession(given), workspace)) return given
    return { agent: { session: { header: { cwd: workspace } } } }
  }
  /** Another book's file, resolved the way `fs.browse` resolves a directory: workspace-relative or absolute. */
  const sourcePathOf = async (payload: unknown): Promise<string> => {
    const body = asRecord(payload) ?? {}
    const asked = typeof body.path === 'string' ? body.path.trim() : ''
    if (!asked) throw bad('缺少要导入的手册文件')
    return isAbsolute(asked) ? asked : resolve(await workspaceFor(payload), asked)
  }

  return { log, workspaceFor, execFor, sourcePathOf }
}

function bad(message: string) {
  return new FaultbookError('bad-request', message)
}

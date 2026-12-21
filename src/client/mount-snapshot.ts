/**
 * The folder a session works in, from the host's Workspace registry.
 *
 * A Workspace is a first-class row on this DSH: it owns a `path` and the `sessionIds` filed under it, so the
 * folder is a lookup rather than a guess. It is also the answer that cannot go stale — a session's own header
 * cwd is captured once when the session starts, while the Workspace follows the agent.
 *
 * Called during render: `useWorkspaces` is a selector hook handed down to the tab body, so this has to run in
 * that body's render, not in a callback.
 *
 * @param useWorkspaces - the slot's selector hook over the Workspace snapshot, when this host provides one.
 * @param sessionId - the session whose Workspace to read.
 * @returns that Workspace's path, or empty when none is filed under this session.
 */
export function workspacePathOf(useWorkspaces: unknown, sessionId: string): string {
  if (sessionId === '' || typeof useWorkspaces !== 'function') return ''
  const select = useWorkspaces as (sel: (s: unknown) => unknown) => unknown
  const found = select((snapshot: unknown) => {
    const items = (snapshot as { items?: unknown } | undefined)?.items
    if (!Array.isArray(items)) return ''
    for (const row of items as Array<{ path?: unknown; sessionIds?: unknown }>) {
      const ids = row?.sessionIds
      if (Array.isArray(ids) && ids.includes(sessionId) && typeof row.path === 'string') return row.path
    }
    return ''
  })
  return typeof found === 'string' ? found : ''
}

/**
 * Whether this session is mid-turn, from the host's session-status snapshot.
 *
 * The panel refreshes when a turn ends: that is the moment a tool's write becomes readable, and the only moment an
 * open panel can learn about a write it did not make itself. Read during render, like the folder above, because
 * both come from selector hooks the slot hands down.
 *
 * @param useSessionStatus - the slot's selector hook over session status, when this host provides one.
 * @param sessionId - the session to read.
 * @returns true while the agent is running for that session.
 */
export function sessionRunningOf(useSessionStatus: unknown, sessionId: string): boolean {
  if (sessionId === '' || typeof useSessionStatus !== 'function') return false
  const select = useSessionStatus as (sel: (s: unknown) => unknown) => unknown
  const status = select((snapshot: unknown) => {
    const get = (snapshot as { get?: (id: string) => unknown } | undefined)?.get
    return typeof get === 'function' ? get.call(snapshot, sessionId) : undefined
  })
  return (status as { running?: unknown } | undefined)?.running === true
}

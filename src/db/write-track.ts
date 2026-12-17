import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Per-call record of whether a write actually reached the database.
 *
 * Routes and tools return the same shapes they always did; this context is the internal channel that tells the
 * caller whether a notify is owed. A timer that flushes hit counts later runs after its caller finished, so
 * setting the flag again on a finished context never wakes anyone on its own.
 */
const scope = new AsyncLocalStorage<{ wrote: boolean }>()

/** Run `fn` and report whether any tracked database write committed inside it. */
export async function trackDataWrites<T>(fn: () => Promise<T>): Promise<{ value: T; wrote: boolean }> {
  const state = { wrote: false }
  const value = await scope.run(state, fn)
  return { value, wrote: state.wrote }
}

/** Record that the current tracked call performed a real database write. */
export function markDataWritten(): void {
  const state = scope.getStore()
  if (state !== undefined) state.wrote = true
}

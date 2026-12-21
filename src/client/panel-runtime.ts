/** The build better-sidebar reports, for the switch's sentence; '' when it is not there to ask. */
export function betterBuild(ctx: { get?: (name: string) => unknown } | undefined): string {
  const better = ctx && typeof ctx.get === 'function' ? ctx.get('betterSidebar') : undefined
  const version = (better as { version?: unknown } | undefined)?.version
  return typeof version === 'string' ? version : ''
}

/**
 * Call `onReturn` when the reader comes back to this panel.
 *
 * A model writes through the tools, so a proposal can land while the panel is open and nobody here asked for it;
 * the host pushes no event for that. Coming back is the moment the change becomes the reader's to act on, so this
 * reports it.
 *
 * Nothing here asks whether the window is visible. The usual case is a model running in the background and the
 * reader switching back: focus can arrive before `visibilitychange`, and `hidden` can still read true at that
 * instant. Gating on it would drop exactly the return this exists for, leaving the queue stale until a manual
 * refresh -- one more read is cheap, a stale queue is the bug.
 *
 * @returns the unsubscribe, which is what an effect returns.
 */
export function watchReturnToPanel(onReturn: () => void): () => void {
  // A render without a browser is how the panel is tested here; there is no window to come back to, and the
  // panel still has to mount rather than throw on the way in.
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  const fire = () => onReturn()
  window.addEventListener('focus', fire)
  document.addEventListener('visibilitychange', fire)
  return () => {
    window.removeEventListener('focus', fire)
    document.removeEventListener('visibilitychange', fire)
  }
}

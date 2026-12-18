/**
 * The one thing the host can say to an open panel: the book moved.
 *
 * The two halves are one product but two runtimes — the host is a Node process, the panel is a browser page — and
 * the channel they have is the panel asking and the host answering. A model writes through the tools, which the
 * panel never sees, so without a way back the reader had to press 刷新. This is that way back, in the shape the
 * existing route already speaks: the panel leaves one request open, and the answer arrives when a write happens
 * (or when the wait runs out, which just means "nothing yet").
 *
 * Deliberately not a broadcast of *what* changed: the panel re-reads through the same calls it always uses, and a
 * wait only says "look again". A payload would be a second, weaker copy of the book.
 */

/** Requests waiting for the next write. Resolving one ends that request with `changed: true`. */
const waiting = new Set<() => void>()

/**
 * How long a single wait may stay open. A proxy or the OS may close a connection that idles too long, and the
 * panel re-opens immediately, so a shorter window costs a few extra requests and nothing else.
 */
export const WAIT_MS = 20_000

/**
 * Wake every waiting request: a write just landed.
 *
 * Called from the tools, which run for whichever workspace their session reads — the panel knows its own book and
 * re-reads it, so a wake that turns out to be about another book costs one read and no wrong answer.
 */
export function notifyBookChanged(): void {
  for (const wake of [...waiting]) wake()
}

/**
 * Hold one answer until a write happens or the window closes.
 *
 * @returns true when a write woke it, false when the wait simply ran out.
 */
export function waitForChange(windowMs: number = WAIT_MS): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (changed: boolean): void => {
      if (settled) return
      settled = true
      waiting.delete(wake)
      clearTimeout(timer)
      resolve(changed)
    }
    const wake = (): void => finish(true)
    const timer = setTimeout(() => finish(false), windowMs)
    // A timer must not keep the process alive on its own: this is a reply, not a job.
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) (timer as { unref?: () => void }).unref?.()
    waiting.add(wake)
  })
}

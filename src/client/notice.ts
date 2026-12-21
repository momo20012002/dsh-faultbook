/**
 * The panel's banner: the question a host switch asks before it moves the panel.
 *
 * Only one sentence stands at a time, and it is the shell's own banner — the shared `Toast` from
 * `@deepseek-ai/dsh-client-ui-primitives`, registered through the shell's `shell.overlay` seat — so this
 * module owns the wording and the state, never a position or a lifetime. Everything here is React-free,
 * so the store can be asserted without a renderer.
 */

/** One banner: the sentence, its treatment, and the action it offers. */
export interface Notice {
  /** The banner's sentence, localized here because this plugin ships one language. */
  readonly text: string
  /** `warning` takes the host's warning glyph; the default treatment is the plain surface. */
  readonly tone?: 'warning'
  /**
   * The action, labelled as a button is: a verb phrase standing on its own. `prefix` is the host's seat
   * for whatever sits between sentence and label.
   */
  readonly action?: { readonly prefix?: string; readonly label: string }
  /**
   * Hold the banner instead of letting it fade: a question the user has to answer must not disappear
   * before they can. The banner then also offers a way out, because the host's banner has no close
   * button of its own.
   */
  readonly persist?: boolean
}

/** The observable the overlay entry subscribes to. */
export interface HostObservable<T> {
  readonly getSnapshot: () => T
  readonly subscribe: (listener: () => void) => () => void
}

/** The notice on screen, keyed so showing the same sentence again restarts its fade. */
export interface NoticeState extends Notice {
  readonly seq: number
  /** What the banner's action does; absent when the sentence only reports. */
  readonly onAction?: () => void
}

/** What the panel publishes into and the overlay entry reads from. */
export interface NoticeSource {
  readonly hooks: {
    readonly notice: HostObservable<NoticeState | null>
    /** The element the banner's horizontal center follows, or null for the whole window. */
    readonly anchor: HostObservable<HTMLElement | null>
  }
  /**
   * Show a notice this panel composed itself, with the action that answers it.
   * @param notice - the sentence, treatment and action label to show.
   * @param onAction - what the action does; omitted, the banner offers no action.
   */
  readonly say: (notice: Notice, onAction?: () => void) => void
  /** Clear the banner; also the banner's own `onDone`. */
  readonly dismiss: () => void
  /** Run the action the banner offered, and retire the banner. */
  readonly requestAction: () => void
  /**
   * Publish the element the banner should center over: the panel that asked, so the question lands on
   * that column instead of the middle of the window. The vertical position stays the host's — this only
   * moves it sideways.
   * @param element - the panel's root node, or null once it goes away.
   */
  readonly setAnchor: (element: HTMLElement | null) => void
  /**
   * Claim the store for one panel instance. Both hosts can hold a panel for a moment during a switch,
   * and a retiring panel's cleanup must not clear what the arriving one published.
   * @param owner - the caller's instance token.
   */
  readonly own: (owner: object) => void
  /**
   * Give the store back: clears the anchor and the banner, but only while `owner` still holds it.
   * @param owner - the caller's instance token, as passed to {@link NoticeSource.own}.
   */
  readonly release: (owner: object) => void
}

/**
 * What sits between the sentence and its label. The host's banner gives the action only a 3px inline
 * margin, which leaves the label crowding the closing bracket, and its `prefix` seat is exactly the place
 * for what goes between the two — so the separator travels there rather than as a trailing space.
 */
export const ACTION_PREFIX = ' '

/**
 * Create the banner store: one snapshot, one listener set, one anchor element, and one owner token.
 * @returns the source the panel publishes into and the overlay entry reads from.
 */
export function createNoticeSource(): NoticeSource {
  let state: NoticeState | null = null
  let seq = 0
  let anchor: HTMLElement | null = null
  let owner: object | null = null
  const listeners = new Set<() => void>()
  const anchorListeners = new Set<() => void>()
  const publish = (notice: Notice | null, onAction?: () => void): void => {
    state = notice === null ? null : { ...notice, seq: ++seq, ...(onAction === undefined ? {} : { onAction }) }
    for (const listener of listeners) listener()
  }
  return {
    hooks: {
      notice: {
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      },
      anchor: {
        getSnapshot: () => anchor,
        subscribe(listener) {
          anchorListeners.add(listener)
          return () => {
            anchorListeners.delete(listener)
          }
        },
      },
    },
    say: (notice, onAction) => {
      publish(notice, onAction)
    },
    dismiss: () => {
      publish(null)
    },
    requestAction: () => {
      const action = state?.onAction
      publish(null)
      action?.()
    },
    setAnchor: (element) => {
      // The panel re-publishes after every render, so an unchanged node must not notify: a new snapshot
      // identity would remount the banner and restart its fade.
      if (anchor === element) return
      anchor = element
      for (const listener of anchorListeners) listener()
    },
    own: (token) => {
      owner = token
    },
    release: (token) => {
      // Only the panel that still holds the store may clear it: during a host switch the retiring
      // panel's cleanup can land after the arriving panel claimed the store and set its own anchor.
      if (owner !== token) return
      owner = null
      if (anchor !== null) {
        anchor = null
        for (const listener of anchorListeners) listener()
      }
      publish(null)
    },
  }
}

/**
 * The one banner store of this client half: the panel publishes into it and the overlay entry reads from
 * it, and both halves ship in the same bundle.
 */
export const notices: NoticeSource = createNoticeSource()

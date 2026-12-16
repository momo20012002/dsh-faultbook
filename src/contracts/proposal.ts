/**
 * The shapes a faultbook_propose entry comes in and goes out as.
 *
 * Pure types (no imports): shared by the proposal entry, its input helpers and the tool adapter, so none of
 * them has to reach back into app/propose.ts for the type. Kept free of any db or node dependency on purpose.
 */

export interface EntryInput {
  id?: unknown
  tags?: unknown
  error?: unknown
  cause?: unknown
  solution?: unknown
  evidence?: unknown
}

export interface EntryResult {
  id: number
  mergedInto?: number
  /**
   * The labels in this write that the book had no row with before. Reported only when a row is created -- a
   * merge never writes `tags`, so there is nothing to review. Named for what it is, because the older name
   * said "new" and was read as "these are the ones that went in": the real landing list is `tags`, and this one
   * is a spelling prompt. Not a refusal either: a genuinely new label is fine, and folding two spellings stays
   * a person's decision.
   */
  firstUseTags?: string[]
  /**
   * True when what this write filed is waiting for a person rather than answering. Set on a wording filed for a
   * confirmed row: the row keeps answering with what it had, and the new sentence joins it only on acceptance.
   */
  pending?: true
  /**
   * Every label the row actually carries, after a default (`通用`) or a merge onto an older row. The same
   * word the caller wrote them under, and the same word the hit answer uses.
   */
  tags?: string[]
  /** The solution steps a confirmed row had waiting that this call withdrew. */
  withdrawnSolution?: string[]
  /** The labels a confirmed row had waiting that this call withdrew. */
  withdrawnTags?: string[]
  /**
   * Why `tags` is not the list the caller sent. Set on a merge, where the row keeps its own labels: without it
   * a caller reads `tags` back as "mine were stored" and spends a second call on `entry` to find out.
   */
  tagsNote?: string
  /**
   * True when the caller brought extra labels and the row already existed, so they were not written. A merge
   * keeps the older row's labels on purpose -- changing an answered row's classification is not a side effect
   * of adding solution -- but saying nothing would read as "they went in".
   */
  tagsDropped?: boolean
  /**
   * Set when the row this write left behind is a document rather than a fix (the wording, the cause and every
   * step together pass the reader's 超长提醒 threshold). Not a refusal -- the write already happened -- but the
   * length is paid on every future hit, and this is the one moment the caller can still shorten it: `{id,
   * cause|solution}` rewrites its own unconfirmed proposal before a person accepts it.
   */
  long?: { chars: number; hint: string }
  error: string
  /**
   * `new`: a row now waits for the user. `pending`: a row already on the 待确认 list took in something it did
   * not have. `attached`: the solution joined a confirmed fault and wait beside it. `unchanged`: the table already
   * said exactly this, so nothing was written. `wording`: the caller's sentence was added to a confirmed row's
   * raw errors, so a future lookup with those words finds it (the answer itself did not change). `tags`: the
   * caller's labels were filed beside a confirmed row and wait like everything else; only the additions travel,
   * so a person's order and their own choices stay exactly as they were.
   */
  state:
    'new' | 'pending' | 'attached' | 'unchanged' | 'filled' | 'amended' | 'merged' | 'wording' | 'tags' | 'rejected'
}

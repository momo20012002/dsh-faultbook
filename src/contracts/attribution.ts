/** Shared entry shape types, free of node:sqlite so domain rules can read them. */

export type Remedy = string[]

/** The row as SQLite stores it: `solution` is JSON text. The column names match the public fault words. */
export interface AttributionRow {
  id: number
  error: string
  cause: string
  solution: string
  /** The row's labels, one per line: the classification first, the API level when it is known. The only
   * copy: the two columns that used to hold them are gone, and readers parse this text. */
  tags: string
  hit_count: number
  /** A URL for a documented entry; null when a person confirmed it from experience. */
  source: string | null
  /** What the conclusion rests on, in the words of whoever proposed it: the log line, the experiment, the
   * document. A person reviewing a machine's proposal needs this more than the sentence it explains. */
  evidence: string | null
  /** The five-state code: 0 waits, 1 answers, 2 is a waiting increment, 3 is withdrawn, 4 is a waiting deletion. */
  state: number
  /**
   * When a person withdrew the answer; 0 while the row is live. A retired row is neither confirmed nor a
   * waiting draft, so it leaves both the answer set and the pending queue until it is explicitly restored.
   */
  retired_at: number
  updated_at: number
}

/** The row as callers see it: `solution` parsed into solution, and the solution still waiting for review. */
export interface Attribution extends Omit<AttributionRow, 'solution'> {
  solution: Remedy
  /** Solutions proposed for this row and not yet accepted; empty when there is nothing to review. */
  proposal: Remedy
  /** A wording proposed for this row and not yet accepted; empty when none waits. The other half of the same
   *  child row, which is why a row can carry both and neither field needs a type of its own. */
  pendingWording: string
  /** A second cause waiting beside the answer; empty when none. Accepted, it replaces the cause. */
  pendingCause: string
  /** A deletion waiting beside the answer, as `wording:<text>` or `solution:<text>`; empty when none. While one is
   *  here the row is read-only: the request names a line by its text, and an edit could change that text. */
  pendingDelete: string
  /** Evidence waiting beside the answer; empty when none. Accepting it fills the field, never rewrites it. */
  pendingEvidence: string
  /** Labels proposed for this row and not yet accepted; empty when none wait. Only additions ever appear here --
   *  a confirmed row's own labels are a person's to keep, reorder or remove. */
  pendingTags: string[]
}

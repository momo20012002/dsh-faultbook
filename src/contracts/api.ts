/** The shapes the panel relies on; database columns never appear here. */
export interface DiscardResponse {
  rejected: number[]
  kept: number[]
  state?: 'rejected'
}

export interface ConfirmResponse {
  verified: boolean
  confirmed: number[]
  skipped: number[]
}

export interface ListResponse {
  entries: EntryContract[]
  total: number
  all: number
  page: number
  pageSize: number
  pages: number
  /** True when these rows came from the word fallback, not from the whole-string filter. */
  loose?: boolean
  [key: string]: unknown
}

/** A withdrawn answer: enough to recognise it and restore it, without putting it back in the answer set. */
export interface RetiredRowContract {
  id: number
  error: string
  cause: string
  /** The row's label text, one label per line: the first line is simply the most important label. */
  tags: string
  /** When the answer was withdrawn, in **milliseconds** — the unit the panel's `stamp()` formats. */
  retiredAt: number
  /** True when any state=2 or state=4 child still hangs on this withdrawn row; restore is disabled until cleared. */
  hasChild: boolean
}

export interface RetiredResponse {
  rows: RetiredRowContract[]
  total: number
}

export interface RetiredActionResponse {
  ok: boolean
  error?: string
}

/** Present on `entries.retired.purge`: the answer is gone for good, and its hit records went with it. */
export interface PurgeRetiredResponse {
  purged: boolean
}

/** Present on `history.snap`: whether a version was written, and the hash of one that was. */
export interface HistorySnapResponse {
  ok: boolean
  /** False when the book matched the last version, so no commit was written. */
  changed?: boolean
  /** The short hash (7 characters) of the version just saved. */
  commit?: string
}

/** One saved version: what the panel's list shows, and what a restore names. */
export interface HistoryVersionContract {
  rev: string
  /** When the commit was made, in milliseconds. */
  at: number
  /** The note written with the save; empty when none was given. */
  note: string
  /** Rows added against the previous version; absent when that version was not measured. */
  added?: number
  /** Rows whose content changed against the previous version; absent when that version was not measured. */
  changed?: number
  /** Rows removed against the previous version; absent when that version was not measured. */
  removed?: number
}

export interface HistoryLogResponse {
  versions: HistoryVersionContract[]
  /**
   * The branch HEAD is on: the panel only reads that line. Empty means a detached HEAD, and the field is
   * absent when git could not answer at all — the panel then shows no branch rather than an error.
   */
  branch?: string
}

/** Present on `history.suggest`: what the next commit would say, and whether it would say anything. */
export interface HistorySuggestResponse {
  /** The sentence 生成 fills in; empty when nothing changed. */
  note: string
  /** False when the book's own rows match the last commit, so 提交 stays disabled. */
  changed: boolean
}

/** Present on `history.restore`: the version put back, and how many book rows it wrote. */
export interface HistoryRestoreResponse {
  ok: boolean
  rev?: string
  rows?: number
}

export interface WarmupResponse {
  minEntries: number
  have: number
  need: number
  /** One entry per label the book uses, most used first; a row counts under each of its labels. */
  labels: { label: string; count: number }[]
}

export interface MissRowContract {
  key: string
  asked: string
  count: number
}

export interface MissesResponse {
  missLog?: boolean
  /** The last attempt to keep a question threw: recording is failing, not off. Cleared by a successful write. */
  missBroken?: boolean
  rows?: MissRowContract[]
  total?: number
}

export interface MissRemoveResponse {
  removed: number
  total: number
}

export interface TrialResponse {
  result: unknown
}

/** The folder the file manager opened for the book. */
export interface OpenFolderResponse {
  ok: boolean
  /** Absolute path of the folder that was opened. */
  dir?: string
  /** True when an existing window was brought forward instead of opening a second one. */
  raised?: boolean
  /**
   * True when there is no book yet, so the workspace was opened instead of its `.dsh-faultbook`.
   *
   * The panel says so on the button's answer: 「已打开工作区（故障手册还没创建）」 is a different outcome from
   * 「已在资源管理器中打开」, and a reader looking for a file that is not there needs to know which they got.
   */
  fellBackToWorkspace?: boolean
}
/** What merging another book would do, and what it did: the source's rows split by outcome. */
export interface MergeBookResponse {
  /** Every row the source table has, retired ones included. */
  total: number
  /** The rows a merge looks at. */
  live: number
  /** The source's unanswered questions, left where they are: a merge adds answers, not another book's drafts. */
  drafts: number
  /** Rows that opened a new entry here. */
  added: number
  /** Rows that joined an entry already on file. */
  merged: number
  /** Rows left alone because this book has withdrawn the same fault. */
  skipped: number
  /** Rows left alone because the source calls them answers yet lacks a field that would make one. */
  incomplete: number
  /** What those rows lacked, one sentence per field with how many rows, e.g. `解决方案 2 条`. */
  lacking: string[]
}
export interface DbPathResponse {
  dbPath?: string
  dbPathInWorkspace?: string
  /** The value was a folder and the default file name was filled in after it. */
  namedFolder?: boolean
  /** A book is on disk at this path; false means the panel offers to create one. */
  exists?: boolean
}

/** A list row in fault words; optional card fields are absent on the collapsed line. */
export interface EntryContract {
  id: number
  error: string
  hitCount: number
  /**
   * The row's label text, one label per line, exactly what the edit form's box shows. There is no separate
   * `domain` or `apiLevel` any more: every line is a label and the first one is simply the most important, so
   * a second field holding any line again would be a second name for the same text.
   */
  tags?: string
  state?: number
  cause?: string
  solution?: string[]
  source?: string | null
  evidence?: string | null
  pendingSolution?: string[]
  /**
   * When the row was last written, in **seconds** (SQLite `strftime('%s')`). The expanded card formats it as a
   * date under the labels; a lookup does not move it (a hit writes `hit_count` only), so it measures edits
   * rather than use.
   */
  updatedAt?: number
  proposal?: string[]
  /** A wording waiting beside this answer, empty when none does: accepted by a person, it becomes another line
   *  of the raw errors that find this row. Both kinds of change hang on the same child row. */
  pendingWording?: string
  /** Labels waiting beside this answer; empty when none. Only additions, so a person's own order is never moved. */
  pendingTags?: string[]
  /** A second cause waiting beside this answer, empty when none. Accepted, it replaces the cause; discarded, the
   *  confirmed one stays. A conclusion is not append-only the way a wording or a label is. */
  pendingCause?: string
  /** Evidence waiting beside this answer, empty when none. A confirmed row keeps its own evidence until accepted. */
  pendingEvidence?: string
  /** `wording:<text>` or `solution:<text>` when a deletion waits; absent otherwise. */
  pendingDelete?: string
}

/** The expanded card: the same row with the fields only the detail view reads. */
export interface CardContract extends EntryContract {
  cause: string
  solution: string[]
}

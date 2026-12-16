/** The public shape of one fault: task words first, database column names never leak past the mapper. */
export interface Fault {
  id: number
  error: string
  cause: string
  solution: string[]
  evidence: string | null
  /** The whole label text, one label per line; the first line is the most important label. */
  tags: string
  source: string | null
  state: number
  pendingSolution: string[]
  hitCount: number
}

/** One error code for HTTP and tools; the message is user-facing Chinese, the code is stable English. */
export type FaultbookErrorCode = 'bad-request' | 'too-large' | 'not-found' | 'conflict' | 'failed'

export class FaultbookError extends Error {
  readonly code: FaultbookErrorCode
  readonly details?: unknown

  constructor(code: FaultbookErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'FaultbookError'
    this.code = code
    this.details = details
  }
}

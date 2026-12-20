/** Tool failures carry a stable code beside the user-facing sentence. */
export interface ToolError {
  ok: false
  code: 'bad-request'
  error: string
}

/** Add a code to any tool result that reports failure, without changing its message or other keys. */
export function withErrorCode<T>(result: T): T | ToolError {
  if (result !== null && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
    const body = result as Record<string, unknown>
    if (typeof body.code !== 'string') return { ...body, code: 'bad-request' } as T | ToolError
  }
  return result
}

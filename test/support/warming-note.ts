import assert from 'node:assert/strict'

/**
 * The cold-start note carries the count, so a test cannot compare it to one fixed string: `have` moves with the
 * book. These two check the shape instead -- the state, and the two numbers the caller acts on -- and pass the
 * caller's own message through so a failure still says which rule it was.
 */
export function expectWarming(note: unknown, message?: string): void {
  const text = String(note ?? '')
  assert.match(text, /^book is warming up: \d+\/\d+ confirmed\./, message)
  assert.match(text, /faultbook_propose \(error, cause, solution, tags\)/, message ?? 'it names the tool and fields')
  assert.match(text, /a row without labels cannot be confirmed/, message ?? 'and why a label matters')
  assert.match(text, /a filing waits for the user before it counts/, message ?? 'and why the number will not move')
}

export function expectStillWarming(note: unknown, message?: string): void {
  assert.match(
    String(note ?? ''),
    /^still warming: \d+\/\d+, \d+ more needed; file a fix instead of asking again$/,
    message,
  )
}

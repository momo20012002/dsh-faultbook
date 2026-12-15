export function appendSolution(solution: string[], incoming: string[]): string[] {
  const out = [...solution]
  for (const step of incoming) if (!out.includes(step)) out.push(step)
  return out
}

export function saneHitCount(value: unknown): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : 1
}

export function saneSource(value: unknown): string | null {
  const text = (typeof value === 'string' ? value : '').trim()
  return text === '' ? null : text.slice(0, 1000)
}

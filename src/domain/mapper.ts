import type { Attribution } from '../contracts/attribution.ts'
import type { Fault } from '../contracts/fault.ts'

/**
 * The only place faults columns become the public fault words.
 *
 * Labels travel as one text (`tags`). There is no `domain` and no `apiLevel`: the first line of that text is
 * simply the most important label and an `API 21` line is a label like any other, so neither is lifted into a
 * field of its own.
 */
export function toFault(row: Attribution): Fault {
  return {
    id: Number(row.id),
    error: row.error,
    cause: row.cause,
    solution: row.solution,
    evidence: row.evidence,
    tags: row.tags,
    source: row.source,
    state: row.state,
    pendingSolution: row.proposal,
    hitCount: Number(row.hit_count),
  }
}

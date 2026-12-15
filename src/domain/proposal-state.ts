/** The states a proposal can land in after one write. */
export type ProposalState =
  'new' | 'pending' | 'attached' | 'unchanged' | 'filled' | 'amended' | 'merged' | 'wording' | 'tags' | 'rejected'

/** What the write did, not what the caller intended. */
export type ProposalEvent = 'PROPOSE' | 'WAIT' | 'ATTACH' | 'NOOP' | 'FILL' | 'AMEND' | 'MERGE' | 'REJECT'

const NEXT: Record<ProposalEvent, ProposalState> = {
  PROPOSE: 'new',
  WAIT: 'pending',
  ATTACH: 'attached',
  NOOP: 'unchanged',
  FILL: 'filled',
  AMEND: 'amended',
  MERGE: 'merged',
  REJECT: 'rejected',
}

/**
 * The state one write lands in. This is an event-to-state table, not a persisted state machine: the row
 * itself carries only columns, and a later save reports its own event without reading a prior state.
 */
export function eventStateOf(event: ProposalEvent): ProposalState {
  return NEXT[event]
}

/** What one save did, as one event; the bools from SaveResult stop at this boundary. */
export function eventOf(saved: {
  merged: boolean
  confirmed: boolean
  proposed: number
  changed: boolean
  filled?: boolean
}): ProposalEvent {
  if (saved.filled) return 'FILL'
  if (!saved.merged) return 'PROPOSE'
  if (saved.confirmed) return saved.proposed > 0 ? 'ATTACH' : saved.changed ? 'AMEND' : 'NOOP'
  return saved.changed ? 'WAIT' : 'NOOP'
}

/**
 * A row that went in with no labels: it waits in the panel and cannot be confirmed as it stands.
 *
 * Confirming needs labels (a row that no tag filter can reach is not findable, which is the one thing a row in
 * the book has to be), so the wait does not end by itself. The sentence says both halves -- what breaks and the
 * one call that fixes it -- because a caller that reads only this line must learn both, and one that reads
 * "no tag filter will find this row" alone may take it as a note about searching rather than about the row never
 * going in at all. #357 landed that way once: written silently, unconfirmable, and finished by hand afterwards.
 */
export const NO_TAGS_NOTE =
  'no tags given: this row cannot be confirmed until it has labels, so it would stay in the panel for good. Send {id, tags} for it now'

/** The note is derived from the settled state, not from a second set of flags. */
export function noteFor(states: ProposalState[], options: { missingTags?: boolean } = {}): string {
  if (states.includes('filled')) {
    return 'a draft was filled with solution; the user still confirms it in the panel before a lookup answers'
  }
  if (states.includes('merged')) return 'recorded: merged into the existing row; nothing new awaits confirmation'
  if (states.includes('rejected')) return 'rejected: the proposal was not written'
  if (states.includes('tags')) {
    // Labels join the same way a wording does: filed, waiting, and only the additions -- a person's order and
    // their existing choices are never touched by a model.
    return 'waiting for the user in the panel: the labels were filed for that confirmed row, and it answers by them only after they accept'
  }
  if (states.includes('wording')) {
    // A wording now waits like an increment does: the row answers from what a person confirmed, and the new
    // sentence joins it only when that person accepts it. A caller that reads this as "added" would keep trying
    // a wording the book cannot answer yet, so the wait comes before anything else in the sentence -- and the
    // sentence names the read that would fail (a re-lookup) before a caller spends a round on it.
    return 'waiting for the user in the panel: the wording was filed for that confirmed row. Do not re-read it expecting a hit -- that comes only after they accept, and a miss here is not a failure'
  }
  if (states.some((state) => state === 'new' || state === 'pending' || state === 'attached')) {
    // A row that went in without labels is in the book but unfindable by tag, and unconfirmable as it stands:
    // the consequence and the one call that fixes it go in the same sentence as the wait.
    if (options.missingTags) return NO_TAGS_NOTE
    return 'waiting for the user in the panel: nothing here is answered by a lookup until they accept it'
  }
  if (states.includes('amended')) return 'recorded: the existing row was amended; nothing new awaits confirmation'
  return 'nothing written: the table already recorded these findings'
}

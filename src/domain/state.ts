/**
 * The five values the `state` column can hold, in one place.
 *
 * This module is shared by both halves: the host (`db/schema.ts`, `db/save.ts`, `app/lookup.ts`, `db/query.ts`) and
 * the browser bundle (`client/pending.ts`, `client/panel-shared.ts`). It holds only numbers and comments, so the
 * panel can import it without pulling `node:sqlite` in -- `db/schema.ts` re-exports these names for the code that
 * already asks it.
 *
 * The meaning of each value:
 * - `WAITING` 0 -- nobody has confirmed it; it sits in the pending list.
 * - `LIVE` 1 -- an answer a lookup may offer.
 * - `INCREMENT` 2 -- the child row holding a change that waits beside a confirmed answer.
 * - `RETIRED` 3 -- withdrawn; in the recycle bin, and not offered as an answer.
 * - `DELETION` 4 -- the child row holding a deletion that waits beside a confirmed answer. Two values could
 *   have shared 3, since a child is told apart by carrying `parent_id`; a value of its own says what the row is
 *   without a second condition every reader has to remember.
 */
export const STATE = {
  WAITING: 0,
  LIVE: 1,
  INCREMENT: 2,
  RETIRED: 3,
  DELETION: 4,
} as const
export const WAITING = STATE.WAITING
export const LIVE = STATE.LIVE
export const INCREMENT = STATE.INCREMENT
export const RETIRED = STATE.RETIRED
export const DELETION = STATE.DELETION
export type StateValue = (typeof STATE)[keyof typeof STATE]

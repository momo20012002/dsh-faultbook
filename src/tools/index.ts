import type { ToolDef } from '../contracts/ctx.ts'
import { notifyBookChanged } from '../book/events.ts'
import { trackDataWrites } from '../db/write-track.ts'
import { makeFaultbookLookup } from './lookup.ts'
import { makeFaultbookPropose } from './propose.ts'
import { makeFaultbookMaintain } from './maintain.ts'

/**
 * The model tools this plugin registers: look one up (or several at once), propose a fix (one or a batch) for the
 * user to accept, and take a row out of the book when it stops being true.
 *
 * Three tools, three verbs, one subject each. `maintain` is deliberately not a mode of `propose`: that tool's every
 * branch files or adds to a conclusion, and an argument that instead removed one would be read as "fix this" as
 * often as "drop this".
 */
export function createToolDefs(): ToolDef[] {
  // A lookup may write a miss or a buffered hit, and propose/maintain may write a change; read modes and calls
  // that changed nothing stay quiet so an open panel is not woken to re-read an unchanged book.
  return [makeFaultbookLookup(), makeFaultbookPropose(), makeFaultbookMaintain()].map((tool) => wakeAfter(tool))
}

/** Wrap one tool so it wakes a waiting panel only when this call actually wrote to the book. */
function wakeAfter(tool: ToolDef): ToolDef {
  const execute = tool.execute
  return {
    ...tool,
    async execute(...args: Parameters<typeof execute>) {
      const { value, wrote } = await trackDataWrites(async () => execute(...args))
      if (wrote) notifyBookChanged()
      return value
    },
  } as ToolDef
}

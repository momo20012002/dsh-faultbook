import type { ToolDef } from '../contracts/ctx.ts'
import { jsonOutput } from '../contracts/output.ts'
import { runMaintain } from '../app/maintain.ts'
import { withErrorCode } from './envelope.ts'

/**
 * The maintain tool: schema only; the action lives in app/maintain.ts.
 *
 * One action, deliberately. Withdrawing a whole answer is a person's call -- it takes a conclusion out of the set
 * a lookup answers from -- and this tool is on the model's side of the line. It may take one wording off a row
 * whose raw error was carrying two sentences, because that is a correction to what the row says this fault looks
 * like, not a judgement about whether the fix still holds.
 */
export function makeFaultbookMaintain(): ToolDef {
  return {
    name: 'faultbook_maintain',
    description:
      "Ask for lines to leave a confirmed row: sentences in the raw error that were never this fault, or steps that are wrong. dropWording {action, id, lines, target} only files the request -- nothing changes until a person accepts it in the panel, and until then the row cannot be edited. Withdrawing a whole row is a person's call in the panel, and so is a cause: file that with faultbook_propose.",
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['dropWording'],
          description: 'dropWording: remove lines from one list',
        },
        id: { type: 'integer', description: 'row id, as lookup returned it' },
        lines: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', maxLength: 8000 },
          description: 'the exact text as stored, one entry per line',
        },
        target: {
          type: 'string',
          enum: ['wording', 'solution'],
          description: 'which list lines come from: wording (raw error) or solution (steps); no default',
        },
      },
      required: ['action', 'id', 'lines', 'target'],
      additionalProperties: false,
    },
    output: jsonOutput(),
    execute(input: Parameters<typeof runMaintain>[0], exec: unknown) {
      return withErrorCode(runMaintain(input, exec))
    },
  }
}

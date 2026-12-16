import type { ToolOutput } from '../contracts/ctx.ts'

/**
 * Every tool answers with one JSON object, handed to the caller as JSON text.
 *
 * The shape stays unconstrained on purpose: a hit, a miss and a batch answer are different objects, and the
 * description says what each one carries. Declaring every branch as a schema would put the lookup's internal
 * branching back in front of the model.
 */
export function jsonOutput(): ToolOutput {
  return {
    schema: { type: 'object' },
    render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
  }
}

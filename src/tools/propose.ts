import type { ToolDef } from '../contracts/ctx.ts'
import { jsonOutput } from '../contracts/output.ts'
import { MAX_BATCH, MAX_EVIDENCE, MAX_TAG_LINE, MAX_TAG_LINES, MAX_TEXT } from '../domain/limits.ts'
import { runProposal } from '../app/propose.ts'
import { withErrorCode } from './envelope.ts'

export type { EntryInput } from '../contracts/proposal.ts'

/** The propose tool: schema only; validation and writes live in app/propose.ts. */
export function makeFaultbookPropose(): ToolDef {
  return {
    name: 'faultbook_propose',
    description:
      'Propose fixes; user accepts in panel. {id,solution} adds to a confirmed row; returns id/state, pendingCount. File only a fix that solved the problem this session (solution run, error gone, seen) and the book does not answer yet; an unverified guess is no reason to file. A waiting row has no conclusion: {id, error|cause|evidence|solution|tags} rewrites it, lines included. On a confirmed row {id,error} files a wording that just solved it, one line, and solution/cause/tags/evidence may ride along in the same call: they wait beside the answer until the user accepts. Empty values withdraw what you filed there: {id,solution:[]}, {id,tags:[]}, {id,cause:""}, {id,evidence:""}. Tags are additions only, never a removal, rewrite or reordering; labels already there are dropped. Cause and evidence wait too; accepting evidence only fills an empty field. Both wait: pending:true and the note are the confirmation, so do not re-read expecting it live. Before filing a wording, check it fits no other row: two similar rows are a person\'s call. Filing twice is safe: state unchanged. Never edits confirmed content. A long row replies long:{chars,hint}. A merge never writes tags (tagsDropped).',
    parameters: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          maxItems: MAX_BATCH,
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer', description: 'row id' },
              tags: {
                type: 'array',
                maxItems: MAX_TAG_LINES,
                items: { type: 'string', maxLength: MAX_TAG_LINE },
                description:
                  'labels in order, first most important; reuse a spelling from faultbook_lookup tags; one the book never used returns as firstUseTags (a spelling prompt, not what was stored -- tags is); [] withdraws waiting labels',
              },
              error: {
                type: 'string',
                maxLength: MAX_TEXT,
                description: 'raw error; not a button name',
              },
              cause: {
                type: 'string',
                maxLength: MAX_TEXT,
                description: 'cause (why it happened)',
              },
              solution: {
                type: 'array',
                items: { type: 'string', maxLength: MAX_TEXT },
                description: 'steps; [] withdraws',
              },
              evidence: {
                type: 'string',
                maxLength: MAX_EVIDENCE,
                description: 'what proves the fix (log line, test output, document); empty withdraws',
              },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['entries'],
      additionalProperties: false,
    },
    output: jsonOutput(),
    async execute(input: Parameters<typeof runProposal>[0], exec: unknown) {
      return withErrorCode(await runProposal(input, exec))
    },
  }
}

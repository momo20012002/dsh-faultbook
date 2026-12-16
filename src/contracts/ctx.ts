/**
 * The slice of the DSH context this plugin uses, written by hand so the bundle imports no DSH runtime
 * package and can mount in any host context without a runtime DSH dependency.
 */
export interface CtxLogger {
  error(...args: unknown[]): void
  warn(...args: unknown[]): void
}

export interface Ctx {
  get(name: string): unknown
  effect(callback: () => unknown, label?: string): void
  /** Run `callback` in a fiber that lives only while every named service is published. */
  inject(names: string[], callback: (scoped: Ctx) => void): void
  logger?: CtxLogger
}

export const name = 'dsh-faultbook'

/** One content block a tool hands back to the caller. */
export interface CtxTextBlock {
  type: 'text'
  text: string
}

/**
 * A tool's declared result.
 *
 * The host registry refuses a definition without `output` and only logs a warning when it does, so a tool that
 * omits it never reaches the model while everything else about the plugin looks healthy. That is the one field
 * the plugin cannot check by running its own code, which is why it is written down here.
 */
export interface ToolOutput {
  /** JSON Schema of the value `execute` returns. */
  schema: Record<string, unknown>
  /** Model-facing content for the returned value. */
  render(args: unknown, value: unknown): CtxTextBlock[]
}

/** A tool definition as the host's registry accepts it. */
export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: ToolOutput
  execute(input: unknown, exec: unknown): Promise<unknown> | unknown
}

/** Read one host service; undefined when the host does not publish it. */
export function hostService<T = unknown>(ctx: Ctx, service: string): T | undefined {
  try {
    return (ctx.get(service) as T | undefined) ?? undefined
  } catch {
    return undefined
  }
}

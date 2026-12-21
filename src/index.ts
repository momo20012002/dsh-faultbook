import { createApi } from './api.ts'
import { API_PREFIX, createApiRoute } from './http.ts'
import { createToolDefs } from './tools/index.ts'
import { hostService, name, type Ctx } from './contracts/ctx.ts'
import { closeStores } from './book/store.ts'
/**
 * dsh-faultbook — host half.
 *
 * Registers the two model tools: look a failure up in the local faults table, and offer a cause
 * for the record. The table itself lives in the session workspace (see store.ts); a suggestion stays
 * invisible until a human confirms it.
 *
 * Imports no cordis/dsh runtime package: only the ctx API and Node builtins, so it shares the host
 * runtime instance and can mount in any host context.
 */

export { name, hostService }
export type { Ctx }

/** Tool names this registry already holds: a live patch reload reuses the object, and registering a name twice would throw. */
const toolNamesByRegistry = new WeakMap<object, Set<string>>()

function ownedToolNames(registry: object): Set<string> {
  let names = toolNamesByRegistry.get(registry)
  if (names === undefined) {
    names = new Set()
    toolNamesByRegistry.set(registry, names)
  }
  return names
}

interface WebServerLike {
  register?: (options: Record<string, unknown>) => unknown
}
interface ToolsLike {
  register?: (definition: unknown) => unknown
}

/**
 * Register the tools. Never throws: a host with no tools service keeps loading.
 *
 * Returning the store disposer matters on shutdown: the host calls a plugin's returned disposer when
 * DSH exits, which is where the cached SQLite connections are closed and their WAL files merged away.
 */
export const apply = (ctx: Ctx, _config?: unknown): (() => void) => {
  const log = ctx.logger
  // Connections, their pending hit/usage counters and the flush timers belong to this plugin instance. On
  // unload or reload they are settled and closed here; otherwise a reload leaves both behind.
  ctx.effect(() => () => closeStores(), 'dsh-faultbook: stores')
  try {
    const api = createApi(ctx)
    ctx.inject(['webServer'], (scoped) => {
      const ws = hostService<WebServerLike>(scoped, 'webServer')
      if (typeof ws?.register !== 'function') {
        log?.warn('[dsh-faultbook] webServer 没有 register,已跳过路由注册。')
        return
      }
      scoped.effect(
        () => ws.register?.({ kind: 'prefix', path: API_PREFIX, handler: createApiRoute({ api, ctx: scoped }) }),
        'dsh-faultbook: http api',
      )
    })
    // No system-prompt section: the reminder to look a failure up before analysing it lived here as a static
    // 22-token sentence with a switch beside it. The switch showed no effect anywhere the reader could see, so
    // it is gone -- the plugin registers its tools and nothing else, and whoever wants the reminder writes it
    // into their own prompt.
    ctx.inject(['tools'], (scoped) => {
      const tools = hostService<ToolsLike>(scoped, 'tools')
      if (typeof tools?.register !== 'function') {
        log?.warn('[dsh-faultbook] tools 没有 register,已跳过工具注册。')
        return
      }
      const names = ownedToolNames(tools)
      for (const def of createToolDefs()) {
        if (names.has(def.name)) continue
        try {
          const disposer = tools.register?.(def)
          names.add(def.name)
          scoped.effect(() => disposer, 'dsh-faultbook: tool ' + def.name)
        } catch (error) {
          log?.warn('[dsh-faultbook] 注册工具失败: ' + def.name, error)
        }
      }
    })
  } catch (error) {
    log?.error('[dsh-faultbook] apply 失败', error)
  }
  return () => closeStores()
}

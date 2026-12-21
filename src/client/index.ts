import { Panel } from './panel.js'
import { LineIcon, bookGlyph } from './icons.js'
import { applyMount, retainNativeTab } from './mount.js'
import { sessionRunningOf, workspacePathOf } from './mount-snapshot.js'
import type { HostCtx } from './mount.js'
import { notices } from './notice.js'
import { SwitchNoticeToast } from './notice-toast.js'
import type { SwitchNoticeInjected } from './notice-toast.js'
const { createElement: h, useEffect } = require('react')

/** The panel owns the whole column now: its pending section sits above the list, inside the panel. */
function Body(props: Record<string, unknown>) {
  // The tab body is the scroll area: without a bounded box the entries overflow and nothing scrolls.
  return h('div', { style: { height: '100%', overflowY: 'auto', overscrollBehavior: 'contain' } }, h(Panel, props))
}

/** The tab glyph: the book the guide entry already draws, at whatever size the host asks for. */
const glyph = (size?: number) => h(LineIcon, { src: bookGlyph(size || 16), size: size || 16 })

interface ClientCtx extends HostCtx {
  logger?: { error?: (...args: unknown[]) => void }
}

interface SlotsService {
  inject?: (name: string, callback: () => unknown) => unknown
  register?: (options: Record<string, unknown>, component: unknown) => unknown
}

function apply(ctx: ClientCtx) {
  // Isolation: never throw from client apply; log only, so the DSH client loader is unaffected.
  try {
    // The switch asks in the shell's banner before it moves the panel. Registered on its own effect: the
    // banner belongs to the shell, not to whichever host happens to carry the panel.
    ctx.inject(['slots'], (scoped) => {
      const slots = scoped.get('slots') as SlotsService | undefined
      if (slots === undefined || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return
      const seat = slots.inject('shell.overlay', () =>
        slots.register?.(
          {
            name: 'shell.overlay',
            id: 'faultbook.switch-notice',
            inject: (): SwitchNoticeInjected => ({
              hooks: { notice: notices.hooks.notice, anchor: notices.hooks.anchor },
              dismiss: notices.dismiss,
              runAction: notices.requestAction,
            }),
          },
          SwitchNoticeToast,
        ),
      )
      // A plain disposer, never the inject fiber itself: Cordis rejects a thenable effect and tears the
      // registration down with it.
      return () => {
        const dispose = seat as { dispose?: () => void } | (() => void) | undefined
        if (typeof dispose === 'function') dispose()
        else if (dispose !== null && typeof dispose === 'object' && typeof dispose.dispose === 'function')
          dispose.dispose()
      }
    })
    // The panel's host is a user preference: DSH's native right Sidebar by default, or the optional
    // dsh-better-sidebar workbench when the switch is on. Exactly one is ever registered, and a host this
    // deployment cannot provide is reported in the switch rather than half-mounted.
    applyMount(ctx, {
      view: Body,
      icon: glyph,
      // Only a tab's own body can close it, so the body lends its close action to the mount module: moving
      // the panel to better-sidebar retires the open native tab instead of orphaning its chip on the right
      // Sidebar's "nothing can view this" notice.
      nativeBody: (props: Record<string, unknown>, render: (scope: Record<string, unknown>) => unknown) => {
        const useTabInfo = props.useTabInfo
        const close =
          typeof useTabInfo === 'function'
            ? (useTabInfo as () => { tab?: { actions?: { close?: () => void } } })().tab?.actions?.close
            : undefined
        useEffect(() => (typeof close === 'function' ? retainNativeTab(close) : undefined), [close])
        // The folder this session works in, from the host's own Workspace registry: a Workspace carries its path
        // and the sessions filed under it, which is the one answer that does not go stale when the agent moves.
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        return render({
          sessionId,
          cwd: workspacePathOf(props.useWorkspaces, sessionId),
          running: sessionRunningOf(props.useSessionStatus, sessionId),
        })
      },
    })
  } catch (error) {
    ctx.logger?.error?.('[dsh-faultbook] 客户端注册异常（已隔离，不影响 DSH）：', error)
  }
}

export { apply }

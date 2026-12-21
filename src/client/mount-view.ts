/**
 * The mount choice as readable answers: which host a stored request means on this page, and what to say
 * about it.
 *
 * Kept out of both halves that use it — mount.ts registers the panel, panel.ts renders the switch —
 * because this is the one piece that needs neither: no services, no React, just the request and what
 * the page publishes. That is also what makes it readable in a test without a browser.
 */

/** Which sidebar carries the panel. */
export type MountMode = 'native' | 'better'

/** What this page publishes right now: whether each host is able to take the panel. */
export interface MountReady {
  nativeReady: boolean
  betterReady: boolean
}

/**
 * Which host the persisted request resolves to, given what this page publishes right now.
 *
 * An unavailable host never becomes the effective one: the other host takes the panel and the switch
 * says why. `none` is the instant before either service publishes, which the mount attempt waits out.
 * @param requested - what the user last chose.
 * @param ready - whether each host can take the panel right now.
 * @returns the host to register, or `none` while neither is published.
 */
export function resolveMode(requested: MountMode, ready: MountReady): MountMode | 'none' {
  if (requested === 'native') return ready.nativeReady ? 'native' : ready.betterReady ? 'better' : 'none'
  return ready.betterReady ? 'better' : ready.nativeReady ? 'native' : 'none'
}

/**
 * Why what is on screen is not what the user asked for.
 *
 * Written, not chatty, and free of service names: the reader is looking at a panel that ended up
 * somewhere else, so each sentence states where it is and, in the same breath, why. The only names that
 * appear are the two the user chose between.
 * @param requested - the host the user asked for.
 * @param effective - the host that actually took the panel.
 * @returns the sentence, or '' when the request is what is on screen.
 */
export function reasonFor(requested: MountMode, effective: MountMode | 'none'): string {
  if (effective === requested) return ''
  if (effective === 'none') return '侧边栏尚未就绪，面板将在就绪后自动显示。'
  return requested === 'better'
    ? '未检测到 dsh-better-sidebar，面板继续显示在内置右侧栏。'
    : '内置右侧栏不可用，面板已切换到 dsh-better-sidebar。'
}

/**
 * What to say when the requested host was absent at mount and has arrived since: the panel stays where
 * it landed (moving a panel the user may be reading would be worse), so the line says the choice is
 * available rather than that it was refused.
 * @param requested - the host the user asked for and is not on screen.
 * @returns the sentence for the row under the capsule.
 */
export function reasonLateReady(requested: MountMode): string {
  return `${requested === 'native' ? '内置右侧栏' : 'dsh-better-sidebar'}已就绪，现在可切换。`
}

/**
 * Why an unavailable host refused the pick. A refusal never records the choice, so the panel is still
 * on the other host when the sentence appears.
 * @param mode - the host the user asked for.
 * @returns the sentence the switch shows.
 */
export function refuseReason(mode: MountMode): string {
  return mode === 'better'
    ? '未检测到 dsh-better-sidebar，或它已被停用。面板继续使用内置右侧栏。'
    : '内置右侧栏不可用，面板继续使用 dsh-better-sidebar。'
}

/**
 * The line under the capsule: what the choice does, for a reader who has not switched yet.
 * @param mount - the resolved status.
 * @returns the sentence under the capsule.
 */
export function mountDetail(mount: { effective: string }): string {
  if (mount.effective === 'none') return '没有可用的挂载位置，面板不显示。'
  return '未自动打开时，在侧边栏「新标签页」重新打开。'
}

/**
 * What the switch's confirmation says it is switching to.
 *
 * The destination is named once, and the workbench carries the build that answered — the reader can see
 * which better-sidebar is about to take the panel without a second line of detection prose. The built-in
 * column has no build of its own to name: it is the shell itself.
 * @param target - the host the user picked.
 * @param version - the build the workbench reported, or '' when it reported none.
 * @returns the sentence the banner shows.
 */
export function mountSwitchTitle(target: string, version: string): string {
  const name = target === 'better' ? 'better-sidebar' : '内置右侧栏'
  return target === 'better' && version !== '' ? `切换到 ${name} ${version}` : `切换到 ${name}`
}

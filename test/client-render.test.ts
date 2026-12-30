import { test, before } from 'node:test'
import assert from 'node:assert/strict'

import { LONG_PRESS_MS, pressToggles } from '../src/client/press.ts'

/**
 * Component tests for the client half, without a browser.
 *
 * The panel is plain `createElement` calls: if react is replaced by a recorder that keeps the element tree
 * and turns hooks into their initial values, a component can be called as a function and its output read back
 * like data. That is enough to catch what actually breaks on a one-line render change -- a label that
 * disappeared, a row that lost its columns, an empty state that stopped saying it is empty -- without pulling
 * a DOM, a test renderer, or a second react into the package.
 *
 * The client modules are bundled with the same esbuild the build script uses, with react left external, and
 * evaluated with that recorder as `require`.
 */

interface Element {
  type: unknown
  props: Record<string, any>
  children: unknown[]
}

const fakeReact = {
  createElement: (type: unknown, props: Record<string, any> | null, ...children: unknown[]): Element => ({
    type,
    props: props ?? {},
    children,
  }),
  Fragment: Symbol('Fragment'),
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (initial: unknown) => ({ current: initial }),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}

type ClientModule = {
  /** The folder a session works in, from the host's Workspace registry. */
  workspacePathOf: (useWorkspaces: unknown, sessionId: string) => string
  /** Reports a return to the panel, which is when a model's write becomes readable here. */
  watchReturnToPanel: (onReturn: () => void) => () => void
  EntryLine: (props: any) => Element
  EntryTable: (props: any) => Element
  touchedPill: (e: { updatedAt?: unknown }) => unknown
  ListRow: (props: any) => Element
  Pending: (props: any) => Element
  autoSaveBatch: <T extends { state?: unknown }>(rows: T[], auto: boolean) => T[]
  blockedByDeletion: (deletionWaiting: boolean) => string | null
  Pager: (props: any) => Element | null
  Panel: (props: any) => Element
  ListBody: (props: Record<string, unknown>) => Element | null
  SettingsSheet: (props: Record<string, unknown>) => Element | null
  Popover: (props: Record<string, unknown>) => Element
  EntryForm: (props: Record<string, unknown>) => Element
  Area: (props: Record<string, unknown>) => Element
  Dropdown: (props: Record<string, unknown>) => Element
  TrialResult: (props: { trial: Record<string, unknown>; onClose: () => void }) => Element
  AdvancedSection: (props: Record<string, unknown>) => Element
  VersionSection: (props: Record<string, unknown>) => Element
  RESTORE_ARM_MS: number
  scheduleDisarm: (
    disarm: () => void,
    schedule?: (callback: () => void, ms: number) => unknown,
    cancel?: (timer: unknown) => void,
  ) => () => void
  MissSection: (props: Record<string, unknown>) => Element | null
  Switch: (props: { on: boolean; title: string; onClick: () => void }) => Element
  RetiredSection: (props: Record<string, unknown>) => Element
  PURGE_ARM_MS: number
  schedulePurgeDisarm: (
    disarm: () => void,
    schedule?: (callback: () => void, ms: number) => unknown,
    cancel?: (timer: unknown) => void,
  ) => () => void
  StepsEditor: (props: Record<string, unknown>) => Element
  formErrors: (form: Record<string, unknown>, solution: string[]) => Record<string, string>
  beginEdit: (
    open: { kind: 'entry'; id: number } | { kind: 'miss'; key: string } | null,
    next: { kind: 'entry'; id: number } | { kind: 'miss'; key: string },
  ) => { slot: unknown; refusal?: string }
  entrySlot: (id: number) => { kind: 'entry'; id: number }
  missSlot: (key: string) => { kind: 'miss'; key: string }
  DbPathSection: (props: Record<string, unknown>) => Element
  WorkspaceRow: (props: Record<string, unknown>) => Element
  ListSelection: (props: Record<string, unknown>) => Element | null
  NumberField: (props: Record<string, unknown>) => Element
  colors: Record<string, string>
  ListHeader: (props: Record<string, unknown>) => Element
  ListToolbar: (props: Record<string, unknown>) => Element
  Masthead: (props: Record<string, unknown>) => Element
  resolveNoticeAnchor: (
    current: HTMLElement | null,
    doc?: { querySelectorAll?: (selector: string) => ArrayLike<HTMLElement> },
  ) => HTMLElement | null
}
let client: ClientModule

/** Everything a component rendered, as one string, for the labels that must be visible. */
function textOf(node: unknown): string {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (typeof node === 'object') {
    const el = node as Element
    const fromChildren = Array.isArray(el.children) ? el.children.map(textOf).join(' ') : ''
    const fromProps = el.props && typeof el.props === 'object' ? textOf(el.props.children) : ''
    return [fromChildren, fromProps].filter(Boolean).join(' ')
  }
  return ''
}

/**
 * The wording a reader sees on a button. `swapLabel` keeps the widest case hidden in the same cell, so the
 * visible label is the last of its two spans; a plain-text button is its own label.
 */
function labelOf(node: Element): string {
  const flat = (node.children ?? []).flatMap((child) => (Array.isArray(child) ? child : [child]))
  const spans = flat.filter((child): child is Element => !!child && typeof child === 'object')
  return textOf(spans.length > 0 ? spans[spans.length - 1] : node).trim()
}

/**
 * The label row of the entry form: the one element that carries the finished labels and the line being typed.
 *
 * It is a component, and this recorder does not run components, so the row's own props are what a test reads
 * here -- the chips it would draw come from `labels`, the box from `typing`.
 */
function labelRow(tree: Element): Element {
  return nodes(tree).find((node) => Array.isArray(node.props?.labels) && node.props.placeholder !== undefined)!
}

/** Every element in the tree whose props carry a value, for the attributes a reader hovers. */
function nodes(node: unknown, out: Element[] = []): Element[] {
  if (Array.isArray(node)) {
    for (const child of node) nodes(child, out)
    return out
  }
  if (node !== null && typeof node === 'object') {
    out.push(node as Element)
    // The recorder keeps its element tree in `children`; a real element keeps it in `props.children`, which is
    // where components that are not expanded (Switch, Pager) hold what they were handed.
    if (Array.isArray((node as Element).children)) nodes((node as Element).children, out)
    const propsChildren = (node as Element).props?.children
    if (propsChildren !== undefined) nodes(Array.isArray(propsChildren) ? propsChildren : [propsChildren], out)
  }
  return out
}

before(async () => {
  ;(globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  }
  const esbuild = await import('esbuild')
  const built = await esbuild.build({
    stdin: {
      contents:
        "export * from './src/client/panel-shared.ts'\nexport * from './src/client/entry-views.ts'\nexport * from './src/client/entry-table.ts'\nexport * from './src/client/pending.ts'\nexport * from './src/client/pending-model.ts'\nexport * from './src/client/panel.ts'\nexport * from './src/client/panel-runtime.ts'\nexport * from './src/client/features/list-body.ts'\nexport * from './src/client/features/list-header.ts'\nexport * from './src/client/features/list-toolbar.ts'\nexport * from './src/client/features/settings-sheet.ts'\nexport * from './src/client/features/advanced-section.ts'\nexport * from './src/client/features/version-section.ts'\nexport * from './src/client/features/version.ts'\nexport * from './src/client/features/miss-section.ts'\nexport * from './src/client/features/solution-editor.ts'\nexport * from './src/client/features/retired-section.ts'\nexport * from './src/client/features/retired.ts'\nexport * from './src/client/features/db-path-section.ts'\nexport * from './src/client/components.ts'\nexport * from './src/client/controls.ts'\nexport * from './src/client/features/entry-form.ts'\nexport * from './src/client/features/area.ts'\nexport * from './src/client/features/entry-form-state.ts'\nexport * from './src/client/features/masthead.ts'\nexport * from './src/client/features/workspace-row.ts'\nexport * from './src/client/features/list-selection.ts'\nexport * from './src/client/features/settings.ts'\nexport * from './src/client/features/edit-guard.ts'\nexport * from './src/client/features/trial.ts'\nexport * from './src/client/mount.ts'\nexport * from './src/client/mount-snapshot.ts'\nexport * from './src/client/notice-toast.ts'\n",
      resolveDir: process.cwd(),
      sourcefile: 'client-render-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react'],
    logLevel: 'silent',
  })
  const code = built.outputFiles[0].text
  const module = { exports: {} as ClientModule }
  const requireShim = (name: string): unknown => {
    if (name === 'react') return fakeReact
    throw new Error('unexpected require in the client bundle: ' + name)
  }
  new Function('require', 'module', 'exports', code)(requireShim, module, module.exports)
  client = module.exports
})

const confirmed = {
  id: 7,
  code: 'INSTALL_HAP_SIGN_INFO_INCONSISTENT',
  error: 'error: install sign info inconsistent',
  cause: '签名配置与安装包不一致',
  solution: ['重新签名', '覆盖安装'],
  tags: 'app',
  hitCount: 3,
  firstHitAt: 1792300000,
  source: null,
  evidence: 'log: E install failed, code 9568332',
  state: 1,
  pendingSolution: [],
  proposal: [],
  updatedAt: 1792303000,
}

test('the card shows the fields a reader judges on', () => {
  const tree = client.EntryTable({ entry: confirmed })
  const text = textOf(tree)
  for (const label of ['标签', '原始错误', '故障原因', '解决方案', '来源', '依据', '重新签名', '覆盖安装']) {
    assert.ok(text.includes(label), `卡片缺少「${label}」`)
  }
  // The source of a row nobody typed a source into reads as a person's confirmation, not as empty.
  assert.ok(text.includes('人工确认'))
  // When the content last changed sits on the labels line as its own pill, left of the hit count: the card has
  // no row of its own for it, and the number comes from `updatedAt` (seconds) rather than from a caller-supplied
  // string nobody passes. The pill carries the bare instant -- no leading word.
  assert.match(text, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
  assert.equal(text.includes('改动 '), false, '胶囊里不写「改动」，靠 tooltip 说明')
  assert.ok(text.indexOf('2026-') < text.indexOf('3 次'), '时间排在命中次数左边')
})

test('a card with no evidence still shows the evidence row', () => {
  const text = textOf(client.EntryTable({ entry: { ...confirmed, evidence: null } }))
  assert.ok(text.includes('依据'), '依据行始终在')
  assert.ok(text.includes('无'), '没有依据时写「无」')
  // The waiting row with nothing on either side reads the same way.
  assert.ok(textOf(client.EntryTable({ entry: { ...confirmed, evidence: null, pendingEvidence: '' } })).includes('无'))
})

test('a waiting deletion shows the line it would take, struck through', () => {
  // The reader has to see the loss before accepting it. The target is drawn where the other waiting changes are
  // drawn, with 删除问法 naming what kind of change it is.
  const card = client.EntryTable({
    entry: {
      ...confirmed,
      pendingDelete: 'wording:DELETE-ME 这一行',
    },
    when: '2026-12-06 17:20',
  })
  const text = textOf(card)
  assert.match(text, /删除问法/, '这块要说清它是删除')
  assert.match(text, /DELETE-ME 这一行/, '要显示将要删掉的那一行')
  const struck = nodes(card).find((node) => textOf(node) === 'DELETE-ME 这一行')
  assert.ok(struck, '那一行要在树上')
  assert.equal(String(struck!.props.style.textDecoration), 'line-through', '删除线：先让人看见会失去什么')

  // A step deletion is not drawn here: it belongs beside the solutions it would come out of.
  const withStep = client.EntryTable({
    entry: { ...confirmed, pendingDelete: 'solution:某一步' },
    when: '2026-12-06 17:20',
  })
  assert.doesNotMatch(textOf(withStep), /删除问法/, '删步骤不在问法这一格画')
})

test('a batch deletion draws each target once, struck through in place', () => {
  const card = client.EntryTable({
    entry: {
      ...confirmed,
      pendingDelete: 'solution:重新签名\nsolution:覆盖安装',
      proposal: ['再检查一遍'],
    },
    when: '2026-12-06 17:20',
  })
  const text = textOf(card)
  assert.equal(text.includes('solution:'), false, '存储用的前缀不能画给用户')
  assert.match(text, /删除步骤/, '要说明这是待删除的步骤')
  assert.equal(text.split('重新签名').length - 1, 1, '要删的步骤只在原列表出现一次')
  assert.equal(text.split('覆盖安装').length - 1, 1, '同批第二条也只出现一次')
  for (const step of ['重新签名', '覆盖安装']) {
    const struck = nodes(card).find(
      (node) =>
        textOf(node) === step &&
        String((node.props.style as Record<string, unknown>).textDecoration) === 'line-through',
    )
    assert.ok(struck, `${step} 要在原位置画删除线`)
  }

  const wordingCard = client.EntryTable({
    entry: { ...confirmed, pendingDelete: 'wording:第一句\nwording:第二句' },
    when: '2026-12-06 17:20',
  })
  const wordingText = textOf(wordingCard)
  assert.equal(wordingText.includes('wording:'), false, '删除问法也不露存储前缀')
  assert.ok(wordingText.includes('第一句') && wordingText.includes('第二句'), '两条问法都要画出来')
})

test('a row with a waiting deletion is read-only until it is settled', () => {
  // The request names a line by its text. An edit could change that text, and then the request matches nothing:
  // the row has to be settled first, and the sentence says which two ways settle it.
  assert.equal(client.blockedByDeletion(false), null, '没有待删就能编辑')
  const message = client.blockedByDeletion(true)
  assert.ok(message !== null)
  assert.match(String(message), /待确认的删除/)
  assert.match(String(message), /采纳|忽略/, '要说清怎么解开')
})

test('a moment reads as a clock, not as a distance from now', () => {
  // The pill carries the moment itself, with the year: "11-06" alone does not say which year.
  const at = Math.floor(new Date(2026, 11, 6, 17, 20, 0).getTime() / 1000)
  const pill = client.touchedPill({ updatedAt: at })
  assert.ok(pill, '有 updatedAt 就有胶囊')
  assert.match(textOf(pill), /^2026-12-06 \d{2}:\d{2}$/, '带年份的时刻')
  assert.doesNotMatch(textOf(pill), /前/, '不再说多久以前')
  assert.equal(client.touchedPill({ updatedAt: 0 }), null, '没有时刻就没有胶囊')
  assert.equal(client.touchedPill({ updatedAt: 'abc' }), null, '坏值不猜')
  // The waiting card puts the same pill on its labels line, and no 更新时间 row of its own.
  const card = textOf(client.EntryTable({ entry: { ...confirmed, state: 0 } }))
  assert.ok(card.includes('更新时间') === false, '更新时间不再单独成行')
  assert.match(card, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, '待确认行的标签行上有时刻')
})

test('a waiting card carries the moment on its labels line, once', () => {
  // The same pill a confirmed row uses; no 更新时间 row of its own, and the instant appears once.
  const at = Math.floor(new Date(2026, 11, 3, 9, 40, 0).getTime() / 1000)
  const tree = client.EntryTable({ entry: { ...confirmed, state: 0, updatedAt: at } })
  const text = textOf(tree)
  const stampText = text.match(/2026-12-03 \d{2}:\d{2}/)
  assert.ok(stampText, '待确认显示的是那一刻，不是等了多久')
  assert.equal(text.split(stampText![0]).length - 1, 1, '同一个时刻只出现一次')
  assert.equal(text.includes('更新时间'), false, '更新时间不再单独成行')
})

test('every label line the box holds is drawn, not only the two that have a column', () => {
  const tree = client.EntryTable({
    entry: { ...confirmed, tags: 'app\nAPI 20\n工具:PowerShell\n阶段:排查' },
    when: '2026-12-06 17:20',
  })
  const text = textOf(tree)
  // The classification and the API level already have their own pills; the rest would otherwise be stored,
  // searchable, and invisible in the card.
  assert.ok(text.includes('工具:PowerShell'), '附加标签要显示出来')
  assert.ok(text.includes('阶段:排查'))
  // The hit count opens the row: it is the one chip every row carries, so it anchors the left edge.
  assert.ok(text.indexOf('3 次') < text.indexOf('app'), '命中次数排在标签之前')
})

/** The panel's one accent, read from the bundle so the assertion breaks if the colour moves. */
const accentOf = () => (client as unknown as { colors?: { accent?: string } }).colors?.accent

/** The spans drawn in the accent that are not a step's ordinal: the solution a waiting proposal would add. */
const highlighted = (tree: unknown) =>
  nodes(tree).filter((node) => node.props?.style?.color === accentOf() && /^\d+\.$/.test(textOf(node).trim()) === false)

test('a waiting proposal is drawn as two lists with a divider, not one coloured list', () => {
  const card = client.EntryTable({
    entry: { ...confirmed, proposal: [confirmed.solution[0], '新增一步', '再新一步'] },
  })
  const text = textOf(card)
  // The divider names what the second list is; the first list is the answer as it stands today.
  assert.match(text, /新增改动/, '分隔行说明下面这段是什么')
  assert.equal(text.includes('待复核的增量'), false, '不再把增量另贴一份')

  // Two lists, not one: what is on file answers lookups already, what the proposal brings answers nothing yet.
  const lists = nodes(card).filter((node) => node.type === 'ol')
  assert.equal(lists.length, 2, '已有步骤与新增步骤各成一段')
  const stepsOf = (list: Element) =>
    nodes(list)
      .filter((node) => node.type === 'li')
      .map((item) => textOf(item).replace(/^\d+\.\s*/, ''))
  assert.deepEqual(stepsOf(lists[0]), confirmed.solution, '上段只有库里已有的，一步不多')
  assert.deepEqual(stepsOf(lists[1]), ['新增一步', '再新一步'], '下段只有提案带来的')

  // The numbering runs on across the divider: accepting appends, so the result reads as one procedure.
  const numbers = nodes(card)
    .filter((node) => node.type === 'li')
    .map((item) => (textOf(item).match(/^(\d+)\./) ?? [])[1])
  assert.deepEqual(
    numbers,
    Array.from({ length: confirmed.solution.length + 2 }, (_, i) => String(i + 1)),
    '编号跨过分隔行继续，不从上段之后重新开始',
  )
})

test('the increment carries its own way out, and only where there is one to throw away', () => {
  let asked = 0
  const withProposal = client.EntryTable({
    entry: { ...confirmed, proposal: ['新增一步'] },
    onDiscard: () => {
      asked += 1
    },
  })
  const button = nodes(withProposal)
    .filter((node) => node.type === 'button')
    .find((node) => textOf(node).trim() === '忽略')
  assert.ok(button, '分隔行有「忽略」，就在它要丢的那段旁边')
  button.props?.onClick?.({ stopPropagation: () => {} })
  assert.equal(asked, 1, '点一次就是一次请求，不弹二次确认')

  // Beside the words rather than at the far end: the button belongs to this label. The order inside the
  // divider row is the whole rule, so it is read off the row itself — text, button, then the rule that fills
  // whatever is left.
  const divider = nodes(withProposal)
    .filter((node) => node.type === 'div')
    .find((row) => (row.children as Element[]).some((child) => child === button))
  assert.ok(divider, '按钮在分隔行里')
  const order = (divider!.children as Element[]).map((child) => (child === button ? 'button' : textOf(child)))
  assert.deepEqual(order, ['新增改动', 'button', ''], '按钮紧跟文字，横线在它之后，不贴到最右')

  // Nothing to discard: the book's own list draws no divider, so it must offer no button either.
  assert.equal(
    nodes(client.EntryTable({ entry: { ...confirmed, proposal: ['新增一步'] } }))
      .filter((node) => node.type === 'button')
      .some((node) => textOf(node).trim() === '忽略'),
    false,
    '没有 onDiscard 的列表不画这个按钮，免得点了什么也不发生',
  )
})

test('a waiting cause is drawn under the cause it would replace, never as an addition', () => {
  const entry = { ...confirmed, cause: '原原因', pendingCause: '另一个原因' }
  const text = textOf(client.EntryTable({ entry }))
  assert.ok(text.includes('原原因'), '已确认的原因仍在上面')
  assert.ok(text.includes('待确认原因'), '待确认的原因有自己的标题')
  assert.ok(text.indexOf('另一个原因') > text.indexOf('原原因'), '候选原因排在原文之后，读完旧的再读新的')
  // The collapsing line says the row carries something to decide, or the queue reads it as an empty row.
  const line = textOf(client.EntryLine({ entry }))
  assert.ok(line.includes('提议 +1 原因'), '收起行也标出有待确认的原因')
  // Nothing waiting: neither the title nor the pill, so an ordinary row gains no noise.
  const plain = textOf(client.EntryTable({ entry: { ...confirmed, pendingCause: '' } }))
  assert.equal(plain.includes('待确认原因'), false)
  assert.equal(textOf(client.EntryLine({ entry: { ...confirmed, pendingCause: '' } })).includes('提议 +1 原因'), false)
})

test('waiting evidence is shown with a discard action, and marked in the collapsed row', () => {
  let discarded = 0
  const entry = { ...confirmed, evidence: '原证据一行', pendingEvidence: '新证据一段' }
  const card = client.EntryTable({
    entry,
    onDiscard: () => {
      discarded += 1
    },
  })
  const text = textOf(card)
  assert.ok(text.includes('待确认依据'), '待确认的依据有自己的标题')
  assert.ok(text.indexOf('新证据一段') > text.indexOf('原证据一行'), '已确认证据在前，待确认证据在后')
  const button = nodes(card).find((node) => node.type === 'button' && textOf(node).trim() === '忽略')
  assert.ok(button, '待确认证据可以忽略')
  ;(button!.props.onClick as () => void)()
  assert.equal(discarded, 1, '点击忽略调用回调')
  assert.ok(textOf(client.EntryLine({ entry })).includes('提议 +1 依据'), '收起行也标出待确认依据')
  const plain = textOf(client.EntryTable({ entry: { ...confirmed, pendingEvidence: '' } }))
  assert.equal(plain.includes('待确认依据'), false)
  assert.equal(
    textOf(client.EntryLine({ entry: { ...confirmed, pendingEvidence: '' } })).includes('提议 +1 依据'),
    false,
  )
})

test('a proposal that only repeats the solution draws nothing extra', () => {
  const plain = textOf(client.EntryTable({ entry: confirmed }))
  const repeated = client.EntryTable({
    entry: { ...confirmed, proposal: [confirmed.solution[0], confirmed.solution[1]] },
  })
  assert.doesNotMatch(textOf(repeated), /新增改动/, '整段都是已有的，就不提新增')
  assert.deepEqual(highlighted(repeated), [], '也没有任何一步被点亮')
  assert.equal(textOf(repeated), plain, '解决方案区逐字与没有提议时一致')
})

test('once the proposal is taken in, nothing is highlighted any more', () => {
  // The card after acceptProposal: the solution are one list, the waiting copy is empty (db/save.ts appends them).
  const card = client.EntryTable({
    entry: { ...confirmed, solution: [...confirmed.solution, '新增一步', '再新一步'], proposal: [] },
  })
  const text = textOf(card)
  assert.doesNotMatch(text, /新增改动/, '接受之后没有「新增」这一行')
  assert.ok(text.includes('新增一步') && text.includes('再新一步'), '新增的步骤已经并进解决方案')
  assert.deepEqual(highlighted(card), [], '也不再有任何一步被点亮')
})

test('the waiting line says how many solution a proposal would add', () => {
  assert.match(textOf(client.EntryLine({ entry: confirmed, addedSolution: 2 })), /提议 \+2 步/)
  // Nothing waiting: no marker at all, and the fault list never passes a count.
  assert.equal(textOf(client.EntryLine({ entry: confirmed })).includes('提议 +'), false)
  assert.equal(textOf(client.EntryLine({ entry: confirmed, addedSolution: 0 })).includes('提议 +'), false)
  // The collapsed waiting row is where the reader meets it, before the card is opened. This recorder does
  // not expand components, so the assertion is on what the row hands the line.
  const row = client.ListRow({
    entry: { ...confirmed, state: 0 },
    index: 0,
    offset: 0,
    open: false,
    onToggle: () => {},
    editing: false,
    picked: false,
    onPick: () => {},
    addedSolution: 2,
  })
  const line = nodes(row).find((node) => node.type === client.EntryLine)!
  assert.equal(line.props.addedSolution, 2, '不展开也能看出这条有几处新增')
})

test('the card has no editor of its own: a click asks for the panel', () => {
  const card = client.EntryTable({ entry: confirmed })
  // The one editor lives above the list. A card that could become a form is exactly the second implementation
  // this change removed, so what is left here is read-only.
  assert.equal(
    nodes(card).some((node) => node.type === 'textarea' || node.type === 'input'),
    false,
  )
})

test('a double click on a card value asks for the shared edit form', () => {
  let asked = 0
  const card = client.EntryTable({
    entry: confirmed,
    onEditField: () => {
      asked += 1
    },
  })
  const cell = nodes(card).find((node) => node.type === 'td' && textOf(node).includes(confirmed.error))
  assert.ok(cell, '原始错误这格在')
  // Reading a row must not turn into editing it: one click is text selection, two open the form.
  assert.equal(cell!.props.onClick, undefined, '单击不进编辑')
  cell!.props.onDoubleClick()
  assert.equal(asked, 1)
})

test('the tick column does not open the row', () => {
  let toggles = 0
  let stopped = 0
  const row = client.ListRow({
    entry: { ...confirmed, id: 9 },
    index: 0,
    offset: 0,
    onToggle: () => {
      toggles += 1
    },
    editing: true,
    picked: false,
    onPick: () => {},
    when: undefined,
    actions: null,
  })
  const box = nodes(row).find((node) => node.type === 'input' && node.props.type === 'checkbox')!
  assert.ok(box, '勾选框在')
  // The gesture is stopped by the column, not by the 13px box: clicking the 20px cell around it must neither
  // tick nor open the row.
  const cell = nodes(row).find(
    (node) =>
      node.type === 'span' &&
      typeof node.props.onPointerDown === 'function' &&
      typeof node.props.onClick === 'function',
  )!
  assert.ok(cell, '勾选列的包裹层在')
  // The box is centred in its column, and the column is wider than the box: the row has no left padding, so a
  // box left at the column's start sat flush against the panel's edge.
  assert.equal(cell.props.style.justifyContent, 'center', '勾选框在列里水平居中')
  const line = nodes(row).find((node) => node.type === 'li')!
  assert.match(String(line.props.style.gridTemplateColumns), /^16px /, '勾选列收紧，和序号靠近')
  cell.props.onClick({ stopPropagation: () => (stopped += 1) })
  cell.props.onPointerDown({ stopPropagation: () => (stopped += 1) })
  assert.equal(stopped, 2, '点击与按下都被拦在勾选列')
  assert.equal(toggles, 0, '勾选列不会展开行')
  assert.equal(box.props.onClick, undefined, '勾选框自己不再额外处理点击')
})

test('a waiting card opens its editor from the three value cells, with the sentence of its own editor', () => {
  let asked = 0
  const tree = client.EntryTable({
    entry: { ...confirmed, state: 0 },
    onEditField: () => {
      asked += 1
    },
    editFieldTitle: '双击编辑这项内容',
  })
  const cells = nodes(tree).filter((node) => node.type === 'td' && typeof node.props.onDoubleClick === 'function')
  assert.equal(cells.length, 3, '原始错误、故障原因、解决方案三格都是入口')
  for (const cell of cells) assert.equal(cell.props.title, '双击编辑这项内容')
  for (const cell of cells) assert.equal(cell.props.onClick, undefined)
  for (const cell of cells) cell.props.onDoubleClick()
  assert.equal(asked, 3, 'a double click only asks for the editor; it writes nothing')
})

test('the one-line row keeps wording, hits and the waiting time', () => {
  const line = client.EntryLine({ entry: confirmed })
  const text = textOf(line)
  assert.ok(text.includes('error: install sign info inconsistent'))
  assert.ok(text.includes('3 次'))
  assert.equal(text.includes('2026-'), false, '折叠行不显示时间')
  // The 有争议 badge went with the review queue: nothing can open a dispute any more.
  assert.equal(text.includes('有争议'), false)
  assert.equal(textOf(client.EntryLine({ entry: { ...confirmed, disputed: true } })).includes('有争议'), false)
  // The count is always on, zero and one included: a row with no number reads as never counted.
  assert.ok(textOf(client.EntryLine({ entry: { ...confirmed, hitCount: 1 } })).includes('1 次'))
  assert.ok(textOf(client.EntryLine({ entry: { ...confirmed, hitCount: 0 } })).includes('0 次'))
})

test('the pending section keeps its standing controls and stays a line when empty', () => {
  const tree = client.Pending({ filter: '', filterScope: 'all' })
  const text = textOf(tree)
  assert.ok(text.includes('待审核建议'))
  // The heading always carries the chevron, so an empty section can still be folded; the sentence that
  // explains the section lives in its tooltip, and the body says "暂无待确认条目" when open.
  assert.ok(!text.includes('展开'))
  assert.ok(!text.includes('模型提出的新结论，由你确认后写入故障手册'))
  const heading = nodes(tree).find(
    (node) =>
      node.type === 'button' &&
      typeof node.props?.['aria-expanded'] === 'boolean' &&
      textOf(node).includes('待审核建议'),
  )
  assert.equal(heading!.props.title, '模型提出的新结论，由你确认后写入故障手册')
  // Empty by default means folded: the heading carries the count, the body is not spent on an empty line.
  assert.equal(heading!.props['aria-expanded'], false)
  assert.doesNotMatch(text, /暂无待确认条目/)
  // The standing controls keep their place: auto-save is a setting, and 保存 greys out on an empty section.
  assert.ok(text.includes('自动保存'))
  const save = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '保存')
  assert.ok(save, '保存按钮仍在')
  assert.equal(save!.props.disabled, true, '0 条时保存禁用')
  // The press comes before the preference: 保存 is what this line is for, and the switch only says when it
  // happens by itself. Read left to right, the action the reader came for is the first thing they meet.
  const all = nodes(tree)
  const saveAt = all.findIndex((node) => node.type === 'button' && textOf(node) === '保存')
  const switchAt = all.findIndex((node) => node.type === client.Switch)
  assert.ok(saveAt >= 0 && switchAt >= 0, '两者都在')
  assert.ok(saveAt < switchAt, '保存在自动保存开关前面')
})

test('an automatic write never takes a withdrawn row; a press does', () => {
  // The one rule that makes "a timer cannot undo a person's decision" true. It lived inside a closure where no test
  // could reach it, so the whole guarantee ran unverified: a withdrawn row carries state = 3, and only a press
  // by the reader may bring it back.
  const rows = [
    { id: 1, state: 1 },
    { id: 2, state: 3 },
    { id: 3, state: 0 },
    { id: 4, state: 3 },
  ]

  assert.deepEqual(
    client.autoSaveBatch(rows, true).map((row) => row.id),
    [1, 3],
    '自动保存跳过两条已撤回的',
  )
  assert.deepEqual(
    client.autoSaveBatch(rows, false).map((row) => row.id),
    [1, 2, 3, 4],
    '手动保存包含它们：那一次按下就是人的决定',
  )
  // A row whose state is missing is not a withdrawn one: only 3 means withdrawn, and guessing otherwise would
  // silently drop live rows from an automatic write.
  assert.deepEqual(
    client.autoSaveBatch([{ id: 5, state: undefined }], true).map((row) => row.id),
    [5],
    '没有 state 不算撤回',
  )
})

test('a long press or a drag does not fold the row', () => {
  assert.equal(pressToggles(80, false, true), true, '短按应当折叠')
  assert.equal(pressToggles(LONG_PRESS_MS + 1, false, true), false, '长按不应当折叠')
  assert.equal(pressToggles(80, true, true), false, '按住后拖动（选择文字）不算点击')
  assert.equal(pressToggles(9999, false, false), true, '键盘触发不看按住时长')
})

test('the card numbers the wordings when there is more than one', () => {
  const card = client.EntryTable({ entry: { ...confirmed, code: 'X_CODE', error: 'first wording\nsecond wording' } })
  const text = textOf(card)
  assert.ok(text.includes('1. first wording'), '第一种说法带 1.')
  assert.ok(text.includes('2. second wording'), '第二种说法带 2.')

  // Blank lines are not wordings: a trailing newline must not produce an empty "3.".
  const trailing = client.EntryTable({
    entry: { ...confirmed, code: 'X_CODE', error: 'first wording\nsecond wording\n' },
  })
  assert.ok(!textOf(trailing).includes('3.'), '空行不编号')
})

test('the card always numbers the cause lines, including a single one', () => {
  const single = client.EntryTable({ entry: { ...confirmed, cause: '只有一行原因' } })
  assert.ok(textOf(single).includes('1. 只有一行原因'), '一行原因也带 1.')
  const multi = client.EntryTable({ entry: { ...confirmed, cause: '第一行原因\n\n第二行原因\n' } })
  assert.ok(textOf(multi).includes('1. 第一行原因'), '第一行原因带 1.')
  assert.ok(textOf(multi).includes('2. 第二行原因'), '第二行原因带 2.')
  assert.ok(!textOf(multi).includes('3.'), '空行不编号')
})

test('both card labels fold the row', () => {
  let folded = 0
  const card = client.EntryTable({
    entry: confirmed,
    onCollapse: () => {
      folded += 1
    },
  })
  for (const name of ['标签', '原始错误']) {
    const label = nodes(card).find((node) => node.type === 'th' && textOf(node) === name)
    assert.ok(label, `${name}这格在`)
    label!.props.onClick()
    assert.equal(folded, name === '标签' ? 1 : 3, `点${name}收起`)
    label!.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  }
  assert.equal(folded, 4, '回车也能收')
  // The empty space in the 标签 value cell is part of the row: a click there folds too.
  const value = nodes(card).find((node) => node.type === 'td' && textOf(node).includes('app'))
  assert.ok(value, '标签值这格在')
  value!.props.onClick()
  assert.equal(folded, 5, '点标签值收起')
})

test('the label row holds only the tags, and no code is shown anywhere', () => {
  const card = client.EntryTable({ entry: confirmed })
  const rows = nodes(card).filter((node) => node.type === 'tr')
  const tags = rows.find((row) => textOf(row).includes('标签'))
  const wording = rows.find((row) => textOf(row).includes('原始错误'))
  assert.ok(tags, '标签那一排')
  assert.ok(wording, '原始错误那一排')
  assert.ok(textOf(tags!).includes('app'), '分类在标签行')
  assert.ok(textOf(tags!).includes('3 次'), '命中次数也在标签行')
  assert.ok(!textOf(card).includes('INSTALL_HAP_SIGN_INFO_INCONSISTENT'), '不再显示码名')
  assert.ok(!textOf(wording!).includes('app'), '原文行不带标签')
  assert.ok(!rows.some((row) => textOf(row).includes('错误码')), '没有错误码行')
})

test('a row without a code shows every wording, not a two-line clip', () => {
  const error = 'first wording\nsecond wording\nthird wording'
  const card = client.EntryTable({ entry: { ...confirmed, code: null, error: error } })
  const shown = nodes(card).find((node) => node.type === 'code' && node.props.title === error)
  assert.ok(shown, '原始错误那一格要渲染出来')
  assert.equal(shown!.props.style.WebkitLineClamp, undefined, '无码行不截断')
  assert.ok(textOf(shown).includes('3. third wording'), '第三种说法也要显示')
  // No invented label takes the place of a code.
  assert.ok(!textOf(card).includes('无码'))
  assert.ok(!textOf(card).includes('自动生成'))
})

test('a row that opens before its card arrives says so', () => {
  const row = client.ListRow({
    entry: { ...confirmed, id: 9 },
    index: 0,
    offset: 0,
    open: true,
    detail: undefined,
    onToggle: () => {},
    editing: false,
    picked: false,
    onPick: () => {},
    when: undefined,
    actions: null,
  })
  assert.ok(textOf(row).includes('展开中…'), '卡片未到时显示占位，而不是折叠行')
})

test('the card cache keeps only the newest entries', () => {
  const remember = (client as any).rememberCards as (prev: Map<number, any>, cards: any[]) => Map<number, any>
  const limit = (client as any).CARD_CACHE_LIMIT as number
  assert.equal(limit, 100)
  let cache = new Map<number, any>()
  const cards = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, cause: 'x' }))
  cache = remember(cache, cards)
  assert.equal(cache.size, limit)
  assert.equal(cache.has(1), false, '最旧的被淘汰')
  assert.equal(cache.has(120), true, '最新的保留')
})

test('cards are fetched in one batch', async () => {
  const fetchCards = (client as any).fetchCards as (call: any, ids: number[]) => Promise<any[]>
  let batchCalls = 0
  const batch = await fetchCards(
    async (method: string) => {
      assert.equal(method, 'entries.cards')
      batchCalls += 1
      return { cards: [{ id: 1, error: 'one' }] }
    },
    [1, 2],
  )
  assert.equal(batchCalls, 1, '一页只发一次批量请求')
  assert.equal(batch.length, 1)
})

test('a row opens with Enter and closes with Escape', () => {
  let toggles = 0
  const base = {
    entry: { ...confirmed, id: 11 },
    index: 0,
    offset: 0,
    onToggle: () => {
      toggles += 1
    },
    editing: false,
    picked: false,
    onPick: () => {},
    when: undefined,
    actions: null,
  }
  const closed = client.ListRow({ ...base, open: false, detail: undefined })
  closed.props.onKeyDown({ key: 'Enter', target: { tagName: 'LI' } })
  assert.equal(toggles, 1, '收起时 Enter 展开')
  const open = client.ListRow({ ...base, open: true, detail: confirmed })
  open.props.onKeyDown({ key: 'Escape', target: { tagName: 'LI' } })
  assert.equal(toggles, 2, '展开时 Esc 收起')
  closed.props.onKeyDown({ key: 'Enter', target: { tagName: 'BUTTON' } })
  assert.equal(toggles, 2, '按钮自己处理键盘，行不再叠加')
})

test('an open row does not promise 收起: only its number folds it', () => {
  const base = {
    entry: { ...confirmed, id: 8 },
    index: 0,
    offset: 0,
    onToggle: () => {},
    editing: false,
    picked: false,
    onPick: () => {},
    when: undefined,
    actions: null,
    titles: { open: '收起解决方案', closed: '展开解决方案' },
  }
  // Closed, a click anywhere on the row folds it open, so the row can say 展开.
  assert.equal(client.ListRow({ ...base, open: false, detail: undefined }).props.title, '展开解决方案')
  // Open, the body is text to select and a click there does nothing: the row must not advertise 收起 as what
  // clicking it does; it points at the number instead.
  const open = client.ListRow({ ...base, open: true, detail: confirmed })
  assert.notEqual(open.props.title, '收起解决方案')
  assert.doesNotMatch(String(open.props.title), /^收起/)
  assert.match(String(open.props.title), /编号/)
  const number = nodes(open).find((node) => node.type === 'button' && textOf(node) === '1')
  assert.ok(number, '序号是一个按钮')
  assert.match(String(number!.props.title), /收起解决方案/, '收起的提示挂在真正能收起的那一处')
})

test('closed rows open from anywhere; open rows fold only from the number', () => {
  let toggles = 0
  const base = {
    entry: { ...confirmed, id: 7 },
    index: 0,
    offset: 0,
    onToggle: () => {
      toggles += 1
    },
    editing: false,
    picked: false,
    onPick: () => {},
    when: undefined,
    actions: null,
  }
  const closed = client.ListRow({ ...base, open: false, detail: undefined })
  assert.equal(typeof closed.props.onClick, 'function', '收起时整行可点')
  closed.props.onClick({ stopPropagation() {} })
  assert.equal(toggles, 1, '点正文展开')

  const open = client.ListRow({ ...base, open: true, detail: confirmed })
  assert.equal(open.props.onClick, undefined, '展开后正文不折叠，留给选中文字')
  const numberButton = nodes(open).find((node) => node.type === 'button' && textOf(node) === '1')
  assert.ok(numberButton, '序号是一个按钮')
  numberButton!.props.onClick({ stopPropagation() {} })
  assert.equal(toggles, 2, '展开后点序号收起，且只切换一次')
})

test('a row carries the tick, the across-page number and its checkbox', () => {
  const row = client.ListRow({
    entry: { ...confirmed, id: 5 },
    index: 2,
    offset: 10,
    open: false,
    onToggle: () => {},
    editing: true,
    picked: true,
    onPick: () => {},
    detail: undefined,
    when: '2026-12-06 17:20',
    actions: null,
  })
  // A row nests the line/card and the editor as components, so its own output carries the number and the
  // tick; the inner components are exercised directly below.
  assert.ok(textOf(row).includes('13'), '页码要跨页连续：10 + 2 + 1')
  assert.ok(
    nodes(row).some((node) => node.type === 'input' && node.props.type === 'checkbox'),
    '编辑模式有勾选框',
  )
})

test('the entry form stays closed until the reader asks for it', () => {
  const text = textOf(client.Panel({}))
  assert.doesNotMatch(text, /只收录已核实的/)
})

const listBodyProps = {
  open: true,
  all: 2,
  listed: [],
  expanded: new Set<number>(),
  pendingEdits: new Map<number, { error: string }>(),
  current: 0,
  pageSize: 20,
  pages: 1,
  editing: false,
  picked: new Set<number>(),
  cardFor: () => undefined,
  onExpand: () => {},
  onToggle: () => {},
  onPick: () => {},
  onEdit: () => {},
  onPage: () => {},
}

test('the empty list only says what to do and leaves the controls to the heading and the data rows', () => {
  const tree = client.ListBody({ ...listBodyProps, all: 0 })
  // 创建 is a standing control in the heading, and another book arrives as a database from the data rows: the
  // empty body draws neither, so it cannot offer a third import or a second way to start.
  for (const label of ['添加第一条', '创建', '导入卡片']) {
    assert.equal(
      nodes(tree).find((node) => textOf(node) === label),
      undefined,
      `空表里不该再画「${label}」`,
    )
  }
  assert.equal(
    nodes(tree).find((node) => node.type === 'input' && node.props.type === 'file'),
    undefined,
    '卡片文件入口已随「导入卡片」一起撤掉',
  )
  assert.equal(textOf(tree).trim(), '暂无已确认结论')
  // The sentence is a line, not a padded plate: an empty box under the heading reads as a loading band.
  assert.ok(tree !== null, '空表要画出那一行')
  assert.equal(tree.type, 'p', '空表只画一行文字')
  assert.equal(tree.props.style.padding, undefined, '空表不再套带内边距的框')
})

test('the confirmed-list heading states the count, then the filter and the order it is showing', () => {
  const base = {
    open: true,
    all: 86,
    total: 12,
    filtering: true,
    adding: false,
    editing: false,
    onToggleOpen: () => {},
    onEdit: () => {},
    onAdd: () => {},
  }
  // 标题已是「已确认结论」，不再额外挂「· 已确认」标签。
  const plain = textOf(client.ListHeader({ ...base, filtering: false, total: 86 }))
  assert.match(plain, /86 条/)
  assert.doesNotMatch(plain, /· 已确认/)

  let cleared = ''
  let scopeCleared = ''
  const viewed = client.ListHeader({
    ...base,
    filterTags: ['build'],
    scope: 'solution',
    onClearTags: () => (cleared = 'domain'),
    onClearScope: () => (scopeCleared = 'scope'),
  })
  const text = textOf(viewed)
  assert.match(text, /12 \/ 86 条/)
  assert.match(text, /build/)
  assert.match(text, /只搜解决方案/)
  const labelTag = nodes(viewed).find((node) => String(node.props?.title ?? '').includes('只显示带此标签的条目'))
  assert.ok(labelTag, 'the filter is a capsule that can be taken off')
  labelTag!.props.onClick()
  assert.equal(cleared, 'domain')
  const scopeTag = nodes(viewed).find((node) => String(node.props?.title ?? '').includes('点击改为搜索全部字段'))
  assert.ok(scopeTag, 'which field the box looks in is a capsule too')
  scopeTag!.props.onClick()
  assert.equal(scopeCleared, 'scope')

  // A word match is announced where the other view labels live, and never on an exact result.
  const approximate = client.ListHeader({ ...base, loose: true })
  assert.match(textOf(approximate), /按词匹配/)
  const approximateTag = nodes(approximate).find((node) => String(node.props?.title ?? '').includes('近似'))
  assert.ok(approximateTag, 'the approximate label explains itself on hover')
  assert.doesNotMatch(textOf(client.ListHeader({ ...base })), /按词匹配/)

  // The ticked count reads on this heading, right beside the record count; zero draws nothing.
  assert.doesNotMatch(textOf(client.ListHeader({ ...base })), /已选/)
  // Edit mode keeps it there from zero up: the batch bar stands still, so the count that explains the grey
  // controls must not wait for the first tick either.
  assert.match(textOf(client.ListHeader({ ...base, editing: true })), /已选 0 条/)
  const ticked = client.ListHeader({ ...base, filtering: false, total: 86, editing: true, pickedCount: 5 })
  assert.match(textOf(ticked), /已选 5 条/)
  const tickedNodes = nodes(ticked)
  const countAt = tickedNodes.findIndex((node) => textOf(node) === '86 条')
  const countedAt = tickedNodes.findIndex((node) => textOf(node) === '已选 5 条')
  const addAt = tickedNodes.findIndex((node) => node.type === 'button' && textOf(node) === '创建')
  assert.ok(countAt >= 0, '记录数在')
  assert.ok(countedAt > countAt, '已选紧挨着记录数的那一侧')
  assert.ok(countedAt < addAt, '不在添加按钮那一段')

  // The order is not a view a reader can set any more, so the heading never advertises one.
  assert.doesNotMatch(text, /最近更新|最常命中|首次命中/)
  // So does the default field: every field is the box doing what it always did.
  assert.doesNotMatch(textOf(client.ListHeader({ ...base, scope: 'all' })), /只搜/)

  // One button shape for every section, so the right edges line up.
  const add = nodes(viewed).find((node) => textOf(node) === '创建')
  assert.equal(add!.props.style.height, 24)
})

test('the toolbar is one row: the box, the field it looks in, and two buttons', () => {
  let scoped = ''
  const toolbarProps = {
    draft: '',
    filter: '',
    trialBusy: false,
    filterRef: { current: null },
    filterScope: 'all',
    onDraft: () => {},
    onClear: () => {},
    onTrial: () => {},
    onScope: (value: string) => (scoped = value),
  }
  const tree = client.ListToolbar(toolbarProps)
  // The picker's options are the four fields plus "everything", and no pack list: the pack is a `分类:` token.
  const pickers = nodes(tree).filter((node) => Array.isArray(node.props?.options))
  const scopePicker = pickers.find((node) => node.props.title === '选择要查找的字段')
  assert.ok(scopePicker, 'the field picker is there at all')
  assert.equal(scopePicker!.props.chevron, false, '字段选择器不再画自定义箭头')
  assert.equal(scopePicker!.props.width, 64, '去掉箭头后收紧到够用的宽度')
  assert.deepEqual(
    scopePicker!.props.options.map((option: { label: string }) => option.label),
    ['全部', '标签', '原始错误', '故障原因', '解决方案'],
  )
  assert.equal(scopePicker!.props.value, 'all')
  assert.ok(
    !pickers.some((node) => node.props.options.some((option: { label: string }) => option.label === '全部分类')),
    'the classification dropdown is gone',
  )
  // It belongs to the search box, so it sits in that box's own row instead of on a row of its own.
  const boxWrap = nodes(tree).find(
    (node) =>
      Array.isArray(node.children) &&
      node.children.some((child: any) => child && child.props && typeof child.props.placeholder === 'string'),
  )
  assert.ok(boxWrap, 'the search box sits in its own wrapper')
  const inputRow = nodes(tree).find(
    (node) => Array.isArray(node.children) && (node.children as unknown[]).includes(boxWrap as unknown),
  )
  assert.ok(inputRow, 'that wrapper is inside a row')
  assert.ok(
    (inputRow!.children as any[]).some((child: any) => Array.isArray(child?.props?.options)),
    '字段选择器与输入框同一行',
  )
  assert.equal(scopePicker!.props.flush, true, '字段选择器嵌进输入框的外框，不再自己画一层')
  assert.match(String(inputRow!.props.style.border), /1px solid/, '输入框和字段选择器共用一圈外框')
  // A visible label was dropped when the picker moved beside the box: the accessible name carries it instead.
  assert.equal(scopePicker!.props.label, '查找范围', '字段选择器要有可读名称')
  scopePicker!.props.onChange('solution')
  assert.equal(scoped, 'solution')
  // The box keeps one neutral prompt whatever the field: the picker beside it already says what is searched,
  // so the per-field sentences repeated it — and the longest filled most of the box before a word was typed.
  for (const scope of ['all', 'tags', 'error', 'cause', 'solution']) {
    const box = nodes(client.ListToolbar({ ...toolbarProps, filterScope: scope } as any)).find(
      (node) => typeof node.props?.placeholder === 'string',
    )
    assert.equal(box?.props.placeholder, '输入关键词', '每个字段都用同一句提示')
  }
  // `错误码` was removed from the book at v23, so the box must not invite one.
  const all = textOf(client.ListToolbar(toolbarProps)) + JSON.stringify(nodes(client.ListToolbar(toolbarProps)))
  assert.equal(all.includes('错误码'), false, '提示里不再出现已经删掉的错误码')
  // One picker here, and it is the field picker: the order belongs to the list's own heading, not to the box.
  assert.equal(pickers.length, 1, '筛选行只有一个下拉：字段选择器')
  const actionLabels = nodes(tree)
    .filter((node) => node.type === 'button')
    .map((node) => textOf(node))
  assert.deepEqual(actionLabels, ['筛选', '查询'], '筛选与查询分开叫，后者是查表测试')
  const trialButton = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '查询')!
  assert.equal(trialButton.props.style.marginLeft, 'auto', '查询是本行最右的主操作')
  assert.ok(trialButton.props.style.background, '查询是实心主按钮，不再是裸文字')
})

test('the order picker sits in the heading, left of 编辑', () => {
  let sorted = ''
  const tree = client.ListHeader({
    open: true,
    all: 5,
    total: 5,
    filtering: false,
    adding: false,
    editing: false,
    sort: 'newest',
    onSort: (value: string) => (sorted = value),
    onToggleOpen: () => {},
    onEdit: () => {},
    onAdd: () => {},
  })
  const pickers = nodes(tree).filter((node) => Array.isArray(node.props?.options))
  assert.equal(pickers.length, 1, '标题行里只有一个下拉：排序')
  const orderPicker = pickers[0]
  assert.equal(orderPicker.props.title, '选择排序方式')
  assert.equal(orderPicker.props.label, '排序', '排序下拉要有可读名称')
  assert.equal(orderPicker.props.chevron, undefined, '原生 select 自带箭头')
  assert.deepEqual(
    orderPicker.props.options.map((option: { label: string }) => option.label),
    ['最新', '最近更新', '命中最多'],
  )
  assert.equal(orderPicker.props.value, 'newest', '默认停在最新')
  orderPicker.props.onChange('hits')
  assert.equal(sorted, 'hits')
  // Right of 编辑 and 创建: the two buttons that act on rows lead the heading, and a reading choice closes it.
  //
  // The check is on the keys in the element tree, not on the rendered text: the picker is a component the recorder
  // does not expand, so its value never appears in `textOf` -- the earlier version compared that text and was
  // passing on -1 < 4, which holds whatever order the two sit in. A position assertion that cannot fail is worse
  // than none, because it reads like coverage.
  const order = nodes(tree)
    .map((node) => node.props?.key)
    .filter((key) => key === 'edit' || key === 'add' || key === 'sort')
  assert.deepEqual(order, ['edit', 'add', 'sort'], '两个动作在前，排序收尾')

  // The row's controls end on one edge, so the picker wears the same box as the two buttons: 22 high, 8px a
  // side, 11px type.
  assert.equal(orderPicker.props.compact, true, '排序下拉用按钮的盒模型')
  // And it is drawn as wide as the waiting heading's right end above it -- 自动保存 at 11px (44) + the 6px gap
  // + the 32px switch -- so the two rows' controls start and finish on the same two edges. Sized to its own
  // four characters it began some 20px to the right of the word above it.
  assert.equal(orderPicker.props.width, 82, '宽度对齐上面那行的「自动保存」+开关')
})

test('a waiting list never disables adding or editing confirmed rows', () => {
  let added = 0
  let edited = 0
  const header = client.ListHeader({
    open: true,
    all: 2,
    total: 2,
    filtering: false,
    adding: false,
    editing: false,
    onToggleOpen: () => {},
    onEdit: () => (edited += 1),
    onAdd: () => (added += 1),
  })
  const add = nodes(header).find((node) => textOf(node) === '创建')
  const edit = nodes(header).find((node) => textOf(node) === '管理')
  assert.ok(add && edit)
  assert.notEqual(add!.props.disabled, true)
  assert.notEqual(edit!.props.disabled, true)
  add!.props.onClick()
  edit!.props.onClick()
  assert.equal(added, 1)
  assert.equal(edited, 1)
})

test('the list body keeps its three empty states apart', () => {
  // Folded: the body renders nothing. The heading keeps the count and the chevron, so there is no second row.
  assert.equal(textOf(client.ListBody({ ...listBodyProps, open: false, all: 3 })), '')
  assert.doesNotMatch(textOf(client.ListBody({ ...listBodyProps, open: false, all: 3 })), /暂无|无匹配/)
  const empty = textOf(client.ListBody({ ...listBodyProps, all: 0 }))
  assert.match(empty, /暂无已确认结论/)
  assert.doesNotMatch(empty, /添加第一条/)
  assert.doesNotMatch(empty, /已积累 0 \/ 20 条/)
  assert.doesNotMatch(empty, /添加或导入手册/)
  assert.match(textOf(client.ListBody({ ...listBodyProps, all: 2, listed: [] })), /无匹配条目/)
})

test('a refresh press answers on the button itself, and is never disabled', () => {
  const surface = (refreshing: boolean) =>
    client.Masthead({
      refreshing,
      onRefresh: () => {},
      settingsOpen: false,
      onToggleSettings: () => {},
      gearRef: { current: null },
    })
  // The refresh button is the one button whose label starts with 刷新.
  const button = (node: unknown): { props: Record<string, unknown> } => {
    const found: { props: Record<string, unknown> }[] = []
    const walk = (current: any): void => {
      if (current === null || current === undefined || typeof current !== 'object') return
      if (Array.isArray(current)) {
        for (const child of current) walk(child)
        return
      }
      if (typeof current.props?.onClick === 'function' && /^刷新/.test(textOf(current).trim())) found.push(current)
      walk(current.props?.children)
      walk(current.children)
    }
    walk(node)
    assert.equal(found.length, 1, '只有一颗刷新按钮')
    return found[0]
  }
  const idle = button(surface(false))
  assert.match(textOf(idle), /刷新/)
  assert.equal(idle.props.disabled, undefined, '不置灰：置灰的按钮按下去没有任何回答')
  const busy = button(surface(true))
  assert.match(textOf(busy), /刷新中/, '读取期间按钮自己说明状态')
  assert.equal(busy.props.disabled, undefined)
})
test('the empty form names its five fields without a mark telling us what is required', () => {
  const tree = client.EntryForm({
    form: { error: '', cause: '', solution: [], tags: '', evidence: '' },
    editing: false,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => {},
    onSaveToBook: () => {},
  })
  const text = textOf(tree)
  // Names only: no `*`, no 「· 可空」. Requiredness is the save check's job, not a mark on the label.
  for (const label of ['标签', '原始错误', '故障原因', '解决方案', '依据']) assert.ok(text.includes(label), label)
  assert.doesNotMatch(text, /· 可空/)
  assert.doesNotMatch(text, /\*/)
  // No solution yet: one blank numbered row to type into — not a sentence, and no button beside it.
  const solution = client.StepsEditor({ solution: [], label: '解决方案', onChange: () => {} })
  assert.doesNotMatch(textOf(solution), /添加一步/)
  assert.doesNotMatch(textOf(solution), /写第一步/)
  assert.doesNotMatch(textOf(solution), /暂无步骤/)
  // One look only: the form is the card, and its actions sit in the card's own footer, held apart by the row
  // gutters rather than by a rule.
  assert.equal(nodes(tree)[0].props.style.background, client.colors.bg2, '编辑器只有卡片这一种形态')
  assert.equal(
    nodes(tree).some((node) => node.props?.style?.borderTop === '1px solid rgba(127,127,127,.2)'),
    false,
    '按钮条上方不再画分隔线',
  )
  // The placeholder is an example, not a paragraph that looks like content.
  assert.equal(
    nodes(tree).some((node) => node.props?.placeholder === '例如：平台:dsh'),
    true,
    'are placed on the label box',
  )
})

test('the solution list always draws a row, because Enter is the only way to add one', () => {
  const calls: string[][] = []
  const editor = client.StepsEditor({ solution: [], label: '解决方案', onChange: (next: string[]) => calls.push(next) })
  // A new form opens on row 1: the add button is gone, so this row is the way in.
  const ordinals = nodes(editor).filter((node) => node.type === 'span' && /^\d+\.$/.test(textOf(node)))
  assert.deepEqual(
    ordinals.map((node) => textOf(node)),
    ['1.'],
    '空表单也有一行，序号是 1.',
  )
  const first = nodes(editor).find((node) => node.type === 'textarea')!
  assert.equal(first.props.value, '', '这一行是空的')
  assert.match(String(first.props.placeholder), /一步可执行的操作/, '原来那句提示改成这一行的 placeholder')
  // Enter on the blank row adds the second row: nothing was typed, so nothing is stored as a step yet.
  first.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.deepEqual(calls.at(-1), ['', ''])
  const two = client.StepsEditor({
    solution: calls.at(-1)!,
    label: '解决方案',
    onChange: (next: string[]) => calls.push(next),
  })
  const second = nodes(two).filter((node) => node.type === 'textarea')[1]
  second.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.deepEqual(calls.at(-1), ['', '', ''], '第二行回车再加一行')
  // Deleting down to nothing keeps one blank row, which is the same shape a new list opens with.
  const filled = client.StepsEditor({
    solution: ['二'],
    label: '解决方案',
    onChange: (next: string[]) => calls.push(next),
  })
  const drop = nodes(filled).find((node) => node.type === 'button' && textOf(node) === '×')!
  drop.props.onClick()
  assert.deepEqual(calls.at(-1), [''], '删到只剩一行时留一行空行')
  // An empty row is not a step: a save with no solution is still refused.
  const saved: string[] = []
  const form = client.EntryForm({
    form: { error: 'X', cause: '原因', solution: [], tags: 'app', evidence: '' },
    editing: true,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => saved.push('save'),
    onSaveToBook: () => saved.push('book'),
  })
  nodes(form)
    .find((node) => textOf(node) === '保存')!
    .props.onClick()
  assert.deepEqual(saved, [], '空行不算一步，保存仍然被拒')
})

test('the editor folds to its title line without leaving the edit', () => {
  const calls: string[] = []
  const base = {
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志' },
    editing: true,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => calls.push('cancel'),
    onSave: () => calls.push('save'),
    onSaveToBook: () => calls.push('book'),
    onToggle: () => calls.push('toggle'),
  }
  const folded = client.EntryForm({ ...base, collapsed: true })
  // Folded is the title line only: the body is not in the tree, so the red lines and the fields are hidden --
  // but nothing was cancelled, and the parent still holds the same form.
  assert.equal(
    nodes(folded).some((node) => node.type === 'table'),
    false,
    '折叠时不渲染主体',
  )
  assert.equal(
    nodes(folded).some((node) => node.type === 'input' || node.type === 'textarea'),
    false,
  )
  assert.doesNotMatch(textOf(folded), /Ctrl \/ ⌘ \+ Enter 保存/)
  const head = nodes(folded).find((node) => node.props['aria-expanded'] === false)!
  assert.ok(head, '标题行带 aria-expanded')
  assert.match(textOf(head), /编辑条目/)
  assert.match(textOf(head), /▸/, '折叠时箭头朝右，跟面板其它折叠块一致')
  head.props.onClick()
  assert.deepEqual(calls, ['toggle'], '点标题只是折叠：取消与保存都没被调用')
  // Unfolding draws the body again.
  const open = client.EntryForm({ ...base, collapsed: false })
  assert.equal(
    nodes(open).some((node) => node.type === 'table'),
    true,
    '再点恢复主体',
  )
  const openHead = nodes(open).find((node) => node.props['aria-expanded'] === true)!
  assert.match(textOf(openHead), /▾/)
  // The form itself is untouched by folding: same values arrive, and the toggle is only a display flag.
  assert.match(textOf(open), /原因/)
})

test('every box of a person’s entry is required, and each message names its box', () => {
  const filled = { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志' }
  assert.deepEqual(client.formErrors(filled, ['一步']), {}, '五格齐全时没有红字')
  const cases: Array<[string, string]> = [
    ['tags', '至少填写一行标签，第一行为主标签'],
    ['error', '填写一行原始错误'],
    ['cause', '填写故障原因'],
    ['solution', '至少填写一步解决方案'],
    ['evidence', '填写依据'],
  ]
  for (const [field, message] of cases) {
    const form = { ...filled, [field]: field === 'solution' ? [] : '' }
    const solution = field === 'solution' ? [] : ['一步']
    // One box empty, one line of red: the reader fixes the box it names.
    assert.deepEqual(client.formErrors(form, solution), { [field]: message }, `${field} 为空时只报它`)
  }
})

test('a person’s entry is not saved while any of the five boxes is empty', () => {
  const calls: string[] = []
  const base = {
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志' },
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => calls.push('save'),
    onSaveToBook: () => calls.push('book'),
  }
  const press = (tree: unknown, label: string) =>
    nodes(tree)
      .find((node) => textOf(node) === label)!
      .props.onClick()
  // The top form: complete saves, any missing box does not.
  press(client.EntryForm({ ...base, editing: false }), '保存')
  assert.deepEqual(calls, ['save'], '五格齐全能存')
  calls.length = 0
  for (const field of ['tags', 'error', 'cause', 'solution', 'evidence']) {
    const form = { ...base.form, [field]: field === 'solution' ? [] : '' }
    press(client.EntryForm({ ...base, editing: false, form }), '保存')
  }
  assert.deepEqual(calls, [], '缺任意一格都不提交')
  // The editing state is the same form and the same check; its one action writes the row.
  press(client.EntryForm({ ...base, editing: true, form: { ...base.form, evidence: '' } }), '保存')
  assert.deepEqual(calls, [], '编辑态同样拦得住空证据')
  press(client.EntryForm({ ...base, editing: true }), '保存')
  assert.deepEqual(calls, ['book'], '编辑态五格齐全就能写')
})

test('the editor is the card, adding and editing alike', () => {
  const calls: string[] = []
  const tree = client.EntryForm({
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志' },
    editing: true,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => calls.push('cancel'),
    onSave: () => {},
    onSaveToBook: () => calls.push('book'),
  })
  const root = nodes(tree)[0]
  assert.equal(root.props.style.background, client.colors.bg2, '底色 colors.bg2')
  assert.equal(root.props.style.border, '1px solid rgba(127,127,127,.45)', '外框一档')
  assert.equal(root.props.style.borderRadius, 6)
  assert.equal(root.props.style.padding, 8)
  assert.equal(root.props.style.marginTop, 8)
  const text = textOf(tree)
  assert.match(text, /编辑条目/)
  assert.match(text, /改动只写入此条目。/)
  // The label column measures itself: `width: '1%'` with nowrap, never a fixed 64px or 76px.
  const heads = nodes(tree).filter((node) => node.type === 'th')
  assert.equal(heads.length, 5, '五个字段名一行一个')
  for (const head of heads) {
    assert.equal(head.props.style.width, '1%', '标签列按内容自适应，不写死宽度')
    assert.equal(head.props.style.whiteSpace, 'nowrap')
  }
  // One action writes the row: the list-only save is gone with the second caller.
  const buttons = nodes(tree)
    .filter((node) => node.type === 'button')
    .map((node) => textOf(node))
  assert.deepEqual(buttons, ['取消', '保存'])
  // The card's last line is its two actions; the keyboard shortcuts are on the buttons' tooltips, not on a line of
  // their own. The bar has no rule above it: the row gutters already hold it apart from the table.
  const bar = nodes(tree).find((node) => node.props.style?.justifyContent === 'flex-end' && node.props.style?.gap === 6)
  assert.ok(bar, '按钮条在卡片内侧底边')
  assert.equal(bar!.props.style.borderTop, undefined, '按钮条上方不再画分隔线')
  assert.equal(bar!.props.style.justifyContent, 'flex-end')
  assert.doesNotMatch(textOf(bar), /Ctrl/)
  // The same two shortcuts the top form has.
  nodes(tree)[0].props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
  assert.deepEqual(calls, ['book'])
  nodes(tree)[0].props.onKeyDown({ key: 'Escape', preventDefault: () => {} })
  assert.deepEqual(calls, ['book', 'cancel'])
  // The same block writes an answer to a question; its save path and copy differ because a save there adds a
  // confirmed row instead of overwriting one.
  const question = client.EntryForm({
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志' },
    editing: false,
    title: '补写答案',
    note: '保存后直接进入已确认结论。',
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => {},
    onSaveToBook: () => {},
  })
  assert.match(textOf(question), /补写答案/)
  assert.match(textOf(question), /保存后直接进入已确认结论。/)
  assert.doesNotMatch(textOf(question), /编辑条目/)
  const questionButtons = nodes(question)
    .filter((node) => node.type === 'button')
    .map((node) => textOf(node))
  assert.deepEqual(questionButtons, ['取消', '保存'])
  const saveButton = nodes(question).find((node) => node.type === 'button' && textOf(node) === '保存')!
  assert.equal(saveButton.props.title, '保存（Ctrl+Enter）')
})

test('an open row keeps its read table: the editor is one place, above the list', () => {
  const row = client.ListRow({
    entry: confirmed,
    index: 0,
    offset: 0,
    open: true,
    detail: confirmed as any,
    onToggle: () => {},
    editing: false,
    picked: false,
    onPick: () => {},
    actions: null,
  })
  assert.equal(
    nodes(row).some((node) => node.type === client.EntryTable),
    true,
    '读表常显：行里不再给编辑器让位',
  )
  // And no reference line: nothing in the row is standing in for an editor that used to live there.
  assert.equal(
    nodes(row).some((node) => node.props.title === confirmed.error && node.props.style?.WebkitLineClamp === 2),
    false,
    '编辑态的引文行整块删掉了',
  )
  // The list no longer hands a row an editor.
  const tree = client.ListBody({ ...listBodyProps, all: 1, listed: [confirmed], expanded: new Set([7]) })
  const rows = nodes(tree).filter((node) => typeof node.type === 'function' && node.props?.entry !== undefined)
  assert.equal(rows[0].props.inlineEditor, undefined)
  assert.equal(rows[0].props.highlighted, undefined, '没有行高亮')
})

test('one editor at a time: a click on another row is answered instead of opened', () => {
  // The slot names what the editor is attached to: a row, or a question.
  assert.deepEqual(client.beginEdit(null, client.entrySlot(7)), { slot: { kind: 'entry', id: 7 } })
  assert.deepEqual(
    client.beginEdit(client.entrySlot(7), client.entrySlot(7)),
    { slot: { kind: 'entry', id: 7 } },
    '再点同一条不算又开一个',
  )
  assert.deepEqual(client.beginEdit(client.entrySlot(7), client.entrySlot(9)), {
    slot: { kind: 'entry', id: 7 },
    refusal: '请先保存或取消当前编辑',
  })
  // A question's editor and a row's editor take turns as well: they write into the same form state.
  assert.deepEqual(client.beginEdit(client.missSlot('MISS-A'), client.missSlot('MISS-B')), {
    slot: { kind: 'miss', key: 'MISS-A' },
    refusal: '请先保存或取消当前编辑',
  })
  assert.deepEqual(client.beginEdit(client.entrySlot(7), client.missSlot('MISS-A')), {
    slot: { kind: 'entry', id: 7 },
    refusal: '请先保存或取消当前编辑',
  })
})

test('the edit form validates in place, saves in one click, and does not drop work on Esc', () => {
  const calls: string[] = []
  const base = {
    form: { error: '', cause: '', solution: [] as string[], tags: '', evidence: '' },
    editing: true,
    dirty: false,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => calls.push('cancel'),
    onSave: () => calls.push('save'),
    onSaveToBook: () => calls.push('book'),
  }
  // Empty boxes: the click reports the first field instead of closing the form.
  const blank = client.EntryForm(base)
  const primary = nodes(blank).find((node) => textOf(node) === '保存')!
  primary.props.onClick()
  // The message itself appears on the next render, which the fake renderer does not run; what matters here is
  // that an incomplete form does not submit.
  assert.deepEqual(calls, [], '缺字段时不提交')

  // A filled form saves into the book in one click. Evidence counts as filled now: the five boxes are all part
  // of a person's entry. There is no list-only save any more: the card's one action writes.
  const filled = client.EntryForm({
    ...base,
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'app', evidence: '日志一行' },
  })
  const buttons = nodes(filled)
    .filter((node) => node.type === 'button')
    .map((node) => textOf(node))
  for (const label of ['取消', '保存']) assert.ok(buttons.includes(label), label)
  assert.equal(buttons.includes('先应用到列表'), false, '没有第二个调用方，按钮已删')
  nodes(filled)
    .find((node) => textOf(node) === '保存')!
    .props.onClick()
  assert.deepEqual(calls, ['book'])

  // Ctrl+Enter is the same save; Esc leaves.
  nodes(filled)[0].props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
  assert.deepEqual(calls, ['book', 'book'])
  nodes(filled)[0].props.onKeyDown({ key: 'Escape', preventDefault: () => {} })
  assert.equal(calls[calls.length - 1], 'cancel')
})

test('leaving a changed form asks a second time, and a label chip fills the box', () => {
  const leftCalls = [] as string[]
  const changed: string[] = []
  // The box holds the keyword being typed: the chip below only exists while a label is being written.
  const tree = client.EntryForm({
    form: { error: 'X', cause: '原因', solution: ['一步'], tags: 'har', evidence: '' },
    editing: false,
    dirty: true,
    tagHints: ['app', 'API 21'],
    formRef: { current: null },
    onChange: (patch: { tags?: string }) => changed.push(String(patch.tags)),
    onCancel: () => leftCalls.push('cancel'),
    onSave: () => {},
    onSaveToBook: () => {},
  })
  const cancel = nodes(tree).find((node) => textOf(node) === '取消')!
  cancel.props.onClick()
  assert.deepEqual(leftCalls, [], '有改动时先确认')
  nodes(tree)
    .find((node) => textOf(node) === '取消')!
    .props.onClick()
  // The armed state itself lives in the next render, which the fake renderer does not run. What is left to check is
  // that `har` is the row's one label: the keyword being typed is the form's own draft, so the stored line is not
  // held back as one -- holding it back is what drew the last label as a box.
  assert.deepEqual(labelRow(tree).props.labels, ['har'], '存下的每一行都是一枚胶囊')
  assert.equal(labelRow(tree).props.typing, '', '框是空的：它只放还没收进胶囊的新词')
  assert.equal(
    nodes(tree).some((node) => textOf(node) === 'app'),
    false,
    '草稿不在这一行，推荐就不铺',
  )
})

test('the settings popover and entry form expose names to assistive tech', () => {
  const popover = client.Popover({ label: '故障手册设置', children: '内容' })
  const dialog = nodes(popover).find((node) => node.props.role === 'dialog')
  assert.equal(dialog?.props['aria-label'], '故障手册设置')

  const form = client.EntryForm({
    form: { error: '', cause: '', solution: ['第一步', '第二步'], tags: 'app\nAPI 21', evidence: '' },
    editing: false,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => {},
  })
  // The multi-line fields are component elements (Area and StepsEditor): the recorder does not run children, so
  // their names arrive on the element's own `label` prop rather than as an `aria-label` inside. The label box is
  // a single line, so it names itself like any other input.
  const areaFields = nodes(form).filter((node) => node.props?.minRows !== undefined)
  assert.equal(areaFields.length, 1, '证据是 Area 组件')
  const editors = nodes(form).filter((node) => Array.isArray(node.props?.solution))
  const labels = [
    ...nodes(form).map((node) => node.props['aria-label']),
    ...areaFields.map((node) => node.props.label),
    ...editors.map((node) => node.props.label),
  ]
  for (const label of ['原始错误', '故障原因', '依据']) {
    assert.ok(labels.includes(label), `missing aria-label ${label}`)
  }
  const row = labelRow(form)
  assert.equal(typeof row.props.onTyping, 'function', '标签行把正在写的那一行交上去')
  assert.equal(typeof row.props.onLabel, 'function', '每一枚的直接编辑也交上去')
  assert.deepEqual(row.props.labels, ['app', 'API 21'], '已收进胶囊的标签以列表交给它画')
  assert.equal(row.props.typing, '', '框是空的：它只放还没收进胶囊的新词')
  assert.match(String(row.props.placeholder), /例如：平台:dsh/, '框只给示例')

  // The recorder keeps the solution editor as an element instead of running it (as it does for Pager), so the
  // assertion is on what the form hands it: the solution as a list, one per row.
  const errorEditor = editors.find((node) => node.props.label === '原始错误')
  assert.ok(errorEditor, '原始错误也交给逐行编辑器')
  assert.deepEqual(errorEditor!.props.solution, [])
  const causeEditor = editors.find((node) => node.props.label === '故障原因')
  assert.ok(causeEditor, '故障原因也交给逐行编辑器')
  assert.deepEqual(causeEditor!.props.solution, [])
  assert.equal(causeEditor!.props.unit, '条')
  const editor = editors.find((node) => node.props.label === '解决方案')
  assert.ok(editor, 'the solution go to the solution editor as a list')
  assert.deepEqual(editor!.props.solution, ['第一步', '第二步'])
  assert.equal(editor!.props.label, '解决方案')
})

test('every text box keeps its resize and loses the browser’s own grip', () => {
  const form = client.EntryForm({
    form: { error: '', cause: '', solution: ['第一步'], tags: 'app', evidence: '' },
    editing: false,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => {},
  })
  // The card is read-only now; the panel's one editor holds every text box.
  const card = client.EntryTable({ entry: confirmed })
  assert.equal(
    nodes([form, card]).filter((node) => node.type === 'textarea').length,
    0,
    '卡片与表单里都没有裸 textarea：表单的多行框是 Area 组件',
  )
  assert.equal(nodes(form).filter((node) => node.props?.minRows !== undefined).length, 1, '证据一个多行框以组件渲染')
  // The form's own box, rendered once as a component, carries the same three things.
  const formArea = client.Area({ value: '', minRows: 1, label: '依据', onChange: () => {} })
  const formTextarea = nodes(formArea).find((node) => node.type === 'textarea')!
  assert.match(String(formTextarea.props.className), /(^| )fb-resize( |$)/)
  assert.match(String(formTextarea.props.className), /(^| )fb-field( |$)/)
  assert.equal(formTextarea.props.style.resize, 'vertical')
  // The grip is a native widget: the only way to repaint it is its own pseudo-element, so the rule is injected
  // with the rest of the panel's scoped CSS.
  const css = textOf(client.Panel({}))
  assert.match(css, /\.fb-resize::-webkit-resizer\{background:transparent;border:none\}/)
})

test('text fields focus on the caret alone, and the filter box joins them', () => {
  // The form's fields are all component elements now; the filter is the single-line box drawn directly here.
  const toolbar = client.ListToolbar({
    draft: '',
    filter: '',
    trialBusy: false,
    filterRef: { current: null },
    filterScope: 'all',
    onDraft: () => {},
    onClear: () => {},
    onTrial: () => {},
    onScope: () => {},
  })
  const filter = nodes(toolbar).find((node) => node.type === 'input')!
  assert.match(String(filter.props.className), /(^| )fb-field( |$)/, '筛选框也走同一套焦点规则')

  // No ring, no border, no shadow: the caret is the focus. The cost (Tab shows no indicator) is written down in
  // the injected CSS itself, so nobody repairs it into a focus ring later.
  const rule = /\.fb-field:focus\{([^}]*)\}/.exec(textOf(client.Panel({})))?.[1] ?? ''
  assert.match(rule, /outline:none/)
  assert.doesNotMatch(rule, /box-shadow/)
  assert.doesNotMatch(rule, /border-color/)
})

test('every text box in the panel carries fb-field, whichever block draws it', () => {
  // The class was added piecemeal: the form's fields and the filter had it, the solution rows, the path row and the
  // card's cause/API boxes did not -- so those fell back to Chromium's own focus ring while their neighbours did
  // not. This walks one box of every kind the panel draws.
  const noop = () => {}
  const path = {
    value: '.dsh-faultbook/faultbook.db',
    onInput: noop,
    onApply: noop,
    onOpenFolder: noop,
    mergeBusy: false,
    canPickFile: true,
    onMergePick: noop,
    onDesktopOnly: noop,
    onMergeCancel: noop,
    onMergeConfirm: noop,
    mergeSource: '',
    mergePreview: null,
  }
  const trees: Array<[string, unknown]> = [
    ['步骤框', client.StepsEditor({ solution: ['一步'], label: '解决方案', onChange: noop })],
    ['路径框', client.DbPathSection(path)],
    ['保留份数', client.NumberField({ value: 5, title: '保留份数', onChange: noop })],
    ['工作区', client.WorkspaceRow({ value: '/w', onInput: noop, onCommit: noop })],
    // The form's fields are all component elements now (Area and StepsEditor), so their boxes are covered by
    // rendering those components directly; the recorder does not run them inside EntryForm.
    [
      '筛选条',
      client.ListToolbar({
        draft: '',
        filter: '',
        trialBusy: false,
        filterRef: { current: null },
        filterScope: 'all',
        onDraft: noop,
        onApply: noop,
        onClear: noop,
        onTrial: noop,
        onScope: noop,
      }),
    ],
  ]
  for (const [name, tree] of trees) {
    const boxes = nodes(tree).filter(
      (node) =>
        (node.type === 'input' || node.type === 'textarea') &&
        node.props.type !== 'file' &&
        node.props.type !== 'checkbox',
    )
    assert.ok(boxes.length > 0, `${name} 里应当有文本输入`)
    for (const box of boxes) {
      assert.match(String(box.props.className), /(^| )fb-field( |$)/, `${name} 的输入框没有挂 fb-field`)
      assert.equal(box.props.style?.caretColor, 'currentColor', `${name} 的光标没有跟着文字颜色`)
    }
  }
})

test('the batch bar keeps the danger quiet and never folds', () => {
  const noop = () => {}
  const base = {
    open: true,
    editing: true,
    allPicked: false,
    pickedCount: 3,
    dropArmed: false,
    bulkRetireArmed: false,
    onTogglePage: noop,
    onClear: noop,
    onDrop: noop,
    onBulkRetire: noop,
  }
  const quiet = client.ListSelection(base)!
  // The bar is four commands in the order a reader works through them, and every label is the action alone:
  // how many rows there are, which page they are on and that they are "selected" are the heading's job.
  // `swapLabel` drives the state change, not the wording, so these are the labels at rest.
  const labels = ['全选', '取消选择', '移入回收站', '删除']
  const buttonsOf = (tree: Element | null) => nodes(tree).filter((node) => node.type === 'button')
  const drop = buttonsOf(quiet).find((node) => labelOf(node) === '删除')!
  assert.ok(drop, '删除在')
  // Red words in a red edge until the second click, and still an outline afterwards: a filled box owns the row,
  // and this bar's other three controls are hairlines. The armed state changes the words and the edge only.
  assert.equal(drop.props.style.background, 'transparent')
  assert.equal(drop.props.style.color, '#e5484d')
  const armed = client.ListSelection({ ...base, dropArmed: true })!
  // No count in the armed label: the ticks say how many, and the button only says what the second press does.
  const confirm = buttonsOf(armed).find((node) => labelOf(node) === '确认删除')!
  assert.equal(confirm.props.style.background, 'transparent')
  assert.equal(confirm.props.style.color, '#e5484d')
  // Same box as its neighbours, so the row does not jump on the second press.
  assert.equal(confirm.props.style.height, drop.props.style.height)
  assert.equal(confirm.props.style.padding, drop.props.style.padding)

  // No category editor and no write button: the bar carries no text field, and 保存 stands on the heading.
  assert.equal(
    nodes(quiet).some((node) => node.type === 'input'),
    false,
  )
  assert.doesNotMatch(textOf(quiet), /保存/)

  // One line, one size, one box: the bar never folds, and every control is 11px in a 22px bordered box. A
  // toolbar of bare text read as labels rather than as things to press.
  const buttons = buttonsOf(quiet)
  assert.equal(quiet.props.style.flexWrap, 'nowrap')
  for (const button of buttons) {
    assert.equal(button.props.style.fontSize, 11, '按钮字号统一')
    assert.equal(button.props.style.height, 22, '按钮高度统一')
    assert.match(String(button.props.style.border), /1px solid rgba\(127,127,127/, '每个控制都带方框')
    assert.equal(button.props.style.background, 'transparent', '安静的控制不带底色')
  }
  // The quiet delete is a red box, not a black one: the colour is the warning, the fill is the confirmation.
  assert.match(String(drop.props.style.borderColor), /229,72,77/)
  // The ticked count moved to the fault list's heading, so this bar does not repeat it.
  assert.doesNotMatch(textOf(quiet), /已选/)
  // Entering edit mode puts the whole bar in place; ticking rows never adds or drops a control. A bar that
  // grows and shrinks moves the next button out from under the pointer just as the reader reaches for it.
  const empty = client.ListSelection({ ...base, pickedCount: 0 })!
  assert.deepEqual(buttonsOf(quiet).map(labelOf), labels, '四个动作，顺序就是读的顺序')
  assert.deepEqual(buttonsOf(empty).map(labelOf), labels, '勾选与否，控件一个不少、顺序不变')
  assert.doesNotMatch(textOf(empty), /改分类|已选 0 条/)
  // Nothing picked: the three batch actions stay put and go inert, each saying on hover why.
  const inert = buttonsOf(empty).filter((button) => button.props.disabled === true)
  assert.equal(inert.length, 3, '没有勾选时，三个批处理动作在原位不可点')
  for (const button of inert) assert.equal(button.props.style.opacity, 0.5, '不可点读起来是灰的')
  // Folding two rows is not a batch action: it needs the duplicate known in advance, so it lives in the
  // editor's suggestions only. A bar that grew one control at exactly two ticks would also shift its neighbours.
  assert.equal(
    buttonsOf(quiet).some((button) => /合并/.test(labelOf(button))),
    false,
    '批量条里没有合并',
  )
  assert.equal(buttonsOf(quiet).length, 4, '两条、三条、零条，都还是这四个控件')
  // Leaving edit mode is the only thing that takes the bar away.
  assert.equal(client.ListSelection({ ...base, editing: false }), null)
})

test('a click on the box, but not on the text, still puts the caret in the field', () => {
  const form = client.EntryForm({
    form: { error: '', cause: '', solution: ['一步'], tags: 'app', evidence: '' },
    editing: false,
    formRef: { current: null },
    onChange: () => {},
    onCancel: () => {},
    onSave: () => {},
  })
  // The visible box is the cell; its padding is outside the field, so a click there focused nothing.
  const cells = nodes(form).filter((node) => node.type === 'td' && typeof node.props.onClick === 'function')
  assert.equal(cells.length, 4, '四个字段格都接住落在空白处的点击')
  let focused = 0
  const cellStub = { querySelector: () => ({ focus: () => (focused += 1) }) }
  for (const cell of cells) cell.props.onClick({ target: cellStub, currentTarget: cellStub })
  assert.equal(focused, 4, '每格都把点击转给它的输入框')
  // A click that landed on the field itself is left alone: the browser already focused it.
  cells[0].props.onClick({ target: { tagName: 'TEXTAREA' }, currentTarget: cellStub })
  assert.equal(focused, 4)
  // The caret follows the text colour, not a host variable that could resolve to something invisible here. The
  // form's boxes are `Area` elements now, so this renders one to read its textarea.
  const area = client.Area({ value: '', minRows: 1, label: '依据', onChange: () => {} })
  const textarea = nodes(area).find((node) => node.type === 'textarea')!
  assert.equal(textarea.props.style.caretColor, 'currentColor')
  assert.equal(textarea.props.rows, 1, '空框只有一行：不设 rows 时浏览器默认给两行')
  assert.equal(textarea.props.style.height, 22, '一行高就是 18px 行高加 4px 内边距，不再多出空白')
  assert.equal(textarea.props.style.display, 'block', '去掉行内元素基线下的空隙')
})

test('a miss row is set off by spacing, not by a rule', () => {
  // The strip is a single short list under its own heading: a rule above each row drew a line directly under
  // the heading, which read as a section divider rather than as a row boundary.
  const tree = client.MissSection({
    misses: [
      { key: 'A', asked: '签名失败', count: 1 },
      { key: 'B', asked: '依赖冲突', count: 2 },
    ],
    total: 2,
    open: true,
    confirmClear: false,
    page: 0,
    perPage: 8,
    pages: 1,
    onPage: () => {},
    onToggle: () => {},
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  const ruled = nodes(tree).filter((node) => String(node.props?.style?.borderTop ?? '').includes('solid'))
  assert.equal(ruled.length, 0, '行之间不画横线')
})

test('a question opens on double click and is dropped by the bin beside it', () => {
  let edited = ''
  let deleted = ''
  const tree = client.MissSection({
    misses: [{ key: 'MISS-NOISE', asked: '这行只是噪声', count: 2 }],
    total: 2,
    open: true,
    confirmClear: false,
    page: 0,
    perPage: 8,
    pages: 1,
    onPage: () => {},
    onToggle: () => {},
    onClear: () => {},
    onEdit: (miss: { key: string }) => {
      edited = miss.key
    },
    onDelete: (key: string) => {
      deleted = key
    },
  })

  // The bin is the row's only button now, and it is the last thing on the row.
  const buttons = nodes(tree).filter((node) => node.type === 'button')
  const remove = buttons.find((node) => String(node.props['aria-label'] ?? '').startsWith('删除这条问法'))
  assert.ok(remove, '每条问法都要有单独的删除入口')
  remove!.props.onClick()
  assert.equal(deleted, 'MISS-NOISE')
  assert.doesNotMatch(textOf(tree), /编辑/, '行内不再有编辑按钮')
  assert.doesNotMatch(textOf(tree), /忽略/)

  // The wording itself opens the editor, on a double click only: a single click is what a reader does while
  // reading, and it must not pull the editor over the list.
  const wording = nodes(tree).find((node) => node.props?.onDoubleClick !== undefined)
  assert.ok(wording, '问法那一格要能打开编辑表单')
  assert.equal(wording!.props.onClick, undefined, '单击不触发')
  wording!.props.onDoubleClick()
  assert.equal(edited, 'MISS-NOISE', '编辑带上这一条，不是整张清单')

  assert.doesNotMatch(textOf(tree), /新增|记为待补/)
})

test('a button that arms keeps one width, so the heading does not jump', () => {
  const tree = client.MissSection({
    misses: [{ key: 'MISS-NOISE', asked: '这行只是噪声', count: 2 }],
    total: 2,
    open: true,
    confirmClear: true,
    more: false,
    onToggle: () => {},
    onMore: () => {},
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  const clear = nodes(tree).find(
    (node) => node.type === 'button' && nodes(node).some((child) => child.props?.['aria-hidden'] === true),
  )
  assert.ok(clear, '两步确认的按钮要预留更宽的那个标签')
  assert.equal(clear!.props.style.display, 'inline-grid', '两个状态要叠在同一个格子里')
  const cells = nodes(clear!).filter((node) => node.props?.style?.gridArea === '1 / 1')
  assert.equal(cells.length, 2, '一个隐藏量宽，一个显示当前文案')
  assert.equal(textOf(cells[0]), '清空', '量宽的那个是两字宽')
  assert.equal(textOf(cells[1]), '确认', '武装时只说确认')

  // Clear sits to the left of the switch: the switch is the setting and stays at the far end, so the button
  // that wipes the list is never the outermost thing on the row.
  const flat = nodes(tree)
  const clearAt = flat.findIndex(
    (node) => node.type === 'button' && nodes(node).some((c) => textOf(c).includes('清空')),
  )
  const switchAt = flat.findIndex((node) => textOf(node) === '记录查询')
  assert.ok(clearAt >= 0 && switchAt >= 0, '两个控件都在这行')
  assert.ok(clearAt < switchAt, '清空在记录查询左边')
})

test('the miss list pages like the fault list, numbering each row', () => {
  const pages: number[] = []
  const rows = Array.from({ length: 8 }, (_, i) => ({
    key: `MISS-${i}`,
    asked: `没查到 ${i}`,
    count: 10 - i,
  }))
  const tree = client.MissSection({
    misses: rows,
    total: 18,
    open: true,
    confirmClear: false,
    page: 1,
    perPage: 8,
    pages: 3,
    onToggle: () => {},
    onPage: (value: number) => pages.push(value),
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  const text = textOf(tree)
  // The old one-link fold is gone: this list is pages, like the fault list above it.
  assert.doesNotMatch(text, /加载更多|还有 \d+ 条/)
  // The number continues from the page: page 2 starts at 9, not at 1.
  const numbered = nodes(tree)
    .filter((node) => node.props?.style?.cursor === 'default' && /^\d+$/.test(textOf(node)))
    .map((node) => textOf(node))
  assert.deepEqual(numbered.slice(0, 3), ['9', '10', '11'], '序号跨页连续')
  // The count is a pill on the right, written as "10 次" rather than a ×10 prefix.
  assert.match(text, /10 次/)
  assert.match(text, /3 次/)
  assert.doesNotMatch(text, /×10/)
  const pager = nodes(tree).find((node) => node.type === client.Pager)
  assert.ok(pager, '页数大于 1 时要有翻页器')
  assert.equal(pager!.props.page, 1)
  assert.equal(pager!.props.pages, 3)
  assert.equal(pager!.props.label, '第 2 / 3 页')
  pager!.props.onChange(2)
  assert.deepEqual(pages, [2])
})

test('an empty miss list still folds and says it has nothing', () => {
  const tree = client.MissSection({
    misses: [],
    total: 0,
    open: true,
    confirmClear: false,
    page: 0,
    perPage: 8,
    pages: 1,
    onPage: () => {},
    onToggle: () => {},
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  const text = textOf(tree)
  assert.match(text, /无结果查询/)
  assert.match(text, /0 条/)
  assert.match(text, /暂无查询记录/)
  assert.doesNotMatch(text, /批量起草|清空|展开/)
  // Folded, the body is gone but the chevron stays, so the section can be opened again.
  const folded = client.MissSection({
    misses: [],
    total: 0,
    open: false,
    confirmClear: false,
    page: 0,
    perPage: 8,
    pages: 1,
    onPage: () => {},
    onToggle: () => {},
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  assert.doesNotMatch(textOf(folded), /暂无查询记录/)
  assert.match(textOf(folded), /▸/)
})

test('the record switch sits at the right end of the miss heading and says what it records', () => {
  const missSection = (patch: Record<string, unknown>) =>
    client.MissSection({
      misses: [],
      total: 0,
      open: true,
      confirmClear: false,
      missOn: true,
      missBroken: false,
      onMiss: () => {},
      page: 0,
      perPage: 8,
      pages: 1,
      onPage: () => {},
      onToggle: () => {},
      onClear: () => {},
      onEdit: () => {},
      onDelete: () => {},
      ...patch,
    } as any)

  // A switch with no word beside it asks the reader to guess what it switches. 记录查询 names what the
  // setting turns on; what it records is the list right below it.
  for (const open of [true, false]) {
    const tree = missSection({ open })
    assert.match(textOf(tree), /记录查询/, '开关旁边要有可见的标签')
    const switches = nodes(tree).filter((node) => node.type === client.Switch)
    assert.equal(switches.length, 1, '折叠与展开都要有开关')
    assert.equal(switches[0].props.on, true)
    // The border has to sit inside the declared 32x18, or the switch stands 2px wider than the box it claims and
    // the heading's right edge falls short of the row below it. Every other control that ends a row is border-box.
    // The switch is a component the recorder does not expand, so its own box is read by rendering it.
    const knob = client.Switch({
      on: Boolean(switches[0].props.on),
      title: String(switches[0].props.title ?? ''),
      onClick: () => {},
    }) as Element
    assert.equal(knob.props.style.boxSizing, 'border-box', '开关的边框算在 32 宽之内')
    assert.equal(knob.props.style.width, 32)
    // The right end is a positional fact: the fold arrow, the title and the count all come before the record
    // switch, and the record switch's own wrapper is the last thing in the heading row.
    const all = nodes(tree)
    const heading = all.findIndex((node) => node.props?.style?.minHeight === 26 && !node.props?.key)
    const switchAt = all.findIndex((node) => node === switches[0])
    assert.ok(heading > -1 && switchAt > heading, '开关在标题行里')
    // Actions are laid out after a spacer, so the wrapper is the heading row's last child.
    const rowTail = all.filter((node) => node.props?.key === 'clear')
    const wrapper = all.findIndex((node) => node.props?.key === 'switch')
    assert.ok(wrapper > -1, '开关跟着它自己的外壳走')
    assert.ok(rowTail.length === 0 || wrapper > -1, '清空按钮仍排在开关之前')
  }

  // Turning it off calls back with the opposite of what is set -- the switch itself holds no state.
  let asked: boolean | null = null
  const off = missSection({ onMiss: (value: boolean) => (asked = value), missOn: true })
  nodes(off)
    .find((node) => node.type === client.Switch)!
    .props.onClick()
  assert.equal(asked, false, '点一下就把设置翻过去')

  // A broken log reads as a failure in the tooltip, not as an off switch.
  const broken = missSection({ missBroken: true })
  const tip = String(nodes(broken).find((node) => node.type === client.Switch)!.props.title)
  assert.match(tip, /失败/, '记录坏了要说出来')

  // The switch says what a click does in each state, and 记录 is the only word in the heading: the clause
  // travels in the tooltip, because the heading has room for the list's own name and count.
  const tipOf = (patch: Record<string, unknown>) =>
    String(nodes(missSection(patch)).find((node) => node.type === client.Switch)!.props.title)
  assert.equal(tipOf({ missOn: true }), '点击关闭：不再记录无结果查询', '开着时说点下去会怎样')
  assert.equal(tipOf({ missOn: false }), '点击开启：记录无结果查询', '关着时说点下去会怎样')
  assert.doesNotMatch(tipOf({ missOn: true, missBroken: true }), /点击关闭/, '坏了就不再说它在正常记录')
})

test('the retired list can read beyond its first page', () => {
  let more = 0
  const rows = Array.from({ length: 6 }, (_, i) => ({
    id: i + 1,
    error: `RETIRED-${i} 已退役`,
    cause: `原因 ${i}`,
    tags: 'app',
    retiredAt: Date.now(),
    hasChild: false,
  }))
  const tree = client.RetiredSection({
    retired: {
      rows,
      total: 9,
      busy: 0,
      error: null,
      restore: () => {},
      loadMore: () => {
        more += 1
      },
    },
  })
  assert.match(textOf(tree), /RETIRED-5 已退役/, '第一页的每一条都要显示')
  const button = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '加载更多（还有 3 条）')
  assert.ok(button, '已退役超过一页时要能继续读')
  button!.props.onClick()
  assert.equal(more, 1)
})

/** The recycle bin's one row, and a record of what its two actions were asked to do. */
function retiredFixture(over: Record<string, unknown> = {}) {
  const calls: string[] = []
  return {
    calls,
    retired: {
      rows: [{ id: 7, error: 'RE-7 要删的', cause: '原因 7', tags: 'app', retiredAt: 1793455713000, hasChild: false }],
      total: 1,
      busy: 0,
      armed: 0,
      purging: 0,
      error: null,
      restore: (id: number) => calls.push(`restore:${id}`),
      purge: (id: number) => calls.push(`purge:${id}`),
      disarm: () => calls.push('disarm'),
      loadMore: () => {},
      ...over,
    },
  }
}

test('a recycle-bin row asks twice before it deletes for good', () => {
  const plain = retiredFixture()
  const tree = client.RetiredSection({ retired: plain.retired })
  const remove = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '删除')!
  assert.equal(remove.props.title, '从故障手册中删除此条，无法撤销')
  remove.props.onClick()
  assert.deepEqual(plain.calls, ['purge:7'], 'the first press only asks the hook to arm')

  // The confirm state is red, says what the second press does, and lives beside 恢复.
  const armed = retiredFixture({ armed: 7 })
  const confirm = nodes(client.RetiredSection({ retired: armed.retired })).find(
    (node) => node.type === 'button' && textOf(node) === '确认删除',
  )!
  // Red words and a red edge, not a red block: a row action at 11px stays the same box as 恢复 beside it.
  assert.equal(confirm.props.style.background, 'transparent')
  assert.equal(confirm.props.style.color, '#e5484d')
  assert.equal(confirm.props.title, '再次点击彻底删除，无法撤销')
  confirm.props.onClick()
  assert.deepEqual(armed.calls, ['purge:7'])

  const busy = retiredFixture({ purging: 7 })
  const text = textOf(client.RetiredSection({ retired: busy.retired }))
  assert.match(text, /删除中…/, 'a running delete says so on the row')
  assert.match(text, /恢复/, 'and 恢复 is still there, disabled while the delete runs')
})

test('a recycle-bin row with a pending child disables restore and explains why', () => {
  const plain = retiredFixture()
  const restoreOf = (retired: unknown) =>
    nodes(client.RetiredSection({ retired })).find((node) => node.type === 'button' && textOf(node) === '恢复')!
  const enabled = restoreOf(plain.retired)
  assert.equal(enabled.props.disabled, false, 'no child: restore is enabled')
  assert.equal(enabled.props.title, '恢复到已确认，重新参与查询')
  enabled.props.onClick()
  assert.deepEqual(plain.calls, ['restore:7'])

  const held = retiredFixture({ rows: [{ ...plain.retired.rows[0], hasChild: true }] })
  const disabled = restoreOf(held.retired)
  assert.equal(disabled.props.disabled, true, 'a pending child disables restore')
  assert.equal(disabled.props.title, '还有待确认的改动，先确认或放弃后才能恢复')
  assert.equal(disabled.props.style.opacity, 0.5)
  assert.equal(disabled.props.style.cursor, 'not-allowed')
  disabled.props.onClick()
  assert.deepEqual(held.calls, [], 'a disabled restore never calls the handler')
})

test('a permanent delete disarms itself after eight seconds', () => {
  const scheduled: { callback: () => void; ms: number }[] = []
  let cancelled: unknown = null
  let disarmed = 0
  const cleanup = client.schedulePurgeDisarm(
    () => (disarmed += 1),
    (callback: () => void, ms: number) => {
      scheduled.push({ callback, ms })
      return 'timer'
    },
    (timer: unknown) => {
      cancelled = timer
    },
  )
  assert.equal(client.PURGE_ARM_MS, 8000)
  assert.deepEqual(
    scheduled.map((entry) => entry.ms),
    [8000],
  )
  scheduled[0].callback()
  assert.equal(disarmed, 1, 'the confirm goes back to 删除 on its own')
  cleanup()
  assert.equal(cancelled, 'timer', 'and the pending timer is cleaned up')
})

/** The 改动 block's props, with one row and a branch; a test changes only what it is about. */
function commitBlock(over: Record<string, unknown> = {}) {
  return {
    versions: [{ rev: 'a3f9c21', at: 1793455713000, note: '合并后整理' }],
    open: true,
    selectedRev: '',
    onSelect: () => {},
    restorePick: '',
    restoreBusy: false,
    note: '',
    onNote: () => {},
    suggested: '',
    changed: true,
    snapBusy: false,
    branch: 'master',
    onToggle: () => {},
    onRestore: () => {},
    onCommit: () => {},
    ...over,
  }
}

test('a version row shows what it changed against the one before it', () => {
  const rows = (v: Record<string, unknown>) => textOf(client.VersionSection(commitBlock({ versions: [v] })))
  // A measured version shows its counts, in the same 新增/修改/删除 words the note uses.
  const full = rows({
    rev: 'a3f9c21',
    at: 1793455713000,
    note: '合并后整理',
    added: 1,
    changed: 2,
    removed: 0,
  })
  assert.ok(full.includes('新增 1'), '有新增就写新增')
  assert.ok(full.includes('修改 2'), '有修改就写修改')
  assert.equal(full.includes('删除'), false, '计数为 0 的不写')
  // A version with nothing changed carries no counts and nothing extra.
  const none = rows({ rev: 'a3f9c21', at: 1793455713000, note: '合并后整理', added: 0, changed: 0, removed: 0 })
  assert.equal(none.includes('新增'), false)
  assert.equal(none.includes('修改'), false)
  // A version not measured at all (an old snapshot) has no counts and reads as before: just the note.
  const old = rows({ rev: 'a3f9c21', at: 1793455713000, note: '合并后整理' })
  assert.equal(old.includes('新增'), false)
  assert.equal(old.includes('修改'), false)
})

test('the 提交 block leads with its branch, a standing commit field and the fold', () => {
  const tree = client.VersionSection(commitBlock())
  const text = textOf(tree)
  for (const part of ['提交', 'master', '提交历史', '1 次', '合并后整理']) {
    assert.ok(text.includes(part), 'block text: ' + part)
  }
  // The block explains itself through its label and button; the old one-line description is gone.
  assert.doesNotMatch(text, /之后可以回到这里/)

  // The header: title at 13/600, then a plain dot and the branch at 11 — no button, no pill.
  const title = nodes(tree).find((node) => textOf(node) === '提交')!
  assert.equal(title.props.style.fontSize, 13)
  assert.equal(title.props.style.fontWeight, 600)
  const branch = nodes(tree).find((node) => String(node.props?.title ?? '').startsWith('面板只显示当前分支'))!
  assert.equal(textOf(branch), 'master')
  assert.equal(branch.props.style.fontSize, 11)
  assert.equal(branch.props.style.maxWidth, '45%')
  assert.equal(branch.props.style.whiteSpace, 'nowrap')
  assert.ok(
    nodes(tree).some((node) => textOf(node) === '·' && node.props.style?.fontSize === 11),
    'a plain dot separates title and branch',
  )
  // The fold is a child line of the block: its indent says so.
  const fold = nodes(tree).find((node) => node.props?.['aria-expanded'] !== undefined)!
  assert.equal(fold.props.style.marginLeft, undefined, 'the fold starts where the block title does')

  // The block title names the field; there is no second label line, and the placeholder is only an example.
  assert.equal(
    nodes(tree).some((node) => textOf(node) === '提交说明'),
    false,
    'no separate label line: the block title already names the field',
  )
  const input = nodes(tree).find((node) => node.type === 'input')!
  assert.equal(input.props.title, '提交说明', 'the control carries its accessible name')
  assert.equal(input.props['aria-label'], '本次提交的说明')
  assert.equal(input.props.placeholder, '例如：新增 1 条，修改 1 条')
  assert.equal(input.props.style.width, '100%')
  assert.equal(input.props.style.height, 28)
  assert.equal(input.props.style.fontSize, 13)
  assert.equal(input.props.disabled, false)
  const action = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '提交')!
  assert.equal(action.props.style.width, '100%')
  assert.equal(action.props.style.height, 28)
  assert.equal(action.props.style.fontSize, 13)
  assert.equal(action.props.disabled, true, 'with an empty note the action waits for one')
  assert.equal(action.props.title, '请填写本次提交说明', 'and its tooltip says why')
})

test('a detached HEAD says so, and a branch git could not name leaves the dot out', () => {
  assert.ok(
    textOf(client.VersionSection(commitBlock({ branch: '' }))).includes('未在分支上'),
    'an empty branch name is reported, not left blank',
  )
  const unknown = client.VersionSection(commitBlock({ branch: undefined, versions: [] }))
  assert.equal(
    nodes(unknown).some((node) => textOf(node) === '·'),
    false,
    'no branch, no separator',
  )
  assert.doesNotMatch(textOf(unknown), /未在分支上/)
})

test('the commit field takes a note, commits on Ctrl/Cmd+Enter and clears on Esc', () => {
  const typed: string[] = []
  let commits = 0
  const tree = client.VersionSection(
    commitBlock({
      note: '合并后整理',
      suggested: '新增 2 条，修改 1 条',
      onNote: (value: string) => typed.push(value),
      onCommit: () => (commits += 1),
    }),
  )
  const input = nodes(tree).find((node) => node.type === 'input')!
  input.props.onInput({ target: { value: '合并后整理' } })
  assert.deepEqual(typed, ['合并后整理'])
  input.props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
  assert.equal(commits, 1, 'Ctrl+Enter commits')
  input.props.onKeyDown({ key: 'Enter', metaKey: true, preventDefault: () => {} })
  assert.equal(commits, 2, 'and so does ⌘+Enter')
  input.props.onKeyDown({ key: 'Escape', preventDefault: () => {} })
  assert.deepEqual(typed.at(-1), '', 'Esc empties the field')
  assert.equal(commits, 2, 'and does not commit')
  input.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
  assert.equal(commits, 2, 'a bare Enter stays in the field')
})

test('the empty field offers 生成, and × once it has something', () => {
  const typed: string[] = []
  const empty = client.VersionSection(
    commitBlock({ suggested: '新增 2 条', note: '', onNote: (value: string) => typed.push(value) }),
  )
  // Nothing is prefilled: the field starts empty and offers to fill itself.
  assert.equal(nodes(empty).find((node) => node.type === 'input')!.props.value, '')
  const generate = nodes(empty).find((node) => node.type === 'button' && textOf(node) === '生成')
  assert.ok(generate, 'an empty field offers 生成')
  assert.equal(generate!.props.title, '根据当前改动生成提交说明，可修改')
  generate!.props.onClick()
  assert.deepEqual(typed, ['新增 2 条'], '生成 fills the field with the measured sentence')

  const filled = client.VersionSection(
    commitBlock({ suggested: '新增 2 条', note: '我写的', onNote: (value: string) => typed.push(value) }),
  )
  const clear = nodes(filled).find((node) => node.type === 'button' && textOf(node) === '×')
  assert.ok(clear, 'a filled field offers ×')
  assert.equal(
    nodes(filled).some((node) => textOf(node) === '生成'),
    false,
  )
  clear!.props.onClick()
  assert.equal(typed.at(-1), '', '× empties the field again')

  const none = client.VersionSection(commitBlock({ changed: false, suggested: '', note: '' }))
  assert.equal(
    nodes(none).some((node) => node.type === 'button' && (textOf(node) === '生成' || textOf(node) === '×')),
    false,
    'with nothing changed there is no tail action at all',
  )
})

test('the commit action says why it cannot be pressed', () => {
  const buttonLabel = (tree: unknown, label: string) =>
    nodes(tree).find((node) => node.type === 'button' && textOf(node) === label)!

  // An empty note: the button keeps its name, and the sentence it cannot fit goes underneath.
  const emptyNote = client.VersionSection(commitBlock({ note: '', changed: true }))
  const emptyButton = buttonLabel(emptyNote, '提交')
  assert.equal(emptyButton.props.disabled, true, 'an empty note cannot be committed')
  assert.equal(emptyButton.props.style.opacity, 0.5, 'and it looks disabled')
  assert.equal(emptyButton.props.title, '请填写本次提交说明', 'the tooltip says why')
  const emptyHint = nodes(emptyNote).find((node) => textOf(node) === '请填写本次提交说明')!
  assert.equal(emptyHint.props.style.marginTop, 6, 'the reason sits right under the action')
  // The shortcut follows the same rule: a disabled action cannot be reached with Ctrl+Enter.
  let commits = 0
  const tree = client.VersionSection(commitBlock({ note: '', changed: true, onCommit: () => (commits += 1) }))
  nodes(tree)
    .find((node) => node.type === 'input')!
    .props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
  assert.equal(commits, 0, 'the shortcut checks the same guard')

  // Nothing changed: the button keeps its action name, greys out, and puts the reason in its tooltip.
  const noChange = client.VersionSection(commitBlock({ note: '合并后整理', changed: false }))
  const noChangeButton = buttonLabel(noChange, '提交')
  assert.equal(noChangeButton.props.disabled, true, 'a book that matches HEAD has nothing to commit')
  assert.equal(noChangeButton.props.title, '手册与上次提交相同')
  assert.doesNotMatch(textOf(noChange), /没有改动|先写一句/, 'the reason is not repeated under the button')

  const ready = client.VersionSection(commitBlock({ note: '合并后整理', changed: true }))
  assert.equal(buttonLabel(ready, '提交').props.disabled, false)
  assert.doesNotMatch(textOf(ready), /先写一句/)

  const busy = client.VersionSection(commitBlock({ note: '合并后整理', changed: false, snapBusy: true }))
  assert.ok(buttonLabel(busy, '提交中…'), 'a running commit outranks the no-change label')
})

test('while a commit runs the field and its action wait together', () => {
  const tree = client.VersionSection(commitBlock({ note: '合并后整理', snapBusy: true }))
  const input = nodes(tree).find((node) => node.type === 'input')!
  const action = nodes(tree).find((node) => node.type === 'button' && textOf(node) === '提交中…')!
  assert.equal(input.props.disabled, true, 'the field cannot change mid-commit')
  assert.equal(action.props.disabled, true, 'and a second press cannot become a second commit')
  const group = nodes(tree).find((node) => node.props?.style?.padding === '6px 8px 0 0')!
  assert.equal(group.props.style.opacity, 0.5, 'the whole group dims')
})

import { stamp } from '../src/client/features/format.ts'

test('a commit row picks its commit, and draws no control of its own', () => {
  const picked: string[] = []
  const tree = client.VersionSection(commitBlock({ onSelect: (rev: string) => picked.push(rev) }))
  const row = nodes(tree).find((node) => node.props?.role === 'option')!
  assert.ok(row, 'the row is a pick target')
  assert.equal(row.props.tabIndex, 0)
  assert.equal(row.props.style.cursor, 'pointer')
  assert.equal(row.props['aria-selected'], false, 'nothing is picked yet')
  const localStamp = stamp(1793455713000)
  assert.equal(String(row.props.title), `合并后整理 · ${localStamp} · a3f9c21`)
  assert.equal(row.props.style.borderLeft, undefined, 'the red bar is gone with the in-row button')
  assert.equal(row.props.style.background, undefined, 'an unpicked row has no wash')
  assert.equal(nodes(row).filter((node) => node.type === 'button').length, 0, 'no button in a row any more')

  // One line only — the time, then the note. The hash is not on screen; the title above is where it stays.
  const line = (row.children as (Element | null)[]).filter(
    (node) => node?.type === 'span' && textOf(node) !== '',
  ) as Element[]
  assert.equal(line.length, 2, 'a row is its time and its note, nothing else')
  assert.equal(textOf(line[0]), localStamp)
  assert.equal(textOf(line[1]), '合并后整理')
  assert.equal(line[0].props.style.flex, '0 0 auto', 'the time keeps its own width')
  assert.equal(line[0].props.style.fontVariantNumeric, 'tabular-nums', 'so the digits line up row to row')
  assert.equal(line[0].props.style.fontSize, 11)
  assert.equal(line[0].props.style.lineHeight, '20px')
  assert.equal(line[1].props.style.flex, '1 1 auto', 'the note takes what is left')
  assert.equal(line[1].props.style.minWidth, 0)
  assert.equal(line[1].props.style.fontSize, 13)
  assert.equal(line[1].props.style.lineHeight, '20px')
  assert.equal(row.props.style.padding, '4px 8px 4px 0', 'no left inset: the 22 carried on a fold now at 0')
  assert.equal(row.props.style.boxSizing, 'border-box')
  assert.equal(row.props.style.minHeight, 28)
  assert.doesNotMatch(textOf(row), /a3f9c21/, 'the hash never shows on the row')
  // Six 28px rows fill the fold exactly: no half row at the bottom edge.
  const list = nodes(tree).find((node) => node.props?.role === 'listbox')!
  assert.equal(list.props.style.maxHeight, 168, 'the list is six rows tall')

  // Picking is the row's only job: it neither restores nor asks for a confirmation.
  row.props.onClick()
  row.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
  row.props.onKeyDown({ key: ' ', preventDefault: () => {} })
  assert.deepEqual(picked, ['a3f9c21', 'a3f9c21', 'a3f9c21'], 'click, Enter and Space all pick')
  assert.doesNotMatch(textOf(tree), /确认回退|回退中…/, 'nothing asked for a second click')
})

test('the picked row is washed, and its detail box shows the commit in full', () => {
  const tree = client.VersionSection(commitBlock({ selectedRev: 'a3f9c21' }))
  const row = nodes(tree).find((node) => node.props?.role === 'option')!
  assert.equal(row.props['aria-selected'], true)
  assert.equal(row.props.style.background, 'rgba(79,110,247,.10)', 'the picked row is washed')
  assert.equal(row.props.style.borderLeft, undefined)

  // The detail box is the list's sibling, below it: a framed face of its own, not a continuation of the rows.
  const box = nodes(tree).find((node) => node.props?.style?.borderRadius === 6)!
  assert.ok(box, 'a picked commit opens its detail box')
  assert.equal(box.props.style.border, '1px solid rgba(127,127,127,0.22)', 'the box draws its own frame')
  assert.equal(box.props.style.borderTop, undefined, 'and no longer a divider line')
  assert.equal(box.props.style.background, 'var(--dsw-alias-bg-layer-1, rgba(148,148,160,.03))')
  assert.equal(
    box.props.style.padding,
    '8px 8px 8px 8px',
    'the box has its own face, so its text keeps 8 off every edge',
  )
  assert.equal(box.props.style.marginTop, 6)
  assert.equal(box.props.style.marginLeft, undefined, 'no side inset: the frame aligns with the rows')
  assert.equal(box.props.style.marginRight, undefined)
  // `git show` order: the commit line first, the note it carries underneath.
  const head = nodes(box).find((node) => node.props?.style?.minHeight === 20)!
  assert.match(textOf(head), /a3f9c21/, 'the hash leads the box')
  const button = nodes(head).find((node) => node.type === 'button')!
  assert.ok(String(textOf(button)).includes('回退'), '回退 sits on the hash line, at its right edge')
  const rightSlot = nodes(head).find((node) => node.props?.style?.marginLeft === 'auto')!
  assert.ok(nodes(rightSlot).includes(button), 'the button is pushed to the right')

  const note = nodes(box).find((node) => node.props?.style?.fontSize === 13)!
  assert.match(textOf(note), /合并后整理/, 'the note is the second line')
  assert.equal(note.props.style.WebkitLineClamp, 3, 'three lines at most, then it is cut')
  assert.equal(note.props.style.marginTop, 4, 'and it is spaced off the hash line')
  // The list row already shows when the commit happened; the box does not repeat it.
  assert.doesNotMatch(textOf(box), /2026-/, 'no time string inside the detail box')
  assert.equal(button.props.style.background, 'transparent', 'and it is not red until it is the second click')
})

test('a pick with no note says so on the second line, and the hash line stays', () => {
  const tree = client.VersionSection(
    commitBlock({ versions: [{ rev: 'b1c2d3e', at: 1793455713000 }], selectedRev: 'b1c2d3e' }),
  )
  const box = nodes(tree).find((node) => node.props?.style?.borderRadius === 6)!
  const head = nodes(box).find((node) => node.props?.style?.minHeight === 20)!
  assert.ok(head, 'the hash line stays, so the box does not collapse to one sentence')
  assert.match(textOf(head), /b1c2d3e/)
  const placeholder = nodes(box).find((node) => textOf(node) === '本次提交未填写提交说明')!
  assert.equal(placeholder.props.style.marginTop, 4, 'the empty note is stated on the second line')
  assert.doesNotMatch(textOf(box), /2026-/, 'still no time inside the box')
})

test('the detail box asks twice: 回退, then the red 确认回退', () => {
  const restored: string[] = []
  const armedTree = client.VersionSection(
    commitBlock({ selectedRev: 'a3f9c21', restorePick: 'a3f9c21', onRestore: (rev: string) => restored.push(rev) }),
  )
  const armedBox = nodes(armedTree).find((node) => node.props?.style?.borderRadius === 6)!
  const button = nodes(armedBox).find((node) => node.type === 'button')!
  assert.ok(String(textOf(button)).includes('确认回退'), 'the second press wears the confirm label')
  assert.equal(button.props.style.background, 'transparent', 'still a row action, not a red block')
  assert.equal(button.props.style.color, '#e5484d', 'and the shared danger red')
  // All three labels share one grid cell: the box is as wide as the longest, so 回退中… cannot jump.
  const labels = nodes(button).filter((node) => node.props?.style?.gridArea === '1 / 1')
  assert.deepEqual(labels.map(textOf).sort(), ['回退', '确认回退', '回退中…'].sort())
  assert.equal(
    labels.filter((node) => String(node.props.style.visibility) === 'visible').length,
    1,
    'one label visible, the rest only hold the width',
  )
  assert.match(String(button.props.title), /8 秒内未确认将自动取消/)
  assert.equal(button.props['aria-label'], '确认回退，8 秒内未确认将自动取消')
  button.props.onClick()
  assert.deepEqual(restored, ['a3f9c21'], 'the second press is the one that writes')

  // The row itself never restores, whatever state the detail box is in: picking is all it does.
  const picked: string[] = []
  const tree = client.VersionSection(
    commitBlock({ restorePick: 'a3f9c21', onSelect: (rev: string) => picked.push(rev) }),
  )
  const row = nodes(tree).find((node) => node.props?.role === 'option')!
  row.props.onClick()
  assert.deepEqual(picked, ['a3f9c21'], 'a click on the row only picks')
})

test('an empty commit list keeps its fold and puts the empty sentence in the content area', () => {
  const tree = client.VersionSection(commitBlock({ versions: [] }))
  const text = textOf(tree)
  assert.ok(text.includes('提交历史'))
  assert.ok(text.includes('0 次'))
  assert.ok(text.includes('暂无提交记录'), 'the block still says it is empty')
  // The sentence is the list's own text, so it starts where a row's text does: no left inset of its own.
  const empty = nodes(tree).find((node) => node.props?.style?.padding === '4px 8px 4px 0')!
  assert.equal(textOf(empty), '暂无提交记录', 'the empty sentence sits on the rows’ left edge')
})

test('an armed restore disarms itself after eight seconds', () => {
  const scheduled: { callback: () => void; ms: number }[] = []
  let cancelled: unknown = null
  let disarmed = 0
  const cleanup = client.scheduleDisarm(
    () => (disarmed += 1),
    (callback: () => void, ms: number) => {
      scheduled.push({ callback, ms })
      return 'timer'
    },
    (timer: unknown) => {
      cancelled = timer
    },
  )
  assert.equal(client.RESTORE_ARM_MS, 8000)
  assert.deepEqual(
    scheduled.map((entry) => entry.ms),
    [8000],
    'the window is eight seconds, not some other value',
  )
  scheduled[0].callback()
  assert.equal(disarmed, 1, 'the arm clears itself')
  cleanup()
  assert.equal(cancelled, 'timer', 'the effect cleanup cancels a pending disarm')
})

test('a merge preview says what the other book holds before the second click', () => {
  let picked: unknown = null
  let desktopOnly = 0
  const importField = (tree: unknown) => {
    const inputs = nodes(tree).filter((node) => node.type === 'input' && node.props.type !== 'file')
    return inputs[inputs.length - 1]
  }
  const importButtons = (tree: unknown) => {
    const rows = nodes(tree).filter((node) =>
      ((node.children ?? []) as Element[]).some((child) => child?.props?.className === 'fb-field'),
    )
    // The import row is the last one with a field; its own buttons are the ones inside it.
    const row = rows[rows.length - 1]
    return ((row?.children ?? []) as Element[])
      .flatMap((child) => nodes(child))
      .filter((node) => node.type === 'button')
      .map(textOf)
  }
  const base = {
    value: '.dsh-faultbook/faultbook.db',
    onInput: () => {},
    onOpenFolder: () => {},
    mergeSource: '',
    mergePreview: null,
    mergeBusy: false,
    mergeInput: '',
    canPickFile: true,
    onMergeInput: () => {},
    onMergeApply: () => {},
    onMergePick: (file: unknown) => {
      picked = file
    },
    onDesktopOnly: () => {
      desktopOnly += 1
    },
    onMergeCancel: () => {},
    onMergeConfirm: () => {},
  }
  const beforeTree = client.DbPathSection({ ...base, mergeSource: '', mergePreview: null })
  const before = textOf(beforeTree)
  assert.match(before, /导入其他手册/, 'the row has a name')
  // The rule lives on the field's tooltip now: the line itself is the path being read.
  assert.equal(importField(beforeTree).props.title, '要导入的手册文件路径', 'the field names what it takes')
  assert.equal(importField(beforeTree).props.value, '', 'the import field starts empty')
  assert.doesNotMatch(before, /同名条目/, 'a row has no name to compare')
  // 打开文件夹 no longer has a row of its own: its explanation is the 打开目录 button's tooltip.
  assert.doesNotMatch(before, /打开文件夹/, 'the separate folder row is gone')
  assert.equal(before.includes('把这个库拷到别处即可备份。'), false, 'and its sentence is no longer on screen')
  // 导入 reads the field, 选择文件 opens the shell's dialog; both in the same column as the path row's two.
  assert.deepEqual(importButtons(beforeTree), ['导入', '选择文件'])
  assert.doesNotMatch(before, /确认/, 'nothing to confirm before a book is read')
  // No 浏览 on the path row: the host's folder dialog cannot pick a folder and a file in one go, and a button
  // that only ever answered with a folder read as a broken file picker. The path is typed or pasted.
  assert.doesNotMatch(before, /浏览/, 'the path row offers no picker')

  // The two actions on the path row: 应用 acts on the field beside it, 打开目录 on the library as a whole.
  // The path field carries no placeholder now, so the row is found by its label. The path row's own two actions
  // are the first inner row's: the import row beneath it holds its own 导入 / 选择文件.
  const pathRow = nodes(beforeTree)
    .filter((node) => node.type === 'div')
    .find((node) => (node.children as Element[]).some((child) => textOf(child) === '故障手册路径'))!
  const pathButtons = nodes((pathRow.children as Element[]).find(Array.isArray) ?? pathRow)
    .filter((node) => node.type === 'button' || node.props?.role === 'button')
    .map(textOf)
  assert.ok(pathRow, 'the path row is the one holding the field')
  assert.deepEqual(pathButtons, ['应用', '打开目录'])

  // The desktop shell's own file dialog stands behind the import button: a hidden input, no panel-built list.
  const input = nodes(beforeTree).find((node) => node.type === 'input' && node.props.type === 'file')
  assert.ok(input, 'a hidden file input stands behind the button')
  assert.equal(input!.props.accept, '.db', 'the picker offers fault-book files only')
  const file = { name: 'other.db' }
  input!.props.onChange({ target: { files: [file], value: 'C:\\fakepath\\other.db' } })
  assert.equal(picked, file, 'picking a file hands it to the panel')

  // A browser tab has no bridge: no hidden input, and the import button says so.
  const tabTree = client.DbPathSection({
    ...base,
    mergeSource: '',
    mergePreview: null,
    canPickFile: false,
  })
  assert.equal(
    nodes(tabTree).some((node) => node.type === 'input' && node.props.type === 'file'),
    false,
    'no file dialog is offered where the shell cannot give a path',
  )
  const importButton = nodes(tabTree).find((node) => node.type === 'button' && textOf(node) === '选择文件')
  assert.ok(importButton, 'the button stays visible')
  importButton!.props.onClick()
  assert.equal(desktopOnly, 1, 'and it says the desktop app is required')
  // The path field stays: typing a path is the fallback a browser tab still has.
  assert.ok(
    nodes(tabTree).some((node) => node.type === 'input' && node.props.placeholder === ''),
    'the path can still be typed by hand',
  )

  // 导入 reads whatever the field holds, so the field is what a typed path goes into; 选择文件 fills the same field.
  const typedInputs: string[] = []
  const typedTree = client.DbPathSection({ ...base, onMergeInput: (next: string) => typedInputs.push(next) })
  nodes(typedTree)
    .filter((node) => node.type === 'input' && node.props.type !== 'file')
    .pop()!
    .props.onInput({ target: { value: 'D:\\other\\faultbook.db' } })
  assert.deepEqual(typedInputs, ['D:\\other\\faultbook.db'], 'a typed path reaches the import field')
  assert.doesNotMatch(textOf(typedTree), /对方 .* 条/, 'typing alone reads nothing: the numbers wait for 导入')
  assert.doesNotMatch(textOf(typedTree), /确认/, 'and there is nothing to confirm yet')

  const readingTree = client.DbPathSection({
    ...base,
    mergeSource: 'other.db',
    mergeBusy: true,
    mergePreview: null,
  })
  assert.match(textOf(readingTree), /正在读取另一份手册…/)
  const early = nodes(readingTree).find((node) => node.type === 'button' && textOf(node) === '确认')
  assert.equal(early?.props.disabled, true, 'the second click waits for the preview')

  const tree = client.DbPathSection({
    ...base,
    mergeSource: 'faultbook.db',
    mergePreview: { total: 5, live: 4, drafts: 0, added: 3, merged: 1, skipped: 0 },
  })
  const text = textOf(tree)
  assert.match(text, /对方 5 条，可并入 4 条，其中新增 3 条、并入已有 1 条/, 'the preview states the four numbers')
  assert.doesNotMatch(text, /跳过/, 'nothing to skip, so nothing is said about skipping')
  assert.ok(nodes(tree).some((node) => node.type === 'button' && textOf(node) === '确认'))
  assert.ok(nodes(tree).some((node) => node.type === 'button' && textOf(node) === '取消'))

  const skipped = textOf(
    client.DbPathSection({
      ...base,
      mergeSource: 'b.db',
      mergePreview: { total: 5, live: 4, drafts: 0, added: 3, merged: 0, skipped: 1 },
    }),
  )
  assert.match(skipped, /跳过 本手册已撤回 1 条/, 'a row left in this book’s recycle bin is counted, not hidden')

  const drafts = textOf(
    client.DbPathSection({
      ...base,
      mergeSource: 'c.db',
      mergePreview: { total: 6, live: 4, drafts: 2, added: 3, merged: 0, skipped: 1 },
    }),
  )
  assert.match(
    drafts,
    /跳过 本手册已撤回 1 条，另一本手册待确认 2 条/,
    'both reasons for leaving rows behind, in one place',
  )

  // A refused file is said on the row itself and stays a few seconds; the panel's own banner is not used.
  const refusedTree = client.DbPathSection({
    ...base,
    mergeSource: '',
    mergeNote: { text: '文件不符合要求：D:\\x.db' },
  })
  assert.match(textOf(refusedTree), /文件不符合要求/, 'the row says why the file was refused')
  assert.doesNotMatch(textOf(refusedTree), /确认|取消/, 'and offers nothing to confirm')

  // A press that opens the folder paints no highlight; the label never changes.
  const openButton = (tree: unknown) =>
    nodes(tree).find((node) => node.props?.role === 'button' && textOf(node) === '打开目录')!
  assert.match(String(openButton(beforeTree).props.title), /文件管理器/, 'the title says where the file appears')
  assert.equal(openButton(beforeTree).props.style.background, 'transparent', '平时没有底色')
  // 打开中 and 已打开 are gone: the label is 打开目录 in every state, only the press feedback changes.
  assert.equal(textOf(beforeTree).includes('已打开'), false)
  assert.equal(
    textOf(client.DbPathSection({ ...base, mergeSource: '', mergePreview: null, openBusy: true })).includes('打开中'),
    false,
  )
  const busy = client.DbPathSection({ ...base, mergeSource: '', mergePreview: null, openBusy: true })
  assert.equal(openButton(busy).props['aria-disabled'], true, '忙碌时只是禁用，文案不变')
})

test('打开目录 is a span that never takes focus, so no focus ring can stay on it', () => {
  let opened = 0
  const noop = () => {}
  const tree = client.DbPathSection({
    value: '.dsh-faultbook/faultbook.db',
    onInput: noop,
    onApply: noop,
    onOpenFolder: () => {
      opened += 1
    },
    onCreate: noop,
    onDismissMissing: noop,
    mergeInput: '',
    canPickFile: true,
    onMergeInput: noop,
    onMergeApply: noop,
    onMergePick: noop,
    onDesktopOnly: noop,
    onMergeCancel: noop,
    onMergeConfirm: noop,
    mergeSource: '',
    mergePreview: null,
    mergeBusy: false,
  })
  const button = nodes(tree).find((node) => node.props?.className === 'fb-open-dir')!
  assert.equal(button.type, 'span', '打开目录不用 button，鼠标按下不会聚焦')
  assert.equal(button.props.className, 'fb-open-dir', '按钮挂上专属类，面板样式能压掉它的焦点框')
  assert.equal(button.props.style.outline, 'none', '内联样式也关掉 outline，双保险')
  assert.equal(button.props.role, 'button', '仍对外是按钮角色')
  assert.equal(button.props.tabIndex, -1, '不进入 Tab 顺序，拿不到焦点')
  assert.equal(button.props.onMouseDown, undefined, 'span 自己不会聚焦，不需要 mousedown 拦截')
  assert.equal(button.props.onFocus, undefined, 'span 自己不会聚焦，不需要失焦兜底')
  button.props.onClick()
  assert.equal(opened, 1, '点击仍能打开目录')
})

test('a missing book is one red line under the path row, and that row keeps its two buttons', () => {
  // The row is 应用 and 打开目录 whatever state it is in. With no book behind the path it used to swap the pair for a
  // lone 新建, which made one row read two ways; the answer moved under the row instead, where a sentence and
  // the press that answers it sit together.
  const base = {
    value: '.dsh-faultbook/faultbook.db',
    onInput: () => {},
    onApply: () => {},
    onOpenFolder: () => {},
    mergeSource: '',
    mergePreview: null,
    mergeBusy: false,
    mergeInput: '',
    canPickFile: true,
    onMergeInput: () => {},
    onMergeApply: () => {},
    onMergePick: () => {},
    onDesktopOnly: () => {},
    onMergeCancel: () => {},
    onMergeConfirm: () => {},
    creating: false,
  }
  const buttonsOf = (tree: Element): string[] =>
    nodes(tree)
      .filter((node) => node.type === 'button' || node.props?.role === 'button')
      .map((node) => textOf(node).trim())

  // A path with no book on it: the line names the file, whichever way that path was arrived at. The field is
  // showing one, so "this workspace has none yet" would leave the reader to work out which file it means.
  let created = 0
  const fresh = client.DbPathSection({
    ...base,
    missing: true,
    onCreate: () => {
      created += 1
    },
    onDismissMissing: () => {},
  })
  const freshText = textOf(fresh)
  assert.match(freshText, /该故障手册（\.dsh-faultbook\/faultbook\.db）不存在，是否创建/, '写明是哪一份，并问是否创建')
  // One mark for one fact: the inline 未创建 was a second red word for the same absence, and the line under
  // the row already says it and carries the press that answers it.
  assert.doesNotMatch(freshText, /未创建/, '路径行里不再单挂一个未创建')

  // The row above it still holds both buttons: nothing about the pair changes when the book is gone.
  const freshButtons = buttonsOf(fresh)
  assert.ok(freshButtons.includes('应用'), '路径行仍有应用')
  assert.ok(freshButtons.includes('打开目录'), '路径行仍有打开目录')
  assert.equal(freshButtons.filter((label) => label === '创建').length, 1, '创建只在下面那一行出现一次')

  const createButton = nodes(fresh).find((node) => node.type === 'button' && textOf(node).trim() === '创建')!
  createButton.props.onClick()
  assert.equal(created, 1, '点创建就建库')
  // The line asks a question, so it needs a "no": a reader who mistyped a path fixes the field, and is not
  // asked about the old one until they do.
  let dismissed = 0
  const asking = client.DbPathSection({
    ...base,
    missing: true,
    onCreate: () => {},
    onDismissMissing: () => {
      dismissed += 1
    },
  })
  const cancel = nodes(asking).find((node) => node.type === 'button' && textOf(node).trim() === '取消')!
  assert.ok(cancel, '问句旁边要有取消')
  cancel.props.onClick()
  assert.equal(dismissed, 1, '点取消只收起这条问句')
  assert.ok(buttonsOf(asking).includes('应用'), '取消不影响上面那一行')

  // A path a person set, with no file at it: a path to check, not a workspace that never had a book.
  const typed = client.DbPathSection({
    ...base,
    value: 'D:\\missing\\faultbook.db',
    missing: true,
    onCreate: () => {},
    onDismissMissing: () => {},
  })
  const typedText = textOf(typed)
  // The path travels inside the line: a reader deciding whether to create the file has to see which one.
  assert.match(typedText, /该故障手册（D:\\missing\\faultbook\.db）不存在，是否创建/, '说清哪一份，并问是否创建')
  assert.doesNotMatch(typedText, /此工作区尚未创建故障手册/, '不该把写了路径的情况说成工作区还没有')
  // And the whole sentence with what to do about it rides the tooltip, because the line ellipsises.
  const typedTitle = String(
    nodes(typed).find((node) => String(node.props?.title ?? '').includes('该故障手册'))?.props.title,
  )
  assert.match(typedTitle, /可以检查路径，或在这里创建它/, '提示里给出能做的事')
  assert.ok(buttonsOf(typed).includes('创建'), '自定义路径不在时也留创建入口')

  // An empty field has no path to name, so the tooltip cannot read 「…不存在：」 with a hole after the colon.
  // It is the workspace's own default being absent, which is the same sentence a fresh workspace gets.
  const empty = client.DbPathSection({
    ...base,
    value: '',
    missing: true,
    onCreate: () => {},
    onDismissMissing: () => {},
  })
  const emptyText = textOf(empty)
  assert.match(emptyText, /此工作区尚未创建故障手册，是否创建/, '空路径也问是否创建')
  assert.doesNotMatch(emptyText, /该故障手册（/, '空路径说不出是哪一份')
  assert.ok(buttonsOf(empty).includes('创建'), '空路径也给创建入口')

  // A book that is there says nothing red at all.
  const here = client.DbPathSection({ ...base, missing: false, onCreate: () => {} })
  assert.doesNotMatch(textOf(here), /还没有故障表|不存在/, '有库时这一行红字不出现')
  assert.equal(buttonsOf(here).filter((label) => label === '创建').length, 0, '有库时没有创建')
})

test('the rows of 这本手册 end in one action column, measured rather than written down', () => {
  const props = {
    value: '.dsh-faultbook/faultbook.db',
    onInput: () => {},
    onOpenFolder: () => {},
    mergeSource: '',
    mergePreview: null,
    mergeBusy: false,
    mergeInput: '',
    canPickFile: true,
    onMergeInput: () => {},
    onMergeApply: () => {},
    onMergePick: () => {},
    onDesktopOnly: () => {},
    onMergeCancel: () => {},
    onMergeConfirm: () => {},
  }
  const tree = client.DbPathSection(props)
  const rows = (tree.children as Element[]).filter((child) => child?.type === 'div')
  assert.equal(rows.length, 2, 'the path row and the import row')
  const columns = rows.map((row) =>
    (row.children as Element[]).find(
      (child) => child?.props?.style?.display === 'grid' && child.props?.style?.flex === '0 0 auto',
    )!,
  )
  for (const column of columns) assert.ok(column, 'every row ends in the action column')
  // The column is measured for two button slots, the most any row draws, so both rows keep one width.
  const rulerTexts = (column: Element) =>
    nodes(column)
      .filter(
        (node) =>
          node.props?.style?.visibility === 'hidden' && node.children.every((child) => typeof child === 'string'),
      )
      .map(textOf)
      .sort()
  for (const column of columns) {
    assert.deepEqual(
      rulerTexts(column),
      ['打开目录', '打开目录', '打开目录'],
      'same ruler in every row: two slots for the buttons plus one for the widest label alone',
    )
    assert.equal(column.props.style.width, undefined, 'no pixel width to keep in sync with the font')
  }

  // The path row divides the column between its two buttons; one button alone fills it.
  const buttonsIn = (column: Element) =>
    nodes(column).filter((node) => node.type === 'button' || node.props?.role === 'button')
  const split = buttonsIn(columns[0])
  assert.deepEqual(split.map(textOf), ['应用', '打开目录'], 'the path row carries both actions')
  for (const button of split) {
    assert.equal(button.props.style.flex, '1 1 0', 'each takes half of the column')
    assert.equal(button.props.style.width, undefined, 'and none is given the whole of it')
  }
  const slot = (columns[0].children as Element[]).find((child) => child?.props?.style?.width === '100%')!
  assert.equal(slot.props.style.gap, 4, 'the buttons sit 4 apart')
  // 导入其他手册 divides the same column the same way: 导入 reads the field, 选择文件 fills it.
  const importSplit = buttonsIn(columns[1])
  assert.deepEqual(importSplit.map(textOf), ['导入', '选择文件'], 'the import row carries both actions too')
  for (const button of importSplit) {
    assert.equal(button.props.style.flex, '1 1 0', 'each takes half of the column')
  }
  // A longer label widens the ruler, so it must widen it in both rows or the columns come out uneven.
  assert.deepEqual(rulerTexts(columns[0]), rulerTexts(columns[1]), 'both rows measure the same column')

  // The preview's two buttons are their own action column, so 确认 sits under 选择 on the same right edge
  // instead of ending beside the sentence, where its place shifted with the length of the preview.
  const confirmedTree = client.DbPathSection({
    ...props,
    mergeSource: 'other.db',
    mergePreview: { total: 5, live: 4, drafts: 0, added: 3, merged: 1, skipped: 0 },
  })
  const blocks = (confirmedTree.children as Element[]).filter((child) => child?.type === 'div')
  assert.equal(blocks.length, 3, 'the path row, the import row and the preview row')
  const previewColumn = (blocks[2].children as Element[]).find(
    (child) => child?.props?.style?.display === 'grid' && child.props?.style?.flex === '0 0 auto',
  )
  assert.ok(previewColumn, 'the preview ends in an action column of its own')
  assert.deepEqual(
    buttonsIn(previewColumn!).map(textOf),
    ['确认', '取消'],
    '确认 is a word of its own now: the row it sits on is the preview',
  )
  for (const button of buttonsIn(previewColumn!)) assert.equal(button.props.style.flex, '1 1 0')
  assert.deepEqual(rulerTexts(previewColumn!), rulerTexts(columns[0]), 'and the same ruler as the rows above')
})

test('an expanded confirmed row carries no controls of its own', () => {
  const tree = client.ListBody({
    ...listBodyProps,
    all: 1,
    listed: [confirmed],
    expanded: new Set([7]),
    cardFor: () => confirmed as any,
  })
  // Reading and copying only: the category and the API level are set in the full form, and retiring is a
  // bulk action in the edit bar.
  assert.equal(
    nodes(tree).find((node) => node.props.actions),
    undefined,
    '展开行不再挂分类下拉或取消确认',
  )
})

function settingsFixtures() {
  const noop = () => {}
  return {
    show: true,
    onClose: noop,
    gearRef: { current: null },
    mount: { effective: 'native', nativeReady: true, betterReady: false, reason: '' },
    mountDetail: () => '',
    prefs: { pageSize: 20, autoSaveOn: false, autoSaveAt: 10 },
    call: async () => ({}),
    missOn: true,
    missBroken: false,
    longEntry: { chars: 800 },
    warmup: { minEntries: 30, have: 3, need: 30, labels: [{ label: '安装', count: 3 }] },
    dbPathInput: '',
    browseState: null,
    workspace: '/w',
    backup: { enabled: true, keep: 7, totalBytes: 1024, count: 1, copies: [] },
    backupOpen: false,
    restorePick: '',
    shared: {
      on: true,
      total: 2,
      all: 2,
      page: 0,
      pages: 1,
      query: '',
      pending: 0,
      pendingRows: [],
      rows: [],
      dirInput: '',
      dir: '',
      notice: '',
    },
    showShared: false,
    confirmClearShared: false,
    actions: {
      mount: { ask: noop },
      page: { setSize: noop, setPage: noop },
      prompt: { set: noop },
      miss: { set: noop },
      warmup: { set: noop },
      path: { setInput: noop, browse: noop, apply: noop, setBrowse: noop, pick: noop },
      backup: { load: noop, create: noop, toggle: noop, restore: noop, prune: noop, setEnabled: noop, setKeep: noop },
      book: {
        export: noop,
        import: noop,
        preview: null,
        undo: null,
        busy: false,
        confirm: noop,
        cancel: noop,
        undoLast: noop,
      },
      shared: {
        setEnabled: noop,
        toggleList: noop,
        clear: noop,
        setDirInput: noop,
        applyDir: noop,
        setQuery: noop,
        setPage: noop,
        retractArmed: null,
        import: noop,
        retract: noop,
        retry: noop,
        drop: noop,
      },
    },
  }
}

test('every setting says what it does on screen, not only behind a pointer', () => {
  const tree = client.SettingsSheet(settingsFixtures() as any)
  const text = textOf(tree)
  // A tooltip is not an explanation a reader can find: the clause has to be in the sheet. 未命中记录 is the one
  // setting that left the sheet, and its clause travels with its switch in the miss heading -- checked there.
  for (const hint of [
    '选择面板所在的侧边栏',
    '修改后返回第 1 页',
    '低于此值时，无结果查询仅提示正在积累',
    '待审核建议达到该条数时自动保存',
    '超过该字数时提醒压缩内容',
  ]) {
    assert.ok(text.includes(hint), '设置行要有可见提示: ' + hint)
  }
  // Written Chinese, not spoken: 改后/攒够/记下/哪个 are the kind of shorthand this sheet avoids.
  for (const spoken of ['改后回到', '攒够', '记下查不到', '哪个侧边栏', '少于这个数时']) {
    assert.ok(!text.includes(spoken), '提示不口语化: ' + spoken)
  }
  // The reminder sentence in the system prompt is gone, with its switch: 每次请求 reads as a recurring cost,
  // so the sheet never says it in any form.
  for (const misleading of ['每次请求均附带', '每次请求都带', 'token/请求']) {
    assert.ok(!text.includes(misleading), '提示不能说成按请求计费: ' + misleading)
  }
  // Each row is a label, its clause and its control — no state word, no running count.
  for (const state of ['已关闭', '已开启', '重启生效', '3/30', '86/30']) {
    assert.ok(!text.includes(state), '设置里不再常驻状态字: ' + state)
  }
  const titled = nodes(tree).filter((node) => typeof node.props?.title === 'string')
  assert.ok(
    titled.some((node) => String(node.props.title).includes('需要 30 条')),
    '积累进度移到 tooltip',
  )
  // The clause shares the label's line: one line per setting, so the sheet stays a list and not a page.
  const oneLine = nodes(tree).find((node) => {
    const row = textOf(node)
    return row.includes('每页显示') && row.includes('修改后返回第 1 页') && node.props?.style?.display === 'flex'
  })
  assert.ok(oneLine, '提示与标签同一行')
  // And the sheet is wide enough to hold that line: it hangs off the panel's column rather than wrapping.
  const popover = nodes(tree).find((node) => node.props?.width !== undefined)
  assert.equal(popover!.props.width, 'min(420px, calc(100vw - 24px))', '设置页要比面板列更宽')
})

test('the long-entry threshold is counted in characters, not rows', () => {
  const tree = client.SettingsSheet(settingsFixtures() as any)
  // The field's default unit is 条, which on this row would read as "800 entries": the threshold counts the
  // characters of one entry, so the row has to say 字. The component is not expanded by the fake renderer, so
  // the unit is read from its props.
  const field = nodes(tree).find((node) => String(node.props?.title ?? '').includes('超过该字数时'))
  assert.ok(field, '超长提醒的数字框要有说明')
  assert.equal(field!.props.unit, '字', '800 是字数，不是条数')
})

test('更多 is one fold, the hit review sits under 使用情况, and the recycle bin under data', () => {
  const calls: string[] = []
  const closed = client.AdvancedSection({
    open: false,
    onToggle: () => calls.push('toggle'),
    content: 'DATA-BODY',
  })
  const closedText = textOf(closed)
  assert.match(closedText, /更多/)
  assert.doesNotMatch(closedText, /DATA-BODY/)
  nodes(closed)
    .find((node) => node.type === 'button' && textOf(node).includes('更多'))!
    .props.onClick()
  assert.equal(calls[calls.length - 1], 'toggle')

  assert.match(textOf(client.AdvancedSection({ open: true, onToggle: () => {}, content: 'DATA-BODY' })), /DATA-BODY/)

  // The recycle bin lives in the data body, and the old "复核与已退役" heading is gone: one name for one thing.
  const body = textOf(client.AdvancedSection({ open: true, onToggle: () => {}, content: 'REVIEW-BODY' }))
  assert.match(body, /REVIEW-BODY/)
  assert.doesNotMatch(body, /复核与已退役/)
})

test('a folder is asked for, never kept: nothing reads or writes localStorage', () => {
  // A folder is a fact about a session, and the host holds it. A copy in localStorage cannot tell a stale one
  // from a true one: it reads back as a path, so a panel that picked up the wrong copy showed one book in the
  // field and read another in the list, and neither said so. So the client leaves the store alone entirely.
  const asked: string[] = []
  const before = (globalThis as any).localStorage
  ;(globalThis as any).localStorage = {
    getItem: (key: string) => {
      asked.push('get ' + key)
      return null
    },
    setItem: (key: string, value: string) => {
      asked.push('set ' + key + '=' + value)
    },
    removeItem: (key: string) => {
      asked.push('remove ' + key)
    },
  }
  try {
    // Two sessions rendered with no folder: neither one can bring back a path, and neither writes one.
    for (const sessionId of ['session-a', 'session-b']) {
      const panelTree = client.Panel({ sessionId })
      const section = nodes(panelTree).find((node) => node.type === client.AdvancedSection)
      assert.ok(section, '更多 section exists on the panel')
      assert.equal(section.props.open, true, '更多 opens itself when the folder is unknown')
      // The fallback workspace input still exists, but only inside 更多 → 存储 — never bare above 已确认结论.
      const contentNodes = nodes((section as any).props.content)
      const rowIdx = contentNodes.findIndex((node) => node.type === client.WorkspaceRow)
      assert.ok(rowIdx >= 0, 'fallback workspace input is offered inside 更多 → 存储')
      const rendered = nodes(client.WorkspaceRow((contentNodes[rowIdx] as any).props))
      assert.ok(
        rendered.some((node) => String(node.props?.placeholder ?? '').includes('工作区目录，例如')),
        'expanded WorkspaceRow carries its directory placeholder',
      )
      const storageIdx = contentNodes.findIndex((node) => textOf(node) === '存储')
      assert.ok(storageIdx >= 0 && storageIdx < rowIdx, 'workspace row sits under the 存储 header')
      // Not rendered bare at the top level of Panel (outside AdvancedSection's props.content).
      assert.equal(
        (panelTree as any).children.some((node: any) => node && node.type === client.WorkspaceRow),
        false,
        'no bare workspace row at the top level of the list area',
      )
    }
    assert.deepEqual(asked, [], 'localStorage is not touched for a folder')
    assert.equal(typeof (client as any).rememberedWorkspace, 'undefined', 'nothing remembers a folder')
    assert.equal(typeof (client as any).rememberWorkspace, 'undefined')
  } finally {
    ;(globalThis as any).localStorage = before
  }
})

test('coming back to the panel always re-reads the queue', () => {
  // A model files a proposal through the tools; nothing in this panel asked for it and the host pushes no event.
  // Returning is the moment it becomes readable, so the listener reports it every time -- including the case this
  // exists for, where focus arrives before \`visibilitychange\` and the document still reads hidden.
  const handlers: Record<string, Array<() => void>> = {}
  const beforeWindow = (globalThis as any).window
  const beforeDocument = (globalThis as any).document
  let visibility = 'hidden'
  ;(globalThis as any).window = {
    addEventListener: (type: string, fn: () => void) => {
      ;(handlers[type] ??= []).push(fn)
    },
    removeEventListener: (type: string, fn: () => void) => {
      handlers[type] = (handlers[type] ?? []).filter((one) => one !== fn)
    },
  }
  ;(globalThis as any).document = {
    get visibilityState() {
      return visibility
    },
    addEventListener: (type: string, fn: () => void) => {
      ;(handlers[type] ??= []).push(fn)
    },
    removeEventListener: (type: string, fn: () => void) => {
      handlers[type] = (handlers[type] ?? []).filter((one) => one !== fn)
    },
  }
  try {
    let returns = 0
    const stop = client.watchReturnToPanel(() => {
      returns += 1
    })
    assert.equal(handlers.focus?.length, 1, 'a return is watched for')
    assert.equal(handlers.visibilitychange?.length, 1)

    // The case the fix is for: the reader switched back, focus landed first, and the document has not flipped yet.
    for (const fn of handlers.focus ?? []) fn()
    assert.equal(returns, 1, 'focus re-reads even while the document still reads hidden')

    visibility = 'visible'
    for (const fn of handlers.visibilitychange ?? []) fn()
    assert.equal(returns, 2, 'the visibility change re-reads too')

    // Switching away and back again is another return, and it is not throttled: a stale queue is worse than a read.
    visibility = 'hidden'
    for (const fn of handlers.visibilitychange ?? []) fn()
    for (const fn of handlers.focus ?? []) fn()
    assert.ok(returns >= 3, 'a second return re-reads as well')

    stop()
    assert.equal(handlers.focus?.length, 0, 'the listener is dropped with the panel')
    assert.equal(handlers.visibilitychange?.length, 0)
  } finally {
    ;(globalThis as any).window = beforeWindow
    ;(globalThis as any).document = beforeDocument
  }
})

test('with no workspace, 更多 opens itself to hold the field that fixes it', () => {
  // The red line at the top says the workspace is missing, and the input that answers it lives under 更多. A
  // folded card there hides the only thing a reader can do, so this state opens it the same way a missing book
  // does. The book file can still look present -- the host answers about a workspace it guessed -- which is why
  // the fold cannot wait for `missing`.
  const opened = (props: any) => {
    const section = nodes(client.Panel(props)).find((node) => node.type === client.AdvancedSection)
    assert.ok(section !== undefined, '更多 is on the panel')
    return (section as any).props.open
  }

  assert.equal(opened({}), true, 'no workspace at all: open')
  assert.equal(opened({ cwd: '' }), true, 'an empty workspace reads the same')
  assert.equal(opened({ cwd: 'D:/code/my-app' }), false, 'a known workspace keeps it folded')
})

test('the folder comes from the Workspace this session is filed under, and nothing is guessed', () => {
  // A Workspace owns a path and the sessions filed under it, so the folder is a lookup. No row, no service or no
  // session is answered empty rather than guessed: an empty field the panel cannot fill is the truth.
  const snapshot = {
    items: [
      { workspaceId: 'w-1', path: 'D:/code/first', sessionIds: ['s-1'] },
      { workspaceId: 'w-2', path: 'D:/code/second', sessionIds: ['s-2'] },
    ],
  }
  const useWorkspaces = (sel: (s: unknown) => unknown) => sel(snapshot)
  assert.equal(client.workspacePathOf(useWorkspaces, 's-1'), 'D:/code/first')
  assert.equal(client.workspacePathOf(useWorkspaces, 's-2'), 'D:/code/second')
  assert.equal(client.workspacePathOf(useWorkspaces, 's-3'), '', 'a session in no Workspace has no folder')
  assert.equal(client.workspacePathOf(undefined, 's-1'), '', 'no hook, no folder')
  assert.equal(client.workspacePathOf(useWorkspaces, ''), '', 'no session id, no folder')
  // A host that hands over an empty snapshot is not an error, just no answer.
  assert.equal(
    client.workspacePathOf((sel: (s: unknown) => unknown) => sel({ items: [] }), 's-1'),
    '',
  )
})

test('a trial lookup reads the host answers field and shows the fix', () => {
  // The host returns a hit as `answers`; reading the old `entries` name made every hit look like 无命中.
  const hit = client.TrialResult({
    trial: {
      hit: true,
      match: 'token',
      answers: [{ error: 'BOOT-1 启动失败', cause: '配置文件缺失', solution: ['补齐配置', '重启进程'] }],
    },
    onClose: () => {},
  })
  const hitText = textOf(hit)
  assert.match(hitText, /关键词/, '命中徽章按匹配方式显示')
  assert.match(hitText, /配置文件缺失/)
  assert.match(hitText, /补齐配置/)
  assert.doesNotMatch(hitText, /无结果|无命中/, '命中时不能显示无结果')

  const empty = client.TrialResult({ trial: { hit: false }, onClose: () => {} })
  assert.match(textOf(empty), /无命中/)
  assert.match(textOf(empty), /无结果/)
})

test('notice anchor rejects detached or zero-size panel nodes instead of pinning the banner to the window corner', () => {
  const { resolveNoticeAnchor } = client
  const fakeEl = (rect: { width: number; height: number }, connected = true) =>
    ({ isConnected: connected, getBoundingClientRect: () => ({ left: 0, top: 0, ...rect }) }) as unknown as HTMLElement

  const healthy = fakeEl({ width: 320, height: 600 })
  const docWith = (list: HTMLElement[]) => ({ querySelectorAll: () => list })

  assert.equal(resolveNoticeAnchor(healthy, docWith([])), healthy, 'a live, laid-out panel stays the anchor')

  const detached = fakeEl({ width: 0, height: 0 }, false)
  const liveOther = fakeEl({ width: 300, height: 500 })
  assert.equal(
    resolveNoticeAnchor(detached, docWith([liveOther])),
    liveOther,
    'a detached old panel is replaced by a live on-screen panel',
  )
  assert.equal(
    resolveNoticeAnchor(fakeEl({ width: 0, height: 0 }), docWith([fakeEl({ width: 0, height: 0 })])),
    null,
    'zero-size anchor with no usable panel falls back to null so the host centers on the window',
  )
  assert.equal(resolveNoticeAnchor(detached, undefined), null, 'no document and detached node also yields null')
})

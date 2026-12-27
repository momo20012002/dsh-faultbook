/**
 * Independent acceptance for the two-level 高级 fold (task-27): inline data/shared/review, one open slot,
 * and the miss pagination/two-step clear that must not regress.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApi } from '../src/api.ts'
import { makeFaultbookPropose } from '../src/tools/propose.ts'
import { recordMiss } from '../src/db/miss.ts'
import { closeStores, storeFor } from '../src/book/store.ts'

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

function nodes(node: unknown, out: Element[] = []): Element[] {
  if (Array.isArray(node)) {
    for (const child of node) nodes(child, out)
    return out
  }
  if (node !== null && typeof node === 'object') {
    out.push(node as Element)
    if (Array.isArray((node as Element).children)) nodes((node as Element).children, out)
  }
  return out
}

let client: Record<string, any>
let bundleCode = ''

function loadClient(react: Record<string, any>): Record<string, any> {
  const module = { exports: {} as Record<string, any> }
  const requireShim = (name: string): unknown => {
    if (name === 'react') return react
    throw new Error('unexpected require in the client bundle: ' + name)
  }
  new Function('require', 'module', 'exports', bundleCode)(requireShim, module, module.exports)
  return module.exports
}

before(async () => {
  ;(globalThis as any).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  const esbuild = await import('esbuild')
  const built = await esbuild.build({
    stdin: {
      contents:
        "export * from './src/client/panel.ts'\nexport * from './src/client/panel-runtime.ts'\n" +
        "export * from './src/client/panel-shared.ts'\nexport * from './src/client/entry-views.ts'\nexport * from './src/client/entry-table.ts'\n" +
        "export * from './src/client/components.ts'\nexport * from './src/client/controls.ts'\n" +
        "export * from './src/client/features/masthead.ts'\n" +
        "export * from './src/client/features/advanced-section.ts'\n" +
        "export * from './src/client/features/miss-section.ts'\n" +
        "export * from './src/client/features/settings-sheet.ts'\nexport * from './src/client/features/db-path-section.ts'\n" +
        "export * from './src/client/features/settings.ts'\n" +
        "export * from './src/client/features/version-section.ts'\n" +
        "export * from './src/client/notice.ts'\n" +
        "export * from './src/client/features/retired-section.ts'\n" +
        "export * from './src/client/features/retired.ts'\n" +
        "export * from './src/client/features/list-body.ts'\n" +
        "export * from './src/client/pending.ts'\nexport * from './src/client/pending-model.ts'\n",
      resolveDir: process.cwd(),
      sourcefile: 'two-level-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react'],
    logLevel: 'silent',
  })
  bundleCode = built.outputFiles[0].text
  client = loadClient(fakeReact)
})

function statefulHooks(): { render: () => any; client: Record<string, any> } {
  const slots: any[] = []
  let hook = 0
  const stateful = {
    ...fakeReact,
    useState: (initial: unknown) => {
      const at = hook++
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      const set = (next: unknown) => {
        slots[at] = typeof next === 'function' ? (next as (old: unknown) => unknown)(slots[at]) : next
      }
      return [slots[at], set]
    },
    useRef: (initial: unknown) => {
      const at = hook++
      if (!(at in slots)) slots[at] = { current: initial }
      return slots[at]
    },
    useCallback: (callback: unknown) => callback,
  }
  const c = loadClient(stateful)
  return { client: c, render: () => ((hook = 0), c.Panel({})) }
}

const missesFixture = [
  { key: 'a', asked: '问法 A', count: 2, lastAt: 1 },
  { key: 'b', asked: '问法 B', count: 1, lastAt: 2 },
]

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
    longEntry: { chars: 800 },
    warmup: { minEntries: 30, have: 3, need: 30, labels: [] },
    dbPathInput: '.dsh-faultbook/faultbook.db',
    browseState: null,
    workspace: '/w',
    backup: null,
    backupOpen: false,
    restorePick: '',
    shared: {
      on: false,
      total: 0,
      all: 0,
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

function fakeFetch(
  total = 25,
  options: {
    branch?: string
    changed?: boolean
    versions?: unknown[]
    suggested?: string
    retired?: unknown[]
  } = {},
) {
  const urls: string[] = []
  const bodies: Record<string, unknown>[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(input)
    urls.push(url)
    try {
      bodies.push(JSON.parse(String(init?.body ?? '{}')))
    } catch {
      bodies.push({})
    }
    let value: Record<string, unknown> = {
      rows: [],
      total,
      missLog: true,
    }
    if (/history\.snap/.test(url)) {
      // A book with nothing new answers changed:false, which the panel reports as "no commit was made".
      value = options.changed === false ? { ok: true, changed: false } : { ok: true, changed: true, commit: 'abc1234' }
    } else if (/history\.restore/.test(url)) {
      value = { ok: true, rev: 'a3f9c21', rows: 120 }
    } else if (/history\.log/.test(url)) {
      // An explicit empty string means a detached HEAD, which is different from "git could not answer".
      value =
        options.branch === undefined
          ? { versions: options.versions ?? [] }
          : { versions: options.versions ?? [], branch: options.branch }
    } else if (/history\.suggest/.test(url)) {
      // The summary and the commit switch come from this one answer, the same way the host computes both.
      value = { note: options.suggested ?? '', changed: options.changed !== false }
    } else if (/entries\.retired\.purge/.test(url)) {
      value = { purged: true, hits: 1 }
    } else if (/entries\.retired\.restore/.test(url)) {
      value = { restored: true }
    } else if (/entries\.retired/.test(url)) {
      value = { rows: options.retired ?? [], total: (options.retired ?? []).length }
    }
    return new Response(JSON.stringify({ ok: true, value }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return { urls, bodies, restore: () => (globalThis.fetch = original) }
}

test('the panel has one masthead, the data section and the miss strip; no secondary sheets', () => {
  // A known folder, because the fold opens itself when the panel has no workspace: that state is covered where it
  // belongs, and this test is about the ordinary shape of the panel.
  const tree = client.Panel({ cwd: 'D:/code/my-app' })
  const els = nodes(tree)
  assert.equal(els.filter((el) => el.type === client.Masthead).length, 1)
  assert.equal(els.filter((el) => el.type === client.AdvancedSection).length, 1)
  assert.equal(els.filter((el) => el.type === client.MissSection).length, 1)
  const advanced = els.find((el) => el.type === client.AdvancedSection)!
  assert.equal(advanced.props.open, false, 'the data section starts folded')
  assert.equal(advanced.props.items, undefined, 'the review row is no longer part of it')
  assert.doesNotMatch(textOf(tree), /高级/, 'the wrapper heading is gone from the panel')
  // 更多 closes the panel, and the old 使用情况 fold is gone with its counters.
  assert.doesNotMatch(textOf(tree), /使用情况/)
  const dataIndex = els.findIndex((el) => el.type === client.AdvancedSection)
  assert.ok(dataIndex > 0, '更多 is the last block')
})

test('the recycle bin arms a permanent delete, and only the second press sends it', async () => {
  const calls: string[] = []
  const bodies: Record<string, unknown>[] = []
  let rows = [{ id: 7, error: 'RE-7 要删的', cause: '原因', tags: 'app', retiredAt: 1793455713000, hasChild: false }]
  const call = async (method: string, body?: Record<string, unknown>) => {
    calls.push(method)
    bodies.push(body ?? {})
    if (method === 'entries.retired') return { rows, total: rows.length }
    if (method === 'entries.retired.purge') {
      rows = []
      return { purged: true, hits: 1 }
    }
    return {}
  }

  // A deferred-effect shim: the hook's load runs when flush() says so, which is what a real mount does.
  const slots: unknown[] = []
  let hook = 0
  let effects: (() => unknown)[] = []
  const shim = {
    ...fakeReact,
    useState: (initial: unknown) => {
      const at = hook++
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      const set = (next: unknown) => {
        slots[at] = typeof next === 'function' ? (next as (old: unknown) => unknown)(slots[at]) : next
      }
      return [slots[at], set]
    },
    useRef: (initial: unknown) => {
      const at = hook++
      if (!(at in slots)) slots[at] = { current: initial }
      return slots[at]
    },
    useEffect: (fn: () => unknown) => {
      effects.push(fn)
    },
  }
  const c = loadClient(shim)
  let purged = 0
  const render = () => {
    hook = 0
    effects = []
    return c.useRetired(true, call, undefined, (id: number) => (purged = id))
  }
  const flush = async () => {
    const pending = effects
    effects = []
    for (const fn of pending) fn()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  render()
  await flush()
  let state = render()
  assert.deepEqual(
    state.rows.map((row: { id: number }) => row.id),
    [7],
    'the recycle bin loaded its row',
  )
  assert.equal(state.total, 1)

  state.purge(7)
  state = render()
  assert.equal(state.armed, 7, 'the first press only arms the row')
  assert.equal(state.purging, 0)
  assert.equal(calls.filter((name) => name === 'entries.retired.purge').length, 0, 'and sends nothing')

  state.purge(7)
  state = render()
  await new Promise((resolve) => setTimeout(resolve, 0))
  state = render()
  await new Promise((resolve) => setTimeout(resolve, 0))
  state = render()
  const purgeBodies = bodies.filter((_, index) => calls[index] === 'entries.retired.purge')
  assert.equal(purgeBodies.length, 1, 'the second press deletes')
  assert.equal(purgeBodies[0].id, 7, 'and it names the row')
  assert.equal(state.armed, 0, 'the confirmation is spent')
  assert.equal(state.total, 0, 'the list reloaded one row shorter')
  assert.equal(purged, 7, 'the owner is told, so the fault list and its counters can be re-read')
})

test('the masthead is only 故障手册 / 刷新 / gear', () => {
  const tree = client.Masthead({
    refreshing: false,
    onRefresh: () => {},
    settingsOpen: false,
    onToggleSettings: () => {},
    gearRef: { current: null },
  })
  assert.match(textOf(tree), /故障手册/)
  assert.match(textOf(tree), /刷新/)
  assert.doesNotMatch(textOf(tree), /⋯|更多/)
  assert.ok(nodes(tree).some((el) => el.props?.['aria-label'] === '设置'))
})

test('更多 is its own fold, the hit review sits in 使用情况, the recycle bin in the data body', () => {
  const calls: string[] = []
  const folded = client.AdvancedSection({ open: false, onToggle: () => calls.push('toggle'), content: 'BODY-MARK' })
  assert.doesNotMatch(textOf(folded), /高级/)
  assert.match(textOf(folded), /更多/)
  assert.doesNotMatch(textOf(folded), /回收站/, 'the recycle bin is part of the data body, so it folds with it')
  assert.doesNotMatch(textOf(folded), /BODY-MARK/)

  nodes(folded)
    .find((el) => textOf(el).includes('更多') && typeof el.props?.onClick === 'function')!
    .props.onClick()
  assert.equal(calls.at(-1), 'toggle')

  const open = textOf(client.AdvancedSection({ open: true, onToggle: () => {}, content: 'BODY-MARK' }))
  assert.match(open, /BODY-MARK/)
})

test('the field starts empty, 生成 fills it from the measurement, and Esc clears it', async () => {
  const fetcher = fakeFetch(25, { suggested: '新增 2 条' })
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    const block = (tree: unknown) => nodes(advanced(tree).props.content).find((el) => el.type === c.VersionSection)!
    const snapBodies = () => fetcher.bodies.filter((_, index) => /history\.snap/.test(fetcher.urls[index]))
    let tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    assert.equal(block(tree).props.note, '', 'the field starts empty: the measurement is not forced into it')
    assert.equal(block(tree).props.suggested, '新增 2 条', 'but the measurement is there for 生成')
    assert.equal(block(tree).props.changed, true, 'and the book has something to commit')

    // 生成 fills the field; what lands is editable, and Ctrl+Enter is the keyboard path to commit.
    const generate = nodes(c.VersionSection(block(tree).props)).find(
      (el) => el.type === 'button' && textOf(el) === '生成',
    )!
    generate.props.onClick()
    tree = render()
    assert.equal(block(tree).props.note, '新增 2 条', '生成 fills the field with the measured sentence')
    block(tree).props.onNote('  合并后整理 ')
    tree = render()
    assert.equal(block(tree).props.note, '  合并后整理 ')
    const field = nodes(c.VersionSection(block(tree).props)).find((el) => el.type === 'input')!
    field.props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 20))
    tree = render()
    assert.equal(snapBodies().at(-1)?.note, '合并后整理', 'the note is trimmed and travels with the command')
    assert.equal(c.notices.hooks.notice.getSnapshot()?.text, '已提交 abc1234')
    assert.equal(block(tree).props.note, '', 'a finished commit leaves the field empty again')

    // Esc empties the field; nothing is written for it.
    const before = snapBodies().length
    block(tree).props.onNote('要清掉的一句')
    tree = render()
    const clearField = nodes(c.VersionSection(block(tree).props)).find((el) => el.type === 'input')!
    clearField.props.onKeyDown({ key: 'Escape', preventDefault: () => {} })
    tree = render()
    assert.equal(block(tree).props.note, '', 'Esc empties what was typed')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(snapBodies().length, before, 'and writes nothing')

    // An empty note cannot be sent, by button or by shortcut.
    block(tree).props.onCommit()
    const emptyField = nodes(c.VersionSection(block(tree).props)).find((el) => el.type === 'input')!
    emptyField.props.onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(snapBodies().length, before, 'an empty note never reaches the host')
  } finally {
    fetcher.restore()
  }
})

test('a book with nothing new cannot be committed, and sends nothing', async () => {
  const fetcher = fakeFetch(25, { changed: false, suggested: '' })
  try {
    const { client: c, render } = statefulHooks()
    let tree = render()
    nodes(tree)
      .find((el) => el.type === c.AdvancedSection)!
      .props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    const block = nodes(nodes(tree).find((el) => el.type === c.AdvancedSection)!.props.content).find(
      (el) => el.type === c.VersionSection,
    )!
    assert.equal(block.props.changed, false, 'the same diff the summary uses says there is nothing to commit')
    const rendered = c.VersionSection(block.props)
    const button = nodes(rendered).find((el) => el.type === 'button' && textOf(el) === '提交')!
    assert.equal(button.props.disabled, true, 'the action is disabled, not a request that comes back empty')
    assert.equal(button.props.title, '手册与上次提交相同')
    assert.doesNotMatch(textOf(rendered), /没有改动|不需要提交/, 'the reason lives in the tooltip, not below it')
    const before = fetcher.urls.filter((url) => /history\.snap/.test(url)).length
    block.props.onCommit()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(fetcher.urls.filter((url) => /history\.snap/.test(url)).length, before, 'nothing is sent at all')
    assert.notEqual(c.notices.hooks.notice.getSnapshot()?.text, '没有改动，未生成提交', 'and no toast reports a commit')
  } finally {
    fetcher.restore()
  }
})
test('a refresh never puts the measurement into the field, and never touches a typed note', async () => {
  const fetcher = fakeFetch(25, { suggested: '新增 3 条，修改 2 条' })
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    const block = (tree: unknown) => nodes(advanced(tree).props.content).find((el) => el.type === c.VersionSection)!
    let tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    assert.equal(block(tree).props.note, '', 'the measurement stays out of the field')
    assert.equal(block(tree).props.suggested, '新增 3 条，修改 2 条')

    block(tree).props.onNote('我自己写的')
    tree = render()
    assert.equal(block(tree).props.note, '我自己写的')

    // Opening the data section again re-reads the history and the measurement, exactly like a refresh.
    advanced(tree).props.onToggle()
    tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    assert.equal(block(tree).props.note, '我自己写的', 'a typed note is the reader’s, not a default')
    assert.equal(block(tree).props.suggested, '新增 3 条，修改 2 条', 'the measurement itself is refreshed')
  } finally {
    fetcher.restore()
  }
})

test('picking a commit opens its detail box, and the confirm there is what restores', async () => {
  const fetcher = fakeFetch(25, { versions: [{ rev: 'a3f9c21', at: 1793455713000, note: '合并后整理' }] })
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    const block = (tree: unknown) => nodes(advanced(tree).props.content).find((el) => el.type === c.VersionSection)!
    let tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    assert.equal(block(tree).props.versions.length, 1, 'the history was read')
    assert.equal(block(tree).props.open, false, 'the history starts folded')
    block(tree).props.onToggle()
    tree = render()
    assert.equal(block(tree).props.open, true)

    const row = () => nodes(c.VersionSection(block(tree).props)).find((el) => el.props?.role === 'option')!
    assert.equal(row().props['aria-selected'], false, 'nothing is picked yet')
    row().props.onClick()
    tree = render()
    assert.equal(block(tree).props.selectedRev, 'a3f9c21', 'the click picks the commit')
    assert.equal(block(tree).props.restorePick, '', 'and arms nothing')
    assert.equal(
      fetcher.urls.some((url) => /history\.restore/.test(url)),
      false,
      'nothing is written yet',
    )

    // The detail box carries the only button: 回退 asks for the second click, and that one writes.
    const opened = () => c.VersionSection(block(tree).props)
    const label = (button: Element) =>
      nodes(button)
        .filter((el) => el.props?.style?.gridArea === '1 / 1' && el.props.style.visibility === 'visible')
        .map(textOf)
        .join('')
    const first = nodes(opened()).find((el) => el.type === 'button' && label(el) === '回退')!
    assert.ok(first, 'the detail box carries the button')
    first.props.onClick()
    tree = render()
    assert.equal(block(tree).props.restorePick, 'a3f9c21', 'the first press only arms')
    assert.equal(
      fetcher.urls.some((url) => /history\.restore/.test(url)),
      false,
      'still nothing is written',
    )
    const confirm = nodes(c.VersionSection(block(tree).props)).find(
      (el) => el.type === 'button' && label(el) === '确认回退',
    )!
    assert.ok(confirm, 'the second press wears the confirm label')
    confirm.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const at = fetcher.urls.findIndex((url) => /history\.restore/.test(url))
    assert.ok(at >= 0, 'the second click restores through the host')
    assert.equal(fetcher.bodies[at].rev, 'a3f9c21')
  } finally {
    fetcher.restore()
  }
})

test('picking another commit clears a pending confirmation', async () => {
  const fetcher = fakeFetch(25, {
    versions: [
      { rev: 'a3f9c21', at: 1793455713000, note: '合并后整理' },
      { rev: 'b1c2d3e', at: 1793455714000, note: '另一条' },
    ],
  })
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    const block = (tree: unknown) => nodes(advanced(tree).props.content).find((el) => el.type === c.VersionSection)!
    let tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    await new Promise((resolve) => setTimeout(resolve, 0))
    tree = render()
    block(tree).props.onToggle()
    tree = render()
    assert.equal(block(tree).props.open, true)

    // Two rows; pick the first, arm its restore, then pick the second.
    const rows = nodes(c.VersionSection(block(tree).props)).filter((el) => el.props?.role === 'option')
    assert.equal(rows.length, 2)
    const label = (button: Element) =>
      nodes(button)
        .filter((el) => el.props?.style?.gridArea === '1 / 1' && el.props.style.visibility === 'visible')
        .map(textOf)
        .join('')
    rows[0].props.onClick()
    tree = render()
    const button = nodes(c.VersionSection(block(tree).props)).find(
      (el) => el.type === 'button' && label(el) === '回退',
    )!
    button.props.onClick()
    tree = render()
    assert.equal(block(tree).props.restorePick, 'a3f9c21', 'the first row is armed')
    const second = nodes(c.VersionSection(block(tree).props)).filter((el) => el.props?.role === 'option')[1]
    second.props.onClick()
    tree = render()
    assert.equal(block(tree).props.selectedRev, 'b1c2d3e', 'the second row is picked')
    assert.equal(block(tree).props.restorePick, '', 'and the old confirmation went with the old pick')
  } finally {
    fetcher.restore()
  }
})

test('the 改动 header names the branch it reads, and says so when HEAD is detached', async () => {
  const headerOf = async (options: { branch?: string }) => {
    const fetcher = fakeFetch(25, options)
    try {
      const { client: c, render } = statefulHooks()
      let tree = render()
      nodes(tree)
        .find((el) => el.type === c.AdvancedSection)!
        .props.onToggle()
      tree = render()
      await new Promise((resolve) => setTimeout(resolve, 0))
      tree = render()
      const body = nodes(tree).find((el) => el.type === c.AdvancedSection)!.props.content
      const block = nodes(body).find((el) => el.type === c.VersionSection)!
      const rendered = c.VersionSection(block.props)
      return {
        c,
        branch: nodes(rendered).find((el) => String(el.props?.title ?? '').startsWith('面板只显示当前分支')),
        text: textOf(rendered),
        hasBlock: nodes(body).some((el) => el.type === c.VersionSection),
      }
    } finally {
      fetcher.restore()
    }
  }

  const named = await headerOf({ branch: 'fix/notes' })
  assert.ok(named.branch, 'the header names the line the list below belongs to')
  assert.equal(textOf(named.branch), 'fix/notes')

  const detached = await headerOf({ branch: '' })
  assert.ok(detached.branch, 'a detached HEAD still names its state')
  assert.equal(textOf(detached.branch), '未在分支上', 'and never leaves the header blank')

  const unknown = await headerOf({})
  assert.equal(unknown.branch, undefined, 'git could not answer: no branch, and no separator')
  assert.equal(unknown.hasBlock, true, 'the block still renders')
  assert.match(unknown.text, /提交/)
})
test('opening a section mounts the inline body, loads it, and never mounts the old sheets', async () => {
  const fetcher = fakeFetch(25)
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    let tree = render()
    advanced(tree).props.onToggle()
    tree = render()
    assert.equal(advanced(tree).props.open, true)
    const dataBody = advanced(tree).props.content
    const versions = nodes(dataBody).find((el) => el.type === c.VersionSection)!
    assert.ok(versions, 'the version block sits in the data card')
    assert.equal(typeof versions.props.onToggle, 'function', 'its fold is wired')
    assert.equal(typeof versions.props.onRestore, 'function', 'and its rows can restore')
    // Three blocks share one shape: a header, one sentence saying what the block is for, then its rows.
    // The block is a component, so its own text is read by calling it, the same way the panel does.
    const versionBlock = nodes(dataBody).find((el) => el.type === c.VersionSection)!
    const field = nodes(c.VersionSection(versionBlock.props)).find((el) => el.type === 'input')!
    assert.equal(field.props.title, '提交说明', 'the field is named on the control, not by a label line')
    assert.doesNotMatch(textOf(c.VersionSection(versionBlock.props)), /提交说明/, 'no separate label line')
    // The file block carries no sentence: it would only repeat the three rows' own actions.
    assert.doesNotMatch(textOf(dataBody), /换库文件位置/)
    assert.match(textOf(dataBody), /存储/, 'the file block is named for what it operates on')
    assert.ok(
      nodes(dataBody).some((el) => el.type === c.VersionSection),
      'the 提交 block brings its own header and commit field',
    )
    const path = nodes(dataBody).find((el) => el.type === c.DbPathSection)!
    assert.equal(typeof path.props.onOpenFolder, 'function', 'the folder action lives with the path')
    assert.equal(typeof path.props.onMergePick, 'function', 'another book can be imported from the advanced block')
    assert.equal(typeof path.props.onMergeInput, 'function', 'the import path is typed into a field')
    assert.equal(typeof path.props.onMergeApply, 'function', 'and read when 应用 is pressed')
    // This test shell is a browser tab: it has no desktop bridge, so the import picker marks itself absent and
    // the panel keeps the one fallback a tab really has — typing the path.
    assert.equal(path.props.canPickFile, false, 'no file dialog without the desktop bridge')
    assert.equal(typeof path.props.onDesktopOnly, 'function', 'the import button can say what it needs')
    // The recycle bin stands even while it is empty: a reader who has never withdrawn a row would otherwise
    // never learn that a withdrawal can be taken back, and that sentence lives in this block. The section is a
    // component the recorder does not expand, so its own empty state is read from the component.
    const bin = nodes(dataBody).find((el) => el.type === c.RetiredSection)
    assert.ok(bin, 'the recycle bin is a standing block')
    assert.match(
      textOf(c.RetiredSection(bin!.props)),
      /已撤回的条目保留在此处/,
      '空的时候它介绍自己做什么，而不是只说没有',
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(fetcher.urls.some((url) => /history\.log/.test(url)))
    // The panel no longer asks for the counters at all, so a host that still serves them is never read.
    assert.equal(
      fetcher.urls.some((url) => /entries\.stats/.test(url)),
      false,
    )
  } finally {
    fetcher.restore()
  }
})

test('the data blocks are one card each, and an empty bin leaves two', () => {
  const cardsOf = (content: unknown) =>
    nodes(content).filter((el) => el.props?.style?.borderRadius === 8 && el.props.style?.background !== undefined)
  const hairlinesOf = (content: unknown) =>
    nodes(content).filter(
      (el) => el.props?.style?.height === 1 && String(el.props.style.background).includes('127,127,127'),
    )

  const fetcher = fakeFetch(25)
  try {
    const { client: c, render } = statefulHooks()
    let tree = render()
    nodes(tree)
      .find((el) => el.type === c.AdvancedSection)!
      .props.onToggle()
    tree = render()
    const content = nodes(tree).find((el) => el.type === c.AdvancedSection)!.props.content
    const cards = cardsOf(content)
    // Three blocks, three cards, in the order a reader comes to them: the block they act in, the file it acts
    // on, and what has left the book.
    assert.equal(cards.length, 3, 'one card per rendered block')
    assert.ok(
      nodes(cards[0]).some((el) => el.type === c.VersionSection),
      'the commit block leads: it is the one with an action in it',
    )
    assert.match(textOf(cards[1]), /存储/, 'the file block comes after it')
    assert.match(textOf(cards[2]), /回收站/, 'the recycle bin has its own card, empty or not, and comes last')
    assert.equal(hairlinesOf(content).length, 0, 'the hairlines between blocks are gone')
  } finally {
    fetcher.restore()
  }
})

test('settings keeps preferences only; the data surfaces all live in 更多', () => {
  const settings = client.SettingsSheet(settingsFixtures() as any)
  const els = nodes(settings)
  assert.equal(els.filter((el) => el.type === client.DbPathSection).length, 0, 'the table path moved to 更多')
  assert.equal(els.filter((el) => el.type === client.VersionSection).length, 0)
  assert.doesNotMatch(textOf(settings), /提交|提交历史|打开文件夹|故障表路径/)
})

test('danger confirmations reset when switching items, and the miss strip reads once', async () => {
  const fetcher = fakeFetch(25)
  try {
    const { client: c, render } = statefulHooks()
    const advanced = (tree: unknown) => nodes(tree).find((el) => el.type === c.AdvancedSection)!
    const miss = (tree: unknown) => nodes(tree).find((el) => el.type === c.MissSection)!
    const listBody = (tree: unknown) => nodes(tree).find((el) => el.type === c.ListBody)!
    let tree = render()
    // The unanswered questions lead, the waiting list follows: a question with no answer is what the reader is
    // stuck on, and the waiting rows are where it ends up once someone writes the fix.
    const order = nodes(tree)
    const missAt = order.findIndex((el) => el.type === c.MissSection)
    const pendingAt = order.findIndex((el) => el.type === c.Pending)
    assert.ok(missAt >= 0 && pendingAt >= 0, '两个区块都在')
    assert.ok(missAt < pendingAt, '无结果查询排在待审核建议之前')
    miss(tree).props.onClear()
    tree = render()
    assert.equal(miss(tree).props.confirmClear, true)
    advanced(tree).props.onToggle()
    tree = render()
    assert.equal(miss(tree).props.confirmClear, false, 'opening another section cancels the miss clear')
    // The expanded row has no retire confirmation of its own any more: retiring is a bulk action.
    assert.equal(listBody(tree).props.onRetire, undefined, '行内不再挂取消确认')
    assert.equal(listBody(tree).props.retireArmed, undefined)

    // The miss list shares the fault list's pager: same component, same page size, numbered rows.
    assert.equal(typeof miss(tree).props.onPage, 'function', '无结果查询与已确认结论同一套分页')
    assert.equal(miss(tree).props.perPage, 8)
    assert.equal(miss(tree).props.onMore, undefined, '旧的「展开其余」已移除')
  } finally {
    fetcher.restore()
  }
})

test('the miss strip pages like the fault list instead of linking the rest', () => {
  const pages: number[] = []
  const tree = client.MissSection({
    misses: missesFixture.slice(0, 8),
    total: 12,
    open: true,
    confirmClear: false,
    page: 0,
    perPage: 8,
    pages: 2,
    onToggle: () => {},
    onPage: (value: number) => pages.push(value),
    onClear: () => {},
    onEdit: () => {},
    onDelete: () => {},
  })
  const text = textOf(tree)
  assert.match(text, /无结果查询/)
  assert.doesNotMatch(text, /加载更多/)
  const pager = nodes(tree).find((el) => el.type === client.Pager)
  assert.ok(pager, '复用已确认结论的分页器')
  assert.equal(pager.props.perPage === undefined ? 8 : pager.props.perPage, 8)
  pager.props.onChange(1)
  assert.deepEqual(pages, [1])
  assert.doesNotMatch(text, /还有 10 条/)
  assert.equal(
    nodes(tree).some((el) => el.props?.style?.maxHeight === 320),
    false,
    '不要面板内滚动条',
  )
})

test('entries.misses honours offset and limit boundaries', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-miss-api-'))
  try {
    const exec = { agent: { session: { header: { cwd: workspace } } } }
    const db = storeFor(exec)
    for (let i = 0; i < 25; i += 1) recordMiss(db, '问法 ' + i, 1000 + i)
    closeStores()
    const api = createApi()
    const read = async (offset: number, limit: number) =>
      (await api['entries.misses']({ workspace, offset, limit }, undefined)) as {
        rows: { asked: string }[]
        total: number
      }
    assert.equal((await read(0, 10)).rows.length, 10)
    assert.equal((await read(10, 10)).rows.length, 10)
    assert.equal((await read(20, 10)).rows.length, 5)
    assert.equal((await read(99999, 10)).rows.length, 0)
    assert.equal((await read(99999, 10)).total, 25)
    assert.equal((await read(0, 0)).rows.length, 20)
    assert.equal((await read(0, -1)).rows.length, 1)
  } finally {
    closeStores()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('entries.confirm writes a whole waiting batch, increments included', async () => {
  // The panel's 保存 sends exactly this call: the ids the waiting list showed, in one request, one transaction.
  // Nothing tested that call, so a second BEGIN inside it -- opened by the increment's own accept -- rolled the
  // batch back and the button looked dead. The list and the write are now tested against each other.
  const workspace = mkdtempSync(join(tmpdir(), 'faultbook-confirm-api-'))
  try {
    const exec = { agent: { session: { header: { cwd: workspace } } } }
    const db = storeFor(exec)
    const save = createApi()
    const propose = makeFaultbookPropose()
    const add = async (error: string, solution: string[]) =>
      (await save['entries.add']({ workspace, error, cause: '根因', solution, tags: ['app'] }, exec)) as {
        id: number
      }
    // Both waiting rows are filed the one way a model files them: propose. `entries.add` is the person's own
    // path and writes straight to the fault list.
    await propose.execute(
      { entries: [{ error: 'CONFIRM-BATCH plain proposal', cause: '根因', solution: ['第一步'], tags: ['app'] }] },
      exec,
    )
    const answered = await add('CONFIRM-BATCH answered fault', ['原步骤'])
    await save['entries.confirm']({ workspace, ids: [answered.id] }, exec)
    // The increment arrives the way a model files one: propose, with a step the answer does not carry yet.
    await propose.execute(
      {
        entries: [
          {
            error: 'CONFIRM-BATCH answered fault',
            cause: '根因',
            solution: ['原步骤', '模型补的一步'],
            tags: ['app'],
          },
        ],
      },
      exec,
    )

    const listed = (await save['entries.list']({ workspace, state: 0, page: 0, pageSize: 100 }, exec)) as {
      entries: { id: number }[]
      total: number
    }
    assert.equal(listed.total, 2, '两条都挂在待确认上')
    const result = (await save['entries.confirm']({ workspace, ids: listed.entries.map((r) => r.id) }, exec)) as {
      confirmed: number[]
      skipped: number[]
    }
    assert.deepEqual(result.skipped, [], '一条都没有被跳过')
    assert.equal(result.confirmed.length, 2, '两条都写进去了')
    assert.equal(
      ((await save['entries.list']({ workspace, state: 0, page: 0, pageSize: 100 }, exec)) as { total: number }).total,
      0,
      '待确认清空',
    )
    const kept = db.prepare('SELECT solution FROM faults WHERE id = ?').get(answered.id) as { solution: string }
    assert.deepEqual(JSON.parse(kept.solution), ['原步骤', '模型补的一步'], '增量并进了解决方案')
    assert.equal(
      (db.prepare('SELECT count(*) AS n FROM faults WHERE parent_id = ?').get(answered.id) as { n: number }).n,
      0,
      '子行删除',
    )
  } finally {
    closeStores()
    rmSync(workspace, { recursive: true, force: true })
  }
})

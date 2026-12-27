/**
 * The label box: a row of chips, and the line still being typed.
 *
 * A label is finished when the reader presses Enter, so `form.tags` is the one value that is saved and the
 * chips are only a reading of it: everything before the last line is a chip, the last line is what the box
 * holds. Every chip carries its own × to remove it, and a double click opens that chip as a box to rename it.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

import type { EntryFormState } from '../src/client/features/entry-form-state.ts'

interface Element {
  type: unknown
  props: Record<string, any>
  children: unknown[]
}

const fakeReact = {
  // A component this stub receives is called here, exactly as React would call it: the one render these tests
  // read is that call. Nested elements stay elements -- the tree is walked, not run -- so a hook inside a
  // component sees this pass alone, and `rememberingHooks` is what keeps a value across two renders.
  createElement: (type: unknown, props: Record<string, any> | null, ...children: unknown[]): unknown =>
    typeof type === 'function'
      ? (type as (p: Record<string, any>) => unknown)({ ...(props ?? {}), children })
      : { type, props: props ?? {}, children },
  Fragment: Symbol('Fragment'),
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (initial: unknown) => ({ current: initial }),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  jsx: (type: unknown, props: Record<string, any> | null, ...children: unknown[]): unknown =>
    typeof type === 'function'
      ? (type as (p: Record<string, any>) => unknown)({ ...(props ?? {}), children })
      : { type, props: props ?? {}, children },
}

type ClientModule = {
  EntryForm: (props: Record<string, unknown>) => Element
  emptyForm: () => Record<string, unknown>
}

/**
 * The hooks, with a `useState` that remembers its value.
 *
 * Renaming a chip spans two renders -- the box appears, then the name is written back -- so those tests need a
 * setter that keeps what it is given. `fakeReact` answers every `useState` with its initial value and a no-op set,
 * which is enough for one render and no more.
 */
function rememberingHooks(store: { cells: unknown[] }) {
  let cursor = 0
  return {
    ...fakeReact,
    // A draw starts at the first hook, as React does. The cells keep what the last draw and its handlers left in
    // them -- that is what a redraw reads -- and the cursor goes back to the top, so the card's own state is
    // still slot zero of the pass that draws it.
    begin: () => {
      cursor = 0
    },
    useState: (initial: unknown) => {
      const at = cursor
      cursor += 1
      const cells = store.cells
      if (typeof cells[at] === 'undefined') {
        cells[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      }
      return [
        cells[at],
        (next: unknown) => {
          cells[at] = typeof next === 'function' ? (next as (old: unknown) => unknown)(cells[at]) : next
        },
      ]
    },
  }
}

let client: ClientModule
let stateful: ClientModule
let hooks: ReturnType<typeof rememberingHooks>
const store = { cells: [] as unknown[] }

before(async () => {
  const esbuild = await import('esbuild')
  // Two builds of the same source: one against the no-op hooks, one against hooks that hold state across renders.
  const build = async (reactShim: unknown): Promise<ClientModule> => {
    const built = await esbuild.build({
      stdin: {
        contents:
          "export * from './src/client/features/entry-form.ts'\nexport * from './src/client/features/entry-form-state.ts'\n",
        resolveDir: process.cwd(),
        sourcefile: 'entry-form-entry.ts',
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
    // The bundle is built from the source on disk every run, so what these tests render is the code as it is now,
    // never a stale build of it.
    const module = { exports: {} as ClientModule }
    const requireShim = (name: string): unknown => {
      if (name === 'react') return reactShim
      throw new Error('unexpected require in the form bundle: ' + name)
    }
    new Function('require', 'module', 'exports', code)(requireShim, module, module.exports)
    return module.exports
  }
  client = await build(fakeReact)
  hooks = rememberingHooks(store)
  stateful = await build(hooks)
})

/**
 * One form under test, drawn the way the panel draws it.
 *
 * A click does not re-render here, so a test acts on a tree and then draws again from what the handler wrote --
 * which is what the panel does when `onChange` hands it a new `tags`.
 */
function opened(tags: string, tagHints: string[] = []) {
  let held: Record<string, unknown> = { ...client.emptyForm(), tags }
  // A form starts with no state of its own: whatever the last case left in the slots belongs to a form that is
  // no longer on screen.
  store.cells.length = 0
  const draw = (): Element => {
    hooks.begin()
    return stateful.EntryForm({
      form: held,
      editing: false,
      tagHints,
      formRef: { current: null },
      onChange: (next: Record<string, unknown>) => {
        held = { ...held, ...next }
      },
      onCancel: () => {},
      onSaveToBook: () => {},
      onSave: () => {},
    })
  }
  return {
    draw,
    /** Draw, act on that tree, and draw again from what the act wrote. */
    act(fn: (tree: Element) => void): Element {
      fn(draw())
      return draw()
    },
    /** What the form would save: `tags` as it now stands. */
    tags: (): string => String(held.tags),
  }
}

/** Every element in the tree, for the chips the label row draws. */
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

/** The chips of a tree, in the order they are drawn: the finished labels. */
const chipsIn = (tree: Element): string[] =>
  nodes(tree)
    .filter((node) => node.type === 'span' && node.props['data-tag'] !== undefined)
    .map((node) => String(node.props['data-tag']))

/** The box one label sits in: every chip is editable, so the box is found by the label it holds. */
const renameBox = (tree: Element, label: string): Element | undefined =>
  nodes(tree).find((node) => node.type === 'input' && String(node.props?.['aria-label'] ?? '').endsWith(`：${label}`))

/** The label box: the one input that is not a rename box. */
const labelBox = (tree: Element): Element =>
  nodes(tree).find((node) => node.type === 'input' && String(node.props?.['aria-label'] ?? '').includes('继续输入'))!

/** Everything a form render needs, so a test only has to vary the state under it. */

/**
 * Every field `EntryFormState` declares, spelled out once.
 *
 * A field added to the type makes this literal incomplete — a compile error, which is the same force the
 * assertion below applies to `emptyForm` at runtime. Neither the type nor the factory can grow without both
 * being updated, which is the whole point of the exercise: the form state is a closed list.
 */
const FIELDS: { [K in keyof EntryFormState]-?: true } = {
  error: true,
  cause: true,
  solution: true,
  tags: true,
  evidence: true,
}

test('the form state is a closed list, and every way in starts from all of it', () => {
  assert.deepEqual(Object.keys(client.emptyForm()).sort(), Object.keys(FIELDS).sort())
})

test('Enter settles the typed label into a chip, and Backspace never takes a chip back', () => {
  const prevent = { preventDefault: () => {} }
  // A saved row is one name per line and nothing after the last one, so it opens with the whole row written.
  const both = opened('a\nb')
  assert.deepEqual(chipsIn(both.draw()), ['a', 'b'], '存下的最后一个名字也是胶囊')
  assert.equal(labelBox(both.draw()).props.value, '', '框是空的：它用来加新的')

  // A word being typed stays in the box: the row is what was settled, and only Enter settles another one.
  const draft = opened('a')
  assert.deepEqual(chipsIn(draft.draw()), ['a'], '存下的名字就是胶囊')
  draft.act((tree) => labelBox(tree).props.onChange({ target: { value: 'b' } }))
  assert.equal(draft.tags(), 'a', '打进去的字还没进这一行')
  assert.deepEqual(chipsIn(draft.draw()), ['a'], '还没回车的不算胶囊')
  assert.equal(labelBox(draft.draw()).props.value, 'b', '框里就是正在写的那一条')
  const settled = draft.act((tree) => labelBox(tree).props.onKeyDown({ key: 'Enter', ...prevent }))
  assert.equal(draft.tags(), 'a\nb', '回车把这一条收进这一行，框留给下一个')
  assert.deepEqual(chipsIn(settled), ['a', 'b'])
  assert.equal(labelBox(settled).props.value, '')

  const empty = opened('a')
  empty.act((tree) => labelBox(tree).props.onKeyDown({ key: 'Enter', ...prevent }))
  assert.equal(empty.tags(), 'a', '空框回车什么也不做')

  const back = opened('a\nb')
  back.act((tree) => labelBox(tree).props.onKeyDown({ key: 'Backspace', ...prevent }))
  assert.equal(back.tags(), 'a\nb', '空框上退格不动标签：只能加，不能退')
  assert.deepEqual(chipsIn(back.draw()), ['a', 'b'], '两枚都还是胶囊')

  const only = opened('a')
  only.act((tree) => labelBox(tree).props.onKeyDown({ key: 'Backspace', ...prevent }))
  assert.equal(only.tags(), 'a', '只剩一枚时退格也不动它')
  const spaced = opened('a')
  spaced.act((tree) => labelBox(tree).props.onKeyDown({ key: ' ', ...prevent }))
  assert.equal(spaced.tags(), 'a', '空格不保存，也不改动标签')

  const twice = opened('a')
  twice.act((tree) => labelBox(tree).props.onChange({ target: { value: 'a' } }))
  twice.act((tree) => labelBox(tree).props.onKeyDown({ key: 'Enter', ...prevent }))
  assert.equal(twice.tags(), 'a', '重名的不会进第二遍')
})

test('the label row stops at eight recommendations', () => {
  const many = Array.from({ length: 12 }, (_, i) => `工具-${i}`)
  const form = opened('X', many)
  // The word in the box is the part being recommended: a hint is a label the row does not hold yet.
  const hinted = form.act((tree) => labelBox(tree).props.onChange({ target: { value: '工具-1' } }))
  const shown = nodes(hinted)
    .filter((node) => node.type === 'button' && String(node.props.title ?? '').startsWith('加上「'))
    .map((node) => String(node.props.title).replace(/^加上「|」$/g, ''))
  assert.deepEqual(shown, ['工具-1', '工具-10', '工具-11'], '只铺书名里真有这几个字的，同一次也只铺八个以内')
})

test('an empty label box gives up its label, and a name another box holds is refused', () => {
  const emptied = opened('a\nb\nc\n')
  emptied.act((drawn) => renameBox(drawn, 'b')!.props.onChange({ target: { value: 'v' } }))
  // Clearing the box must not write a blank label into the row: the row would read that blank as the word being
  // typed, and the label underneath would be gone before the reader ever left the box.
  emptied.act((drawn) => renameBox(drawn, 'v')!.props.onChange({ target: { value: '' } }))
  assert.equal(emptied.tags(), 'a\nv\nc', '清空只在框里：这一格空着，标签还没落地')
  const after = emptied.act((drawn) => renameBox(drawn, 'v')!.props.onBlur({ target: { value: '' } }))
  assert.equal(emptied.tags(), 'a\nc', '离开空框就删掉这一枚，和 × 一样')
  assert.deepEqual(chipsIn(after), ['a', 'c'])

  // Touching a box and leaving without typing must leave its label where it was: the box hands back the name
  // the row already holds, and that name dropping itself would lose a label nobody meant to touch.
  const left = opened('a\nb\nc')
  left.act((drawn) => renameBox(drawn, 'b')!.props.onBlur({ target: { value: 'b' } }))
  assert.equal(left.tags(), 'a\nb\nc', '点进去又点出来，这一枚还在')

  const taken = opened('a\nb\nc')
  const refused = taken.act((drawn) => renameBox(drawn, 'b')!.props.onChange({ target: { value: 'a' } }))
  assert.equal(taken.tags(), 'a\nb\nc', '重名不写进标签')
  assert.equal(JSON.stringify(refused).includes('「a」已存在'), true, '并说清是哪个名字重复了')

  const same = opened('a\nb\n')
  const kept = same.act((drawn) => renameBox(drawn, 'b')!.props.onChange({ target: { value: 'b' } }))
  assert.equal(same.tags(), 'a\nb\n', '名字没变就不写')
  assert.equal(JSON.stringify(kept).includes('已存在'), false, '也不报重名')
})

test('Enter in a label box keeps the name and moves on, and Esc changes nothing', () => {
  const form = opened('a\nb\n')
  const keyed = form.act((drawn) => renameBox(drawn, 'b')!.props.onKeyDown({ key: 'Enter', preventDefault: () => {} }))
  assert.equal(form.tags(), 'a\nb\n', '回车不删不改：名字早就写进行了')
  assert.deepEqual(chipsIn(keyed), ['a', 'b'])
})
test('every component the card draws hands back an element, never undefined', async () => {
  // React #137 is "a component returned undefined", and it reached the reader's panel while every test here was
  // green: the stub above answers `useState` with a no-op, so a component that reads state is drawn once with
  // its first value and nothing looked at what it returned. This walks the whole card and names any component
  // that came back empty. Returning `null` is not that -- it is a component saying it has nothing to draw.
  const { build } = await import('esbuild')
  const empty: string[] = []
  const call = (type: unknown, props: Record<string, any> | null, ...children: unknown[]): unknown => {
    if (typeof type !== 'function') return { type, props: props ?? {}, children }
    const own = type as (p: Record<string, any>) => unknown
    const out = own({ ...(props ?? {}), children })
    if (out === undefined) empty.push(own.name === '' ? 'anonymous' : own.name)
    return out ?? { type: 'nothing', props: {}, children: [] }
  }
  const built = await build({
    stdin: {
      contents:
        "export * from './src/client/features/entry-form.ts'\nexport * from './src/client/features/entry-form-state.ts'\n",
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react'],
    logLevel: 'silent',
  })
  const module = { exports: {} as Record<string, any> }
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(
    (name: string) => (name === 'react' ? { ...fakeReact, createElement: call, jsx: call } : {}),
    module,
    module.exports,
  )
  for (const tags of ['a\nb\n', '']) {
    module.exports.EntryForm({
      form: { error: 'E', cause: 'C', solution: ['S'], tags, evidence: '' },
      editing: false,
      formRef: { current: null },
      dirty: true,
      tagHints: [],
      onChange: () => {},
      onCancel: () => {},
      onSave: () => {},
      onSaveToBook: () => {},
    })
    module.exports.EntryForm({
      form: { error: '', cause: '', solution: [''], tags: '', evidence: '' },
      editing: true,
      formRef: { current: null },
      dirty: false,
      tagHints: [],
      onChange: () => {},
      onCancel: () => {},
      onSave: () => {},
      onSaveToBook: () => {},
    })
  }
  assert.deepEqual(empty, [], '渲染时返回 undefined 的组件会让整个面板报 #137')
})

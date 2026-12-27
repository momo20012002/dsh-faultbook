import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApi } from '../src/api.ts'
import { API_PREFIX, MAX_BODY_BYTES, createApiRoute, isLocalRequest, METHODS } from '../src/http.ts'
import { closeStores } from '../src/book/store.ts'

let workspace = ''
before(() => {
  workspace = mkdtempSync(join(tmpdir(), 'faultbook-http-'))
  closeStores()
})
after(() => {
  closeStores()
  rmSync(workspace, { recursive: true, force: true })
  rmSync(scopeCwd, { recursive: true, force: true })
})

const scopeCwd = mkdtempSync(join(tmpdir(), 'faultbook-scope-'))
const route = createApiRoute({
  api: createApi({ get: () => undefined } as any),
  ctx: { get: () => undefined },
})

/** Every panel call names its workspace; the route refuses one that does not. */
function withWorkspace(body: unknown) {
  return body === undefined ? { workspace } : { workspace, ...(body as Record<string, unknown>) }
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const chunks = [Buffer.from(JSON.stringify(withWorkspace(body)))]
  return {
    method,
    url: API_PREFIX + path,
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', ...headers },
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

function res() {
  const out: any = { status: 0, body: null, headers: {} }
  return {
    out,
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status
      out.headers = headers
    },
    end(text: string) {
      out.body = JSON.parse(text)
    },
  }
}

async function call(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  const r = res()
  await route(req(method, path, body, headers), r)
  return r.out
}

test('the method allowlist is what the router serves', () => {
  assert.ok(METHODS.has('entries.list'))
  assert.ok(METHODS.has('entries.cards'), '批量卡片要走同一条白名单')
  assert.ok(METHODS.has('entries.trial'), '查询要走同一条白名单')
  assert.ok(METHODS.has('entries.restore'), '撤销恢复要走同一条白名单')
  assert.ok(METHODS.has('history.snap'), '提交要走同一条白名单')
  assert.ok(!METHODS.has('entries.nope'))
})

test('the allowlist covers every API method, and nothing extra', () => {
  const api = createApi({ get: () => undefined } as any)
  for (const key of Object.keys(api)) assert.ok(METHODS.has(key), `路由缺少 ${key}`)
  for (const key of METHODS) assert.ok(key in api, `白名单多出 ${key}`)
})

test('only POST with a JSON body is accepted', async () => {
  assert.equal((await call('GET', '/entries.list')).status, 405)
  assert.equal((await call('POST', '/entries.list', undefined, { 'content-type': 'text/plain' })).status, 415)
})

test('a non-local authority is refused', async () => {
  assert.equal(isLocalRequest(req('POST', '/entries.list', {}, { host: '192.168.1.9:3080' })), false)
  assert.equal(
    isLocalRequest(req('POST', '/entries.list', {}, { host: '127.0.0.1:3080', origin: 'http://evil.example' })),
    false,
  )
  assert.equal(isLocalRequest(req('POST', '/entries.list', {}, { host: '127.0.0.1:3080' })), true)
  assert.equal((await call('POST', '/entries.list', {}, { host: '192.168.1.9:3080' })).status, 403)
})

test('a key from the prototype chain is a 404, not a handler', async () => {
  // Without the allowlist `api['constructor']` would reach Object's constructor and be called as one.
  assert.equal(METHODS.has('constructor'), false)
  assert.equal((await call('POST', '/constructor', {})).status, 404)
  assert.equal((await call('POST', '/toString', {})).status, 404)
})

test('the workspace is the one the call names, and nothing else', async () => {
  // The panel reads its own session's cwd from the shell and sends it with every call, so a call naming a
  // workspace is placed by that name alone.
  const r = res()
  const raw = req('POST', '/entries.list', undefined)
  raw[Symbol.asyncIterator] = async function* () {
    yield Buffer.from(JSON.stringify({ workspace: scopeCwd }))
  }
  await route(raw, r)
  assert.equal(r.out.status, 200)
  assert.equal(Array.isArray(r.out.body.value.entries), true)
})
test('an undeclared method is a 404', async () => {
  assert.equal((await call('POST', '/entries.nope', {})).status, 404)
})

test('adding, listing and discarding an entry', async () => {
  const added = await call('POST', '/entries.add', {
    error: 'PKG-1111',
    cause: '依赖解析失败',
    solution: ['pnpm install'],
  })
  assert.equal(added.status, 200)
  assert.equal(added.body.ok, true)
  const id = added.body.value.id
  const listed = await call('POST', '/entries.list', { state: 1 })
  assert.equal(
    listed.body.value.entries.some((e: any) => e.id === id),
    true,
  )
  const gone = await call('POST', '/entries.discard', { id })
  assert.equal(gone.body.ok, true)
  const after = await call('POST', '/entries.list', { state: 1 })
  assert.equal(
    after.body.value.entries.some((e: any) => e.id === id),
    false,
  )
})

test('an add without a error or solution is a 400 with a real message', async () => {
  const noTrigger = await call('POST', '/entries.add', { cause: 'x', solution: ['y'] })
  assert.equal(noTrigger.status, 400)
  assert.match(noTrigger.body.error.message, /error/)
  const noSteps = await call('POST', '/entries.add', { error: 'A', cause: 'x', solution: [] })
  assert.equal(noSteps.status, 400)
  assert.match(noSteps.body.error.message, /修复/)
})

test('an entry is edited through the route', async () => {
  const saved = await call('POST', '/entries.add', { error: 'PKG-3333', cause: '编辑前', solution: ['旧'] })
  const id = saved.body.value.id
  const done = await call('POST', '/entries.update', { id, cause: '编辑后', solution: ['新一', '新二'] })
  assert.equal(done.status, 200)
  // The list carries one line per row, so the solution are absent from it and come with the card.
  const listed = await call('POST', '/entries.list', { state: 1 })
  const row = listed.body.value.entries.find((e: any) => e.id === id)
  assert.equal(row.cause, undefined, '列表只回摘要')
  assert.equal(row.solution, undefined, '列表不带步骤')
  const card = await call('POST', '/entries.get', { id })
  assert.equal(card.body.value.entry.cause, '编辑后')
  assert.deepEqual(card.body.value.entry.solution, ['新一', '新二'])
  const bad = await call('POST', '/entries.update', { cause: '没有编号' })
  assert.equal(bad.status, 400)
})

test('a row added from the panel is in the confirmed list', async () => {
  const saved = await call('POST', '/entries.add', {
    error: 'PKG-2222',
    cause: '缓存损坏',
    solution: ['删 node_modules 重装'],
  })
  const id = saved.body.value.id
  // entries.add writes a confirmed row on purpose: the panel is the human's own hand, not a model suggestion.
  const hit = await call('POST', '/entries.list', { filter: { text: 'PKG-2222' } })
  assert.equal(hit.body.value.entries[0].id, id)
})

test('a broken body is a 400, not a crash', async () => {
  const r = res()
  const broken = req('POST', '/entries.add', undefined)
  broken[Symbol.asyncIterator] = async function* () {
    yield Buffer.from('{not json')
  }
  await route(broken, r)
  assert.equal(r.out.status, 400)
  assert.equal(r.out.body.error.code, 'bad-json')
})

test('a body past the ceiling is refused instead of buffered', async () => {
  const r = res()
  const huge = req('POST', '/entries.list', undefined)
  huge[Symbol.asyncIterator] = async function* () {
    yield Buffer.alloc(MAX_BODY_BYTES + 1, 0x20)
  }
  await route(huge, r)
  assert.equal(r.out.status, 413)
  assert.equal(r.out.body.ok, false)
  assert.equal(r.out.body.error.code, 'too-large')
})

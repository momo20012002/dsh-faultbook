import { messageOf } from './domain/error.ts'

export const API_PREFIX = '/dsh-faultbook/api'

/** Every method the panel may reach; anything else is a 404, so an undeclared name is not even probed. */
export const METHODS = new Set([
  'entries.list',
  'entries.get',
  'entries.add',
  'entries.update',
  'entries.confirm',
  'entries.discard',
  'entries.retired',
  'entries.bulkRetire',
  'entries.retired.restore',
  'entries.retired.purge',
  'entries.cards',
  'entries.tags',
  'events.wait',
  'entries.trial',
  'entries.restore',
  'history.snap',
  'history.log',
  'history.suggest',
  'history.restore',
  'settings.miss',
  'settings.warmup',
  'settings.longEntry',
  'entries.misses',
  'entries.miss.clear',
  'entries.miss.remove',
  'entries.workspace',
  'book.create',
  'db.path',
  'db.openFolder',
  'db.mergePreview',
  'db.mergeFrom',
])

export interface HttpRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator](): AsyncIterator<unknown>
}

export interface HttpResponse {
  writeHead(status: number, headers: Record<string, string>): void
  end(text: string): void
}

export interface ApiRouteDeps {
  api: Record<string, (payload: unknown, exec: unknown) => Promise<unknown> | unknown>
  ctx: { get(name: string): unknown }
}

function writeJson(res: HttpResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

/** One failure shape for every HTTP route: the panel reads `error.code`, not the status text. */
function writeError(res: HttpResponse, status: number, code: string, message: string): void {
  writeJson(res, status, { ok: false, error: { code, message } })
}

/** The largest body the panel may send in one call: a whole book, with room to spare, but not a stream. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024

async function readBody(req: HttpRequest): Promise<string> {
  let text = ''
  let size = 0
  for await (const chunk of req) {
    const part = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array)
    size += Buffer.byteLength(part)
    // The route is local and trusted, but "trusted" is not "unlimited": a body that keeps growing would
    // sit in this string until the host runs out of memory. Past the ceiling the request is refused.
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求体超过上限'), { code: 'too-large' })
    text += part.toString()
  }
  return text
}

/** Only a same-origin caller from a local authority reaches this route. */
export function isLocalRequest(req: HttpRequest): boolean {
  const host = String(req?.headers?.host ?? '')
  const name = host.split(':')[0].toLowerCase()
  const local = name === 'localhost' || name === '127.0.0.1' || name === '[::1]' || name === '::1'
  const origin = req?.headers?.origin
  if (!local) return false
  if (typeof origin !== 'string' || !origin) return true
  try {
    return new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase() === name.replace(/^\[|\]$/g, '')
  } catch {
    return false
  }
}

/** The plugin's request handler: POST + JSON, one declared method per call. */
export function createApiRoute({ api }: ApiRouteDeps) {
  return async (req: HttpRequest, res: HttpResponse) => {
    try {
      if (req.method !== 'POST') {
        writeError(res, 405, 'method', 'only POST')
        return
      }
      if (!isLocalRequest(req)) {
        writeError(res, 403, 'forbidden', '请求来源不可信')
        return
      }
      if (!/^application\/json\b/i.test(String(req?.headers?.['content-type'] ?? ''))) {
        writeError(res, 415, 'media-type', 'content-type 必须是 application/json')
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.slice(API_PREFIX.length).replace(/^\/+/, '').replace(/\/+$/, '')
      const handler = METHODS.has(method) ? api[method] : undefined
      if (handler === undefined) {
        writeError(res, 404, 'not-found', `unknown method ${method}`)
        return
      }
      const text = await readBody(req)
      let payload: unknown = {}
      if (text.trim()) {
        try {
          payload = JSON.parse(text)
        } catch {
          writeError(res, 400, 'bad-json', 'body 不是合法 JSON')
          return
        }
      }
      const value = await handler(payload, undefined)
      writeJson(res, 200, { ok: true, value })
    } catch (error: unknown) {
      const raw = error as { code?: unknown } | null
      const code = raw?.code === 'bad-request' || raw?.code === 'too-large' ? raw.code : 'failed'
      const status = code === 'bad-request' ? 400 : code === 'too-large' ? 413 : 500
      writeError(res, status, code, messageOf(error))
    }
  }
}

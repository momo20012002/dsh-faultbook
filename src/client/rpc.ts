import { asRecord } from '../contracts/guards.ts'

/** The one way the panel talks to the host half: POST JSON, { ok, value } / { ok: false, error }. */
export const API = '/dsh-faultbook/api'

export async function rpc(method: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await fetch(`${API}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body === undefined ? {} : body),
    })
  } catch (error) {
    throw new Error(`无法连接插件服务：${error instanceof Error ? error.message : String(error)}`)
  }
  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    throw new Error(`插件服务返回了非 JSON 响应（HTTP ${res.status}）`)
  }
  const envelope = asRecord(json)
  if (envelope?.ok === true) {
    const value = asRecord(envelope.value)
    if (value !== undefined) return value
  }
  const error = asRecord(envelope?.error)
  const message = typeof error?.message === 'string' ? error.message : `HTTP ${res.status}`
  throw new Error(message)
}

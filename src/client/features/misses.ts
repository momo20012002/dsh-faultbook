import { callMisses, type PanelCall } from '../client-api.js'

/** One wording a lookup could not answer, with how often it was asked. */
export interface Miss {
  key: string
  asked: string
  count: number
}

export interface MissesState {
  rows: Miss[]
  total: number
}

/** Read the miss list; an older host without the endpoint yields an empty list. */
export async function loadMisses(call: PanelCall, limit = 10, offset = 0): Promise<MissesState> {
  try {
    const value = await callMisses(call, limit, offset)
    return { rows: Array.isArray(value?.rows) ? value.rows : [], total: Number(value?.total) || 0 }
  } catch {
    return { rows: [], total: 0 }
  }
}

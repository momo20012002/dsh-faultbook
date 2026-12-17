import { tagClause } from './tags.ts'
import { tokensOf } from './similar.ts'
import type { Attribution, AttributionRow, DatabaseSyncLike } from './schema.ts'
import { hydrateRows, SELECT, finish, type MatchKind } from './query-shared.ts'

export interface ContainedResult {
  hit: boolean
  entries: Attribution[]
  match: MatchKind
  /** The stored line's length, used by the tool layer to decide whether it may override a guess. */
  matchedLength?: number
  /** Whether the match is long or contextual enough to be an answer rather than a fallback. */
  specific?: boolean
}

const LINE_WRAPPER =
  /^(?:安装失败|安装异常|构建失败|编译失败|运行失败|启动失败|加载失败|报错|错误|异常|失败|error|failed|failure|exception)\s*[:：,，\-]\s*/i

const STATUS_MARKER = /^\[[^\]\n]{1,32}\]$|^<[^>\n]{1,32}>$|^(?:no devices?|none|empty|无设备|未连接|空列表)$/i

const QUESTION_START =
  /^(?:请问|如何|为什么|是什么|是否|能否|怎么办|咋办|怎么修复|怎样修复|怎么回事|怎么处理|咋解决|怎样解决|哪里出问题|怎么解决|怎么排查|哪里|哪个|哪些|有没有)/

const QUESTION_END = /[?？]$|(?:吗|呢)$/

const NORMAL_END = /(?:不是故障|没问题|无需处理|不代表故障|不是问题)$/

const NORMAL_STATE = /^(.*?)(?:正常现象|属于正常|正常(?:的)?)$/

const NORMAL_NEGATED = /(?:不|非|并非|不算|不属于|不是)/

function looksLikeQuestion(text: string): boolean {
  for (const rawLine of text.split(/\r?\n/)) {
    for (const rawSentence of rawLine.split(/[。！!；;]/)) {
      const sentence = rawSentence.trim()
      if (sentence === '') continue
      if (QUESTION_END.test(sentence) || QUESTION_START.test(sentence)) return true
    }
  }
  return false
}

function saysNormal(text: string): boolean {
  const sentences = text
    .split(/[。！!；;\n]/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')
  const sentence = sentences[sentences.length - 1] ?? ''
  if (sentence === '') return false
  if (NORMAL_END.test(sentence)) return true
  const state = NORMAL_STATE.exec(sentence)
  if (state === null) return false
  return !NORMAL_NEGATED.test(state[1])
}

function unwrapLine(line: string): string {
  let out = line.trim()
  for (;;) {
    const next = out.replace(LINE_WRAPPER, '').trim()
    if (next === out || next === '') return out
    out = next
  }
}

function comparableLine(line: string): string {
  return unwrapLine(line).replace(/\s+/g, ' ').trim().toLowerCase()
}

function hasWordBoundary(text: string, at: number, length: number): boolean {
  const before = at === 0 ? '' : text[at - 1]
  const after = at + length >= text.length ? '' : text[at + length]
  return !/[a-z0-9]/i.test(before) && !/[a-z0-9]/i.test(after)
}

function sharesDiagnosisContext(queryLine: string, cause: string, matched: string): boolean {
  const excluded = new Set(tokensOf(matched))
  const asked = new Set(tokensOf(queryLine))
  if (asked.size === 0) return false
  const have = new Set(tokensOf(cause))
  for (const token of asked) {
    if (!excluded.has(token) && have.has(token)) return true
  }
  return false
}

export function queryContained(db: DatabaseSyncLike, text: string, labels: string[] = []): ContainedResult {
  const input = String(text ?? '').trim()
  if (input.length < 8) return { hit: false, entries: [], match: 'none' }
  if (looksLikeQuestion(input)) return { hit: false, entries: [], match: 'none' }
  const queryLines = input
    .split(/\r?\n/)
    .map(comparableLine)
    .filter((line) => line !== '')
  if (queryLines.length === 0) return { hit: false, entries: [], match: 'none' }

  const candidates = db
    .prepare(`${SELECT} WHERE a.state = 1` + tagClause('a.tags', labels))
    .all(...labels) as unknown as AttributionRow[]

  interface Match {
    row: AttributionRow
    length: number
    coverage: number
    specific: boolean
  }
  const matches: Match[] = []
  for (const row of candidates) {
    let best: Match | null = null
    for (const storedLine of String(row.error ?? '').split(/\r?\n/)) {
      const line = comparableLine(storedLine)
      if (line === '') continue
      const marker = STATUS_MARKER.test(line)
      if (line.length < 8 && !marker) continue
      const words = tokensOf(line).length
      const generic = marker || words < 2
      for (const queryLine of queryLines) {
        const at = queryLine.indexOf(line)
        if (at < 0) continue
        const normal = saysNormal(queryLine)
        // A sentence that calls the state expected is not reporting a fault, whether the matched line is a
        // short marker or a long sentence: "error: no signature file for the bundle 是正常的".
        if (normal) continue
        if (generic && !hasWordBoundary(queryLine, at, line.length)) continue
        if (generic && !sharesDiagnosisContext(queryLine, String(row.cause ?? ''), line)) continue
        const coverage = line.length / Math.max(1, queryLine.length)
        const candidate: Match = {
          row,
          length: line.length,
          coverage,
          specific: (marker && !normal) || line.length >= 20 || words >= 3,
        }
        if (
          best === null ||
          candidate.length > best.length ||
          (candidate.length === best.length && candidate.coverage > best.coverage)
        ) {
          best = candidate
        }
      }
    }
    if (best !== null) matches.push(best)
  }

  matches.sort(
    (a, b) =>
      b.length - a.length ||
      b.coverage - a.coverage ||
      Number(b.row.hit_count) - Number(a.row.hit_count) ||
      Number(b.row.id) - Number(a.row.id),
  )
  const top = matches.slice(0, 3)
  const answered = finish(db, hydrateRows(top.map((match) => match.row)), 'phrase', false)
  return {
    ...answered,
    matchedLength: top.length === 0 ? 0 : top[0].length,
    specific: top.length === 0 ? false : top[0].specific,
  }
}

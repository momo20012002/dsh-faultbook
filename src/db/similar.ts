/**
 * A last-resort similarity pass, built out of what is already here.
 *
 * True semantic search needs an embedding model, which this plugin deliberately does not carry: it stays a
 * single file with no dependency. This is the honest stand-in -- character bigrams and ASCII words, weighted
 * by how rare each one is in the table, plus a small hand-written synonym list for the pairs Chinese symptoms
 * use interchangeably (遮挡/挡住, 闪退/崩溃, 白屏/空白). It finds a fault described in other words when those
 * words share most of their shape; it does not understand meaning beyond that, so its answer is labelled as a
 * guess and comes back as a short candidate list, never as an answer.
 */

/** Words that mean the same thing when a person describes a fault. Kept short: every pair is a way to be wrong. */
const SYNONYMS: [string, string][] = [
  ['遮挡', '挡住'],
  ['挡住', '遮挡'],
  ['闪退', '崩溃'],
  ['崩溃', '闪退'],
  ['卡死', '无响应'],
  ['无响应', '卡死'],
  ['白屏', '空白'],
  ['空白', '白屏'],
  ['刷新', '重绘'],
  ['重绘', '刷新'],
  ['错乱', '混乱'],
  ['混乱', '错乱'],
  ['不显示', '不出现'],
  ['不出现', '不显示'],
  ['报错', '错误'],
  ['错误', '报错'],
  ['超时', 'timeout'],
  ['timeout', '超时'],
  ['权限', 'permission'],
  ['permission', '权限'],
  ['签名', 'signature'],
  ['signature', '签名'],
  ['安装', 'install'],
  ['install', '安装'],
  ['构建', 'build'],
  ['build', '构建'],
  ['编译', 'build'],
  ['build', '编译'],
  // Verbs and nouns a person swaps without changing the fault: opening is starting, a layout is a 排版, a
  // page is a 界面. Only pairs where the two words describe the same failure are here; a pair that merely
  // belongs to the same topic (推送/上传) would make two different faults look alike.
  ['启动', '打开'],
  ['打开', '启动'],
  ['布局', '排版'],
  ['排版', '布局'],
  ['清理', '清除'],
  ['清除', '清理'],
  ['重启', '重新启动'],
  ['重新启动', '重启'],
  ['界面', '页面'],
  ['页面', '界面'],
  ['真机', '设备'],
  ['设备', '真机'],
  ['安装包', 'hap'],
  ['hap', '安装包'],
  ['签名', '证书'],
  ['证书', '签名'],
  ['权限', '授权'],
  ['授权', '权限'],
  ['下载', '拉取'],
  ['拉取', '下载'],
  // Multi-character forms of the same act, and the two ways to say "wrong" when the rest of the sentence
  // already names the subject (`签名不对` / `签名不一致`).
  ['清缓存', '清理缓存'],
  ['清理缓存', '清缓存'],
  ['不对', '不一致'],
  ['不一致', '不对'],
  ['仍然', '还是'],
  ['还是', '仍然'],
  // The four pairs a symptom report swaps most often without changing the fault.
  ['字段', '属性'],
  ['属性', '字段'],
  ['反应', '刷新'],
  ['刷新', '反应'],
  ['弹窗', '对话框'],
  ['对话框', '弹窗'],
  ['日志', '堆栈'],
  ['堆栈', '日志'],
  // The same symptom said two ways: the value did not change, or the UI did not refresh.
  ['没变', '不刷新'],
  ['不刷新', '没变'],
]

/** Everything a phrase is compared on: ASCII words of three letters or more, and Chinese character bigrams. */
export function tokensOf(text: string): string[] {
  const lower = text.toLowerCase()
  const out = new Set<string>()
  for (const word of lower.match(/[a-z0-9]{3,}/g) ?? []) out.add(word)
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i += 1) out.add(run.slice(i, i + 2))
  }
  return [...out]
}

/** The query's tokens plus whatever the synonym list says they could also be written as. */
export function expandedTokens(text: string): string[] {
  const out = new Set(tokensOf(text))
  const lower = text.toLowerCase()
  for (const [from, to] of SYNONYMS) {
    if (!lower.includes(from)) continue
    for (const token of tokensOf(to)) out.add(token)
  }
  return [...out]
}

/** How much one token counts: rare tokens say more than ones half the table shares. */
function weight(token: string, rowsWith: number, rows: number): number {
  return Math.log((rows + 1) / (rowsWith + 1)) + 1
}

/**
 * How much of the question the row answers, by weight.
 *
 * Cosine was the first try and it punished long rows for saying more: a row that holds every word of a short
 * question still scored below a long unrelated one. Coverage is the question-shaped measure -- the share of
 * what was asked that the row actually contains -- and it is what a reader means by "this row is about it".
 */
function coverage(query: Map<string, number>, document: Map<string, number>): { score: number; shared: number } {
  let asked = 0
  let found = 0
  let shared = 0
  for (const [token, value] of query) {
    asked += value
    if (document.has(token)) {
      found += value
      shared += 1
    }
  }
  return { score: asked === 0 ? 0 : found / asked, shared }
}

/** What one row offers the comparison. */
function documentText(row: { error: string; cause: string; solution: string }): string {
  return [row.error, row.cause, row.solution].join(' ')
}

/**
 * A crash is a different fault from "the UI did not refresh"; the negative evidence below uses this. A row
 * often describes the crash as the process ending rather than as a word for crashing, so those phrasings count
 * too -- otherwise a question about a crash is rejected by the very row that explains it.
 */
const CRASH = /闪退|崩溃|crash|进程退出|异常退出|应用退出|被系统杀|force stop/i

/**
 * Whether the two describe two different faults, by evidence strong enough to withhold an answer.
 *
 * Only the crash/not-refreshing split lives here: it is the one conflict a paraphrase cannot explain away.
 * The weaker evidence below (a missing `行号` or `release`) stays out, because a row can explain a stack
 * without using those words, and withholding a right answer is as costly as giving a wrong one.
 */
export function disqualifyingConflict(term: string, document: string): boolean {
  const asked = term.toLowerCase()
  const row = document.toLowerCase()
  if (/(?:闪退|崩溃)/.test(asked) && !CRASH.test(row)) return true
  if (/不刷新|没变|不更新|没反应/.test(asked) && CRASH.test(row)) return true
  return false
}

/**
 * How much a wording conflicts with the row it is compared to.
 *
 * Two callers read it in two ways. The suggestion pass subtracts it: a guess with a weak conflict can still be
 * the best candidate, it just has to beat the others on the remaining evidence. The answering pass asks
 * {@link disqualifyingConflict} instead, because there a conflict withholds the answer entirely.
 */
function conflictPenalty(term: string, document: string): number {
  const asked = term.toLowerCase()
  const row = document.toLowerCase()
  let penalty = 0
  if (disqualifyingConflict(term, document)) penalty += 0.15
  if (/行号|堆栈|release/i.test(asked)) {
    const missing = ['行号', '堆栈', 'release'].some((word) => asked.includes(word) && !row.includes(word))
    if (missing) penalty += 0.1
  }
  return penalty
}

export interface ClosestOptions {
  /** The lowest adjusted coverage that still counts as a candidate; the caller owns the one policy value. */
  suggestThreshold: number
  /** How many candidates to return, best first. */
  limit?: number
}

/**
 * The rows that say the same thing in different words, best first.
 *
 * The same bigram/word coverage as before, plus the small synonym list and the negative evidence above. The
 * threshold is a suggestion threshold, not an answer threshold: a candidate is always handed back as a guess.
 * @param term - what the caller asked with.
 * @param rows - every confirmed row, as the storage hands them over.
 * @param options - suggestion threshold and candidate cap.
 * @returns the rows above the threshold, sorted by score and capped.
 */
export function closestCandidates<T extends { error: string; cause: string; solution: string }>(
  term: string,
  rows: T[],
  options: ClosestOptions,
): { row: T; score: number }[] {
  const threshold = options.suggestThreshold
  const limit = Math.max(1, options.limit ?? 3)
  const asked = expandedTokens(term)
  if (asked.length === 0 || rows.length === 0) return []
  const documents = rows.map((row) => {
    const tokens = new Set(tokensOf(documentText(row)))
    // The same synonym expansion, so "挡住" in a row can answer a query written as "遮挡".
    for (const [from, to] of SYNONYMS) {
      if (!documentText(row).toLowerCase().includes(from)) continue
      for (const token of tokensOf(to)) tokens.add(token)
    }
    return { row, tokens: [...tokens] }
  })
  const frequencies = new Map<string, number>()
  for (const document of documents) {
    for (const token of document.tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
  }
  const query = new Map<string, number>()
  for (const token of asked) query.set(token, weight(token, frequencies.get(token) ?? 0, documents.length))
  const found: { row: T; score: number }[] = []
  for (const document of documents) {
    const weights = new Map<string, number>()
    for (const token of document.tokens)
      weights.set(token, weight(token, frequencies.get(token) ?? 0, documents.length))
    const { score, shared } = coverage(query, weights)
    // One shared word is a coincidence: a two-word question answered by only one of them would also match a
    // row that uses the other word for something else. Two shared words, or nothing.
    if (shared < 2) continue
    const adjusted = Math.max(0, score - conflictPenalty(term, documentText(document.row)))
    if (adjusted >= threshold) found.push({ row: document.row, score: adjusted })
  }
  found.sort((a, b) => b.score - a.score)
  return found.slice(0, limit)
}

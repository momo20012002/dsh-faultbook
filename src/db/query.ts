import { type AttributionRow, type DatabaseSyncLike } from './schema.ts'
import { closestCandidates, disqualifyingConflict, expandedTokens, tokensOf } from './similar.ts'
import { tagClause } from './tags.ts'
import { rows, roundedScore, hydrateRows, SELECT, finish, type AttributionQuery } from './query-shared.ts'

export interface QueryInput {
  error?: string
  text?: string
  tags?: string[]
  /**
   * Whether answering counts as a use of the row. A caller that asks two questions and then keeps one
   * answer turns this off and calls {@link countAnswer} on the one it keeps, so a single lookup never
   * raises the same row twice.
   */
  countHits?: boolean
  /**
   * Search the rows nobody confirmed instead of the confirmed ones.
   *
   * Used for one question: has this fault already been proposed? The answer is not an answer -- it is what
   * the caller needs to avoid proposing the same conclusion twice.
   */
  unconfirmed?: boolean
}

export const SUGGEST_THRESHOLD = 0.25

const GUESS_POOL = 10

export function ftsPhrase(input: string): string {
  return '"' + String(input).replace(/"/g, '""') + '"'
}

export function questionTerms(term: string): string[] {
  const parts = term.split(/[\s，。；：、！？（）【】《》「」“”‘’"'`,.!?;:()\[\]{}<>/\\|~…—·]+/u)
  return [...new Set(parts.map((part) => part.trim()).filter((part) => part.length >= 2))]
}

export function cjkBigrams(token: string): string[] {
  const chars = [...token]
  const grams: string[] = []
  for (let i = 0; i + 1 < chars.length; i += 1) {
    if (/[\u3400-\u9fff]/.test(chars[i]) && /[\u3400-\u9fff]/.test(chars[i + 1])) grams.push(chars[i] + chars[i + 1])
  }
  return grams
}

interface TermCandidate {
  row: AttributionRow
  /** Question words this row answered, by the whole word or by at least two of its character pairs. */
  matched: Set<string>
  /** Distinct character pairs (or whole words) found in the row; this is what ranks one candidate over another. */
  grams: Set<string>
  triggerGrams: number
  diagnosisGrams: number
  remedyGrams: number
}

const COMMON_TOKENS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'not',
  'you',
  'but',
  'can',
  'will',
  'should',
  'must',
  'code',
  'error',
  'errors',
  'failed',
  'failure',
  'fatal',
  'exception',
  'install',
  'build',
  'version',
  'incompatible',
  'info',
  'control',
  'java',
  'lang',
  'com',
  'example',
  'test',
  'foo',
  'bar',
  'baz',
  'unable',
  'resolve',
  'dependency',
  'tree',
  'at',
  'in',
  'on',
  'of',
  'to',
  'or',
  'is',
  'be',
  'an',
  'it',
  'if',
  'then',
  'else',
  'when',
  'while',
  'after',
  'before',
])

function isIdentifyingToken(token: string): boolean {
  if (/[\u3400-\u9fff]/.test(token)) return [...token].length >= 2
  if (/^[\d\s.,:;()\[\]{}<>/\\|~…—·$@'"`_-]+$/u.test(token)) return false
  if (token.length < 4) return false
  return !COMMON_TOKENS.has(token.toLowerCase())
}

function answerFromTerms(
  db: DatabaseSyncLike,
  term: string,
  scope: string,
  confirmed: number,
  labels: string[],
  count: boolean,
): AttributionQuery | null {
  // Only a written description is cut into words. A pasted English error line has its own passes above and a
  // shape/fuzzy tail below; cutting it here would let two shared words (`Type`, `assignable`) answer a fault
  // the line says nothing about.
  if (!/[\u3400-\u9fff]/.test(term)) return null
  const terms = questionTerms(term).filter(isIdentifyingToken)
  // A question about a fault names at least two things in Chinese; one Chinese phrase beside an English word
  // (`error: no signature file 这个提示…`) is a question about an error line, not a description of one.
  const chinese = terms.filter((token) => /[\u3400-\u9fff]/.test(token)).length
  const singleLongChinese =
    chinese === 1 && terms.some((token) => /[\u3400-\u9fff]/.test(token) && [...token].length >= 8)
  if (chinese < 2 && !singleLongChinese) return null
  // A denial or a question is not a report of a symptom: `不是系统弹窗` and `会不会是` describe something the
  // speaker has already ruled out or is asking about, and answering them with the nearest row is a guess
  // dressed as a fact.
  if (/不是|并非|而不是|会不会|是不是|有没有|吗[？?]?$/.test(term)) return null
  // One word is what the passes above already searched; a token answer normally needs at least two words to
  // be about the same fault rather than about a shared word. The exception is the one the floor above opened:
  // a single long Chinese sentence (>= 8 characters) is one word by punctuation but a whole sentence by
  // meaning, and the ranking below already gives it `needed = 1`. Closing the door here again would make that
  // exception dead code — keep this test and the one above in step.
  if (terms.length < 2 && !singleLongChinese) return null
  const candidates = new Map<number, TermCandidate>()
  for (const token of terms) {
    const grams = cjkBigrams(token).filter((value) => value.length >= 2)
    const probes = [...new Set([token, ...grams])]
    if (probes.length === 0) continue
    const clause = probes
      .map(() => "(a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\' OR a.solution LIKE ? ESCAPE '\\')")
      .join(' OR ')
    const args = probes.flatMap((probe) => {
      const piece = `%${probe.replace(/[\\%_]/g, (match) => '\\' + match)}%`
      return [piece, piece, piece]
    })
    const found = rows(db, `${SELECT} WHERE ${scope} AND (${clause})` + tagClause('a.tags', labels) + ' LIMIT 60', [
      confirmed,
      ...args,
      ...labels,
    ])
    for (const row of found) {
      const id = Number(row.id)
      const hit = candidates.get(id) ?? {
        row,
        matched: new Set<string>(),
        grams: new Set<string>(),
        triggerGrams: 0,
        diagnosisGrams: 0,
        remedyGrams: 0,
      }
      const text = `${row.error ?? ''}\n${row.cause ?? ''}\n${row.solution ?? ''}`
      const foundGrams = probes.filter((probe) => text.includes(probe))
      // Any piece of the word counts as finding it; the ranking below decides how much that is worth.
      const inTrigger = probes.some((probe) => String(row.error ?? '').includes(probe))
      if (inTrigger || foundGrams.includes(token) || foundGrams.length >= 2) hit.matched.add(token)
      for (const gram of foundGrams) hit.grams.add(gram)
      // Count the pieces, not the questions: `直接`/`拒绝` in the wording say more about which fault this is
      // than one shared `权限` does, and the field they landed in is what separates two look-alike rows.
      hit.triggerGrams += probes.filter((probe) => String(row.error ?? '').includes(probe)).length
      hit.diagnosisGrams += probes.filter((probe) => String(row.cause ?? '').includes(probe)).length
      hit.remedyGrams += probes.filter((probe) => String(row.solution ?? '').includes(probe)).length
      candidates.set(id, hit)
    }
  }
  if (candidates.size === 0) return null
  // A shared word is not a shared fault: the row has to carry more than half of the question's words, and at
  // least two of them, before it is offered as an answer. A single long Chinese sentence is the exception: it
  // is one word by punctuation, but a whole sentence by meaning, and it has already passed the floor above.
  const needed = terms.length === 1 ? 1 : Math.max(2, Math.ceil((terms.length + 1) / 2))
  // …but that exception is for a sentence that is on file verbatim and was only cut off by being written after
  // a number (`…显示成 1970 年` against `…显示成 1970-01-22 02:10`). A paraphrase is a guess, and guessing is
  // the fuzzy pass's job: letting one shared cluster of character pairs answer would turn every paraphrase
  // into an answer and make two faults look like one.
  const single = terms.length === 1
  const ranked = [...candidates.values()]
    .filter((entry) => {
      if (entry.matched.size < needed || entry.triggerGrams === 0) return false
      if (single) {
        const text = `${entry.row.error ?? ''}\n${entry.row.cause ?? ''}\n${entry.row.solution ?? ''}`
        if (!text.includes(terms[0])) return false
      }
      // Agreement in words is not agreement about the fault: `没反应` on one side and a crash on the other can
      // share every remaining word. A conflict disqualifies the row instead of lowering its score, because
      // naming the wrong fault is worse than naming none; the row still reaches the caller as a suggestion.
      const text = `${entry.row.error ?? ''} ${entry.row.cause ?? ''} ${entry.row.solution ?? ''}`
      return !disqualifyingConflict(term, text)
    })
    .sort(
      (a, b) =>
        // Where the words were found decides first: the error wording names the fault, the cause explains it,
        // a step is only the repair. Two rows can both carry every word and still differ in which field says it.
        b.triggerGrams - a.triggerGrams ||
        b.matched.size - a.matched.size ||
        b.diagnosisGrams - a.diagnosisGrams ||
        b.remedyGrams - a.remedyGrams ||
        b.grams.size - a.grams.size ||
        Number(b.row.state) - Number(a.row.state) ||
        Number(b.row.updated_at) - Number(a.row.updated_at) ||
        Number(b.row.hit_count) - Number(a.row.hit_count),
    )
  if (ranked.length === 0) return null
  return finish(db, hydrateRows(ranked.slice(0, 3).map((entry) => entry.row)), 'token', count)
}

export function queryAttribution(db: DatabaseSyncLike, input: QueryInput = {}): AttributionQuery {
  const error = String(input.error ?? '').trim()
  const text = String(input.text ?? '').trim()
  if (!error && !text) return { hit: false, entries: [], match: 'none' }
  const labels = (input.tags ?? []).map((label) => String(label).trim()).filter((label) => label !== '')
  const count = input.countHits !== false
  const confirmed = input.unconfirmed === true ? 0 : 1
  // A withdrawn conclusion (`state = 3`) stays in reach of the literal passes: meeting the same raw error
  // again and finding nothing at all reads as "never seen it", which is worse than finding a row that says the
  // old fix was dropped. It is never an answer -- `retired` on the row marks it, and every caller that offers
  // one says so -- but the wording is still the row's identity, and hiding it loses the only fact worth keeping.
  const scope = input.unconfirmed === true ? 'a.state = ?' : '(a.state = ? OR a.state = 3)'

  if (error) {
    // An exact error is the answer itself, so only its best row goes back: the caller would have to
    // read the others to learn nothing. A fuzzy match keeps up to three, because there the choice is real.
    //
    // A row may hold several wordings, one per line: a fault seen twice with different tool output is one
    // fault. Matching any whole line keeps that promise without asking the reader to paste the whole cell.
    const exact = rows(
      db,
      `${SELECT} WHERE ${scope} AND (a.error = ? OR instr(char(10) || a.error || char(10), char(10) || ? || char(10)) > 0)` +
        tagClause('a.tags', labels) +
        // Same rule as the number pass above: one wording can be held by several rows, and which one answers
        // must not depend on scan order.
        ' ORDER BY a.hit_count DESC, a.id DESC LIMIT 1',
      [confirmed, error, error, ...labels],
    )
    if (exact.length) return finish(db, hydrateRows(exact), 'exact', count)
  }

  const term = text || error
  // A one-letter word or a punctuation mark is not evidence: it would match half the table and inflate the
  // hit counts of rows it has nothing to do with. CJK needs four characters, ASCII six, or two real words.
  const cjk = (term.match(/[\u3400-\u9fff]/g) ?? []).length
  const alnum = term.replace(/[^A-Za-z0-9]/g, '').length
  const words = term.split(/\s+/).filter((word) => /[A-Za-z0-9\u3400-\u9fff]/.test(word))
  const substantive = cjk >= 2 || alnum >= 5 || words.filter((word) => word.length >= 2).length >= 2 || term === '_'
  if (!substantive) return { hit: false, entries: [], match: 'none' }

  if (term.length >= 3) {
    try {
      const pattern = `%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`
      const hits = rows(
        db,
        `${SELECT} JOIN faults_fts ON faults_fts.rowid = a.id
                              WHERE ${scope} AND faults_fts MATCH ?` +
          tagClause('a.tags', labels) +
          " ORDER BY (CASE WHEN a.error LIKE ? ESCAPE '\\' THEN 2 WHEN a.cause LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END) DESC," +
          // Same rule as the loose pass below: no second-granularity timestamp in a five-row cut, and `id ASC`
          // keeps the older of two otherwise equal rows ahead instead of letting the clock decide.
          ' bm25(faults_fts), a.state DESC, a.id ASC LIMIT 5',
        [confirmed, ftsPhrase(term), ...labels, pattern, pattern],
      )
      if (hits.length) return finish(db, hydrateRows(hits), 'phrase', count)
    } catch {
      /* a term the tokenizer cannot digest falls through to the LIKE pass below */
    }
  }

  const like = `%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`
  // The solution are searched too: a caller who remembers how a fault was fixed and asks with those words is
  // asking about the same row, and until now that text was in no index and in no LIKE either.
  const loose = rows(
    db,
    `${SELECT} WHERE ${scope} AND (a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\' OR a.solution LIKE ? ESCAPE '\\')` +
      tagClause('a.tags', labels) +
      " ORDER BY (CASE WHEN a.error LIKE ? ESCAPE '\\' THEN 2 WHEN a.cause LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END) DESC," +
      // No `updated_at` in this cut: a second-granularity timestamp cannot separate rows of one import, so it
      // only adds uncertainty — two packs loaded a second apart reorder rows that are otherwise equal, and a
      // cut at three rows then drops the right one.
      ' a.state DESC, a.hit_count DESC, a.id ASC LIMIT 3',
    [confirmed, like, like, like, ...labels, like, like],
  )
  if (loose.length) return finish(db, hydrateRows(loose), 'like', count)

  // A symptom is written as a sentence, not as a log line: cut it into words and look for each of them.
  const tokenAnswer = answerFromTerms(db, term, scope, confirmed, labels, count)
  if (tokenAnswer !== null) return tokenAnswer

  // The passes below guess about wording. They only ever read confirmed rows: a near-similar waiting row is
  // not something to put in front of a caller who asked for a cause.
  if (confirmed === 0) return { hit: false, entries: [], match: 'none' }

  // A pasted log line is a sequence of tokens, most of which change between runs. Drain3-style template
  // matching: keep the words that name the failure, treat paths/ids/numbers as slots, and require the
  // candidate row to share most of them. This is what a line like
  // `[Fail]Error opening file: no such file or directory, path:/data/local/tmp/x.json` is for.
  const tokens = logTokens(term)
  if (tokens.length >= 4) {
    const likeOf = (token: string) => `%${token.replace(/[\\%_]/g, (m) => '\\' + m)}%`
    const picked = tokens.slice(0, 4)
    const clause = picked.map(() => "(a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\')").join(' AND ')
    const args = picked.flatMap((token) => [likeOf(token), likeOf(token)])
    const candidates = rows(
      db,
      `${SELECT} WHERE a.state = 1 AND ${clause}` + tagClause('a.tags', labels) + ' LIMIT 12',
      [...args, ...labels],
    )
    const scored = candidates
      .map((row) => ({ row, shared: picked.filter((token) => haystack(row).includes(token)).length }))
      .filter((entry) => entry.shared >= 3 && entry.shared / picked.length >= 0.6)
      .sort((a, b) => b.shared - a.shared)
    if (scored.length) {
      const top = scored.slice(0, 3)
      return finish(
        db,
        hydrateRows(top.map((entry) => entry.row)),
        'fuzzy',
        count,
        new Map(top.map((entry) => [Number(entry.row.id), roundedScore(entry.shared / picked.length)])),
      )
    }
  }

  // Last resort for a short Chinese phrase: compare it with every confirmed row by the words it is built
  // from -- bigrams, weighted by rarity, with a small synonym list. No model, no dependency: this catches
  // "键盘遮挡" against "键盘弹出来把输入框挡住了", which the character passes above cannot, and it stops at
  // one row because a guess beyond that is noise.
  //
  // Four characters is the floor: a two- or three-character question has too few bigrams for coverage to
  // mean anything (every such question shares one with something), and the LIKE pass above already answers
  // it when a row contains the phrase.
  if (term.length >= 2 && term.length <= 60 && /[\u4e00-\u9fff]/.test(term) && tokensOf(term).length >= 3) {
    // Narrow the table before scoring it: only a row that shares a bigram with the question can answer it, and
    // reading fifty of those costs a millisecond where scoring five thousand costs a hundred.
    const probes = [...new Set([...tokensOf(term), ...expandedTokens(term)])].slice(0, 8)
    let candidates: AttributionRow[] = []
    if (probes.length > 0) {
      const clause = probes
        .map(() => "(a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\' OR a.solution LIKE ? ESCAPE '\\')")
        .join(' OR ')
      const args = probes.flatMap((token) => {
        const piece = `%${token.replace(/[\\%_]/g, (m) => '\\' + m)}%`
        return [piece, piece, piece]
      })
      candidates = rows(
        db,
        `${SELECT} WHERE a.state = 1 AND (${clause})` + tagClause('a.tags', labels) + ' LIMIT 300',
        [...args, ...labels],
      ) as unknown as AttributionRow[]
    }
    const guesses = closestCandidates(term, candidates, { suggestThreshold: SUGGEST_THRESHOLD, limit: GUESS_POOL })
    // A decorator or API name is an identity, not a bigram: `@Builder 传参后界面不刷新` shares more Chinese
    // character pairs with a row about state changes during render, and was answered with that row. When the
    // question names one, only rows whose **error** mentions it are candidates: a row whose *fix* mentions
    // @Builder is about something else. Falling back to the full set keeps a typo in an API name answerable.
    const decorators = [...new Set((term.match(/@[A-Za-z][A-Za-z0-9]*/g) ?? []).map((name) => name.toLowerCase()))]
    const named =
      decorators.length === 0
        ? candidates
        : candidates.filter((row) => {
            const error = String(row.error ?? '').toLowerCase()
            return decorators.every((name) => error.includes(name))
          })
    if (decorators.length > 0 && named.length < candidates.length && named.length > 0) {
      // A lower bar inside the named set: the decorator already did the identifying, and the wording around
      // it is exactly what a paraphrase changes.
      const namedGuesses = closestCandidates(term, named, { suggestThreshold: SUGGEST_THRESHOLD, limit: GUESS_POOL })
      if (namedGuesses.length > 0) {
        return finish(
          db,
          hydrateRows(namedGuesses.map((guess) => guess.row)),
          'fuzzy',
          count,
          new Map(namedGuesses.map((guess) => [Number(guess.row.id), roundedScore(guess.score)])),
        )
      }
    }
    if (guesses.length > 0) {
      return finish(
        db,
        hydrateRows(guesses.map((guess) => guess.row)),
        'fuzzy',
        count,
        new Map(guesses.map((guess) => [Number(guess.row.id), roundedScore(guess.score)])),
      )
    }
  }

  // People type the gist, not the sentence: "嵌套对象属性改了界面不刷新" against a stored
  // "嵌套对象的属性改了，界面不刷新". Exact, phrase and whole-string LIKE all miss on the dropped 的/， even
  // though the row is right there. So slide a four-character window across the input and keep rows that
  // share at least two windows: one shared window is a coincidence, two is a match.
  //
  // Chinese only: a space-separated sentence is matched by its words (the template pass above), while its
  // four-character windows fall inside ordinary words -- "ofil", "sign", "erro" -- and a real failure gets
  // answered with an unrelated row. A wrong cause is worse than no answer.
  if (/[\u4e00-\u9fff]/.test(term) && term.length >= 6 && term.length <= 60) {
    const probe = db.prepare(
      `${SELECT} WHERE a.state = 1 AND (a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\' OR a.solution LIKE ? ESCAPE '\\' OR a.error LIKE ? ESCAPE '\\' OR a.cause LIKE ? ESCAPE '\\' OR a.solution LIKE ? ESCAPE '\\')` +
        tagClause('a.tags', labels) +
        ' LIMIT 12',
    )
    const scored = new Map<number, { row: AttributionRow; score: number }>()
    // Non-overlapping windows: overlapping ones all land on the same word (PROMISE-1 scored 4 against a row that merely contains Promise), so they are one piece of evidence, not four.
    //
    // A window that reaches a handful of rows is a coincidence; one that reaches half the table is
    // boilerplate (`erro`, `http`, `t: `) and is not evidence at all. Skipping the boilerplate is what keeps
    // a pasted line from matching three unrelated rows on its punctuation alone.
    let informative = 0
    for (let i = 0; i + 4 <= term.length; i += 4) {
      const piece = `%${term.slice(i, i + 4).replace(/[\\%_]/g, (m) => '\\' + m)}%`
      const found = probe.all(piece, piece, piece, piece, piece, piece, ...labels) as unknown as AttributionRow[]
      if (found.length === 0 || found.length > 4) continue
      informative += 1
      for (const r of found) {
        const seen = scored.get(r.id) ?? { row: r, score: 0 }
        seen.score += 1
        scored.set(r.id, seen)
      }
    }
    // The more of the sentence was usable evidence, the more of it has to agree: two windows are enough for
    // a short rewritten phrase, while a longer input that shares only two of its six informative windows is
    // another sentence that happens to use the same words.
    const needed = Math.max(2, Math.ceil(informative / 2))
    const best =
      informative >= 2
        ? [...scored.values()]
            .filter((v) => v.score >= needed && v.score / informative >= 0.5)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3)
        : []
    // The four-character channel has its own evidence floor: a window only counts if at least half of the
    // informative windows agree. This is a per-channel floor, not the suggestion threshold above.
    if (best.length) {
      return finish(
        db,
        hydrateRows(best.map((v) => v.row)),
        'fuzzy',
        count,
        new Map(best.map((v) => [Number(v.row.id), roundedScore(v.score / informative)])),
      )
    }
  }

  return { hit: false, entries: [], match: 'none' }
}

function isVariableToken(token: string): boolean {
  return (
    /^\d+$/.test(token) ||
    /^[0-9a-f]{8,}$/i.test(token) ||
    /^\d+(?:\.\d+)+$/.test(token) ||
    /\.(?:hap|hsp|app|so|abc|json|png|jpe?g|log|txt|yml)$/i.test(token) ||
    /[\\/]/.test(token)
  )
}

function logTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^0-9a-z\u4e00-\u9fff]+/)
    .filter((token) => token.length >= 4 && !isVariableToken(token))
}

function haystack(row: AttributionRow): string {
  return [row.error, row.cause, row.solution].join(' ').toLowerCase()
}

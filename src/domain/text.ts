/**
 * The wording with the parts that change between runs taken out.
 *
 * The same reduction the identity uses, exposed for the one other place that compares two wordings: a query
 * that arrives with a UDID, a path or a `报错：` wrapper should still reach the row that carries the bare
 * sentence. It keeps the text readable -- it is handed back to SQL, not hashed.
 */

function normalize(text: string): string {
  return text
    .replace(/\u001B\[[0-9;]*[A-Za-z]/g, ' ')
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+/g, ' ')
}

/** A dropped run becomes a control character, so it never collides with real text. */
const MASK = '\u0001'

function scrub(text: string): string {
  return (
    text
      // A labelled id takes its label with it: `UDID 3f2b…` is the id, not the word "UDID".
      .replace(/\b(?:udid|sn|serial(?:no|number)?|device\s*id)\s*[:：=]?\s*[0-9a-z][0-9a-z-]{5,}\b/gi, MASK)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, MASK)
      .replace(/\b[0-9a-f]{16,}\b/gi, MASK)
      // A shorter mixed hex id -- `3f2b9c7e1a`, a UDID fragment a device prints without dashes. Letters and
      // digits together are what tells it from a bare number, and bare numbers stay: `9568337` and `9568338`
      // are two different install failures.
      .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, MASK)
      .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(?::\d{2})?/gi, MASK)
      .replace(/(?:[a-z]:)?[\\/][^\s,;:)'"]+/gi, MASK)
  )
}

/**
 * A wrapper that describes the event, not the fault.
 *
 * `安装失败：签名不一致` and `签名不一致` are one fault, and only the second names it. A wording that is
 * *only* the wrapper is left alone -- stripping it would leave nothing to compare.
 */
const WRAPPER =
  /^(?:安装失败|安装异常|构建失败|编译失败|运行失败|启动失败|加载失败|报错|错误|异常|失败|error|failed|failure|exception)\s*[:：,，\-]\s*/i

function core(text: string): string {
  let out = text.trim()
  for (;;) {
    const next = out.replace(WRAPPER, '').trim()
    if (next === out || next === '') return out
    out = next
  }
}

/** An empty square pair a shape keeps, parked out of the bracket collapse below. */
const EMPTY_SQUARE = '\u0002'

/**
 * The masking kernel shared by display and matching: no edge punctuation is removed.
 *
 * A matching shape keeps the brackets a status marker carries (`[Empty]` stays `[Empty]`) and the
 * `[]` of an array type (`string[]` must not read as `string`), while the display form drops them;
 * everything before that trim -- ANSI, smart quotes, secrets, UDIDs, paths, timestamps -- is identical, so
 * the two never drift apart.
 * @param text - what the caller typed or stored.
 * @param options - `keepEmptySquareBrackets` parks every `[]` before the empty-bracket collapse and puts it
 *   back afterwards. The default is the old display behaviour, byte for byte.
 */
function maskLine(text: unknown, options: { keepEmptySquareBrackets?: boolean } = {}): string {
  const keep = options.keepEmptySquareBrackets === true
  const source = keep ? String(text ?? '').replace(/\[\s*\]/g, EMPTY_SQUARE) : String(text ?? '')
  const masked = scrub(core(normalize(source)))
    .replace(/\u0001/g, ' ')
    // A dropped part often leaves its brackets behind: `依赖版本冲突 (D:/x/build)` must read as the bare
    // sentence, not as `依赖版本冲突 ( )`.
    .replace(/[（(【[][\s]*[)）】\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return keep ? masked.split(EMPTY_SQUARE).join('[]') : masked
}

export function maskedText(text: unknown): string {
  return maskLine(text)
    .replace(/^[\s,，;；:：.。·\-()（）[\]【】{}]+|[\s,，;；:：.。·\-()（）[\]【】{}]+$/g, '')
    .trim()
}

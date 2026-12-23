import { styles } from './style.js'
import { colors } from './components.js'
import { FIELD } from './features/labels.js'
import { addedStepsOf, touchedPill } from './panel-shared.js'
import type { Card, DomEvent } from './panel-shared.js'
const { createElement: h, useState } = require('react')

function sourceOf(value: unknown): { label: string; href: string; full: string } {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { label: '人工确认', href: '', full: '' }
  // Two entries begin with a 未完全核实 marker and only then name their document. The marker is not a
  // source, so it is peeled off before the URL is read -- and carried into the label, because a reader
  // is entitled to know the entry was not fully checked.
  const marked = raw.startsWith('未完全核实')
  const text = marked ? raw.replace(/^未完全核实\s*·?\s*/, '') : raw
  const first = text.split(' · ')[0].trim()
  const prefix = marked ? '未完全核实 · ' : ''
  if (!/^https?:\/\//i.test(first)) {
    return { label: raw.length > 40 ? raw.slice(0, 40) + '…' : raw, href: '', full: raw }
  }
  try {
    const parts = new URL(first).pathname.split('/').filter(Boolean)
    return { label: prefix + (parts.slice(-2).join('/') || new URL(first).hostname), href: first, full: raw }
  } catch {
    return { label: raw, href: '', full: raw }
  }
}

export function EntryTable({
  entry: e,
  actions,
  onCollapse,
  onEditField,
  editFieldTitle,
  onDiscard,
}: {
  entry: Card
  actions?: unknown
  onCollapse?: () => void
  /** Clicking the wording, cause or solution opens the one form at the top, seeded from this row. */
  onEditField?: () => void
  /** What that click says it does. */
  editFieldTitle?: string
  /**
   * Throw the waiting increment away. Drawn beside the divider it undoes, not in the bulk bar: the
   * increment is one thing, and the reader who wants it gone is looking straight at it. Absent where no
   * increment can be discarded (the book's own list), so the button never offers an action that is not there.
   */
  onDiscard?: () => void
}) {
  /** What a double click on a value cell promises; each list says where its editor opens. */
  const fieldTitle = editFieldTitle ?? '双击编辑这项内容'
  /** The row just copied, so its button can say so for a moment. */
  const [copied, setCopied] = useState('')
  const [copyFailed, setCopyFailed] = useState(false)
  const put = (text: string, key: string) => {
    setCopyFailed(false)
    try {
      Promise.resolve(navigator.clipboard.writeText(text))
        .then(() => {
          setCopied(key)
          setTimeout(() => setCopied((v: string) => (v === key ? '' : v)), 1500)
        })
        .catch(() => setCopyFailed(true))
    } catch {
      setCopyFailed(true)
    }
  }
  const copy = () => {
    const solution: string[] = Array.isArray(e.solution) ? e.solution : []
    put(solution.map((s, i) => `${i + 1}. ${s}`).join('\n'), 'solution:' + e.id)
  }
  const source = sourceOf(e.source)
  /**
   * One wording per line, numbered when there is more than one.
   *
   * The numbers belong to the content: each line is a separate phrasing a lookup must answer, so a reader
   * counting them is reading the row, not a layout position. A single wording stays unnumbered.
   */
  const wordings = (error: unknown) => {
    // The line breaks are the source of truth: a row stores one wording per line, so the ordinal is just the
    // line's position. Blank lines (a trailing newline, a spacer someone left) are not wordings and are dropped
    // before numbering, or the count would show a last item with nothing in it.
    const lines = String(error ?? '')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
    if (lines.length <= 1) return lines[0] ?? ''
    // The ordinal is a marker, not part of the error text: the accent colour keeps it from being read as
    // something the toolchain printed.
    return lines.map((line, index) =>
      h(
        'div',
        { key: index, style: styles.solutionRow },
        h('span', { style: { color: colors.accent, fontWeight: 600, marginRight: 4 } }, `${index + 1}.`),
        line,
      ),
    )
  }
  /** A cause is read as numbered points too, matching its line editor; one line still gets its number. */
  const causeLines = (cause: unknown) => {
    const lines = String(cause ?? '')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
    return lines.map((line, index) =>
      h(
        'div',
        { key: index, style: styles.solutionRow },
        h('span', { style: { color: colors.accent, fontWeight: 600, marginRight: 4 } }, `${index + 1}.`),
        line,
      ),
    )
  }
  /**
   * Solutions read as an ordered procedure. The ordinal is drawn rather than left to the list marker, so it takes
   * the same accent colour as the wording numbers and sits inside the monospace block instead of outside it.
   * @param extra - style merged into the list.
   * @param fresh - the solution a waiting proposal would add; those are drawn in the accent so the reader sees
   * which lines are new without losing where they land in the procedure.
   */
  const numberedSolution = (
    solution: string[],
    extra: Record<string, unknown> = {},
    options: { start?: number; fresh?: Set<string>; struck?: Set<string> } = {},
  ) => {
    const start = options.start ?? 0
    const fresh = options.fresh
    const struck = options.struck
    return h(
      'ol',
      { style: { ...styles.solution, margin: 0, ...extra } },
      solution.map((step, index) => {
        const removed = struck !== undefined && struck.has(step)
        return h(
          'li',
          { key: index, style: { ...styles.solutionRow, listStyle: 'none' } },
          h('span', { style: { color: colors.accent, fontWeight: 600, marginRight: 4 } }, `${start + index + 1}.`),
          removed
            ? h('span', { style: { textDecoration: 'line-through', color: colors.faint } }, step)
            : fresh !== undefined && fresh.has(step)
              ? h('span', { style: { color: colors.accent } }, step)
              : step,
        )
      }),
    )
  }
  // The row's labels live in one text: every line is a label, drawn as the reader typed it, in the order they
  // put it -- the first line first, because that is the one they ranked highest. Without this a label a
  // proposal or an import wrote would be stored, searchable, and invisible.
  const labelLines = String(e.tags ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^api\s*\d+$/i.test(line))
  const firstLabel = labelLines[0] ?? ''
  const extraLabels = labelLines.slice(1).filter((line, index, all) => all.indexOf(line) === index)
  // When the content last changed, as the row's first pill: the list is ordered by entry recency, so this is
  // not an ordering key -- it answers "how stale is this conclusion" while the row is open. Hits do not move
  // it: a lookup writes hit_count only, so the number counts edits, not use. The
  // pill carries the bare instant: a word in front of it would only repeat what the tooltip already says.
  //
  // Every row carries it on the labels line, confirmed or waiting -- one place for the instant, no row of its own.
  const touched = touchedPill(e)
  const tagRow = h(
    'div',
    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
    touched,
    // Next on purpose: every row has a hit count and its width barely moves, so it anchors the row's left
    // edge; the labels after it are words of any length, and leading with one would make the column ragged.
    h('span', { style: styles.pill, title: `被查询命中 ${e.hitCount} 次` }, `${e.hitCount} 次`),
    firstLabel ? h('span', { style: styles.pill, title: FIELD.domain }, firstLabel) : null,
    ...extraLabels.map((line) => h('span', { key: line, style: styles.pill }, line)),
  )
  // Both label cells fold the row: the index on the left is small, and the labels sit where the eye already
  // is. The values beside them stay selectable, so only the label cell is a control.
  const labelCell = (text: string) =>
    h(
      'th',
      {
        style: { ...styles.tableHead, ...(onCollapse ? { cursor: 'pointer' } : undefined) },
        ...(onCollapse
          ? {
              title: '收起这一条',
              role: 'button',
              tabIndex: 0,
              onClick: onCollapse,
              onKeyDown: (ev: DomEvent) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault?.()
                  onCollapse()
                }
              },
            }
          : undefined),
      },
      text,
    )
  /**
   * A waiting proposal is drawn as the comparison it is: the solution as it stands, a divider, then what the
   * proposal would add.
   *
   * The two lists mean different things to the reader deciding whether to accept. What is above is already
   * answering lookups; what is below answers nothing until a person says so. Folding them into one list with the
   * new lines coloured shows which lines are new but hides that boundary -- and that boundary is the decision.
   * The numbering still runs on across the divider, so the accepted result reads as one procedure: the write
   * appends, it never reorders, so the numbers below cannot be anything else.
   * The card carries both lists, so this is a subtraction done here and nothing extra is stored.
   */
  const solution = Array.isArray(e.solution) ? e.solution.map(String) : []
  const addedSolution = addedStepsOf(solution, e.proposal)
  // The other half of the same waiting change: a wording a model filed against this row. Both live on the one
  // child row, so a proposal here can carry solution, a wording, or both.
  const pendingWording = typeof e.pendingWording === 'string' ? e.pendingWording.trim() : ''
  // Labels a model filed for this row and a person has not accepted. Only additions ever land here: the row's
  // own labels stay exactly where their owner put them.
  const pendingTags = Array.isArray(e.pendingTags) ? e.pendingTags.map(String).filter((label) => label !== '') : []
  // A second diagnosis waiting beside the answer. It replaces the cause when accepted, so it is drawn under the
  // text it would replace rather than as an addition to it.
  const pendingCause = typeof e.pendingCause === 'string' ? e.pendingCause.trim() : ''
  // Evidence waiting beside the answer: accepting fills an empty evidence cell, and never rewrites a confirmed one.
  const pendingEvidence = typeof e.pendingEvidence === 'string' ? e.pendingEvidence.trim() : ''
  // A deletion a model asked for and a person has not accepted: one target per line, `wording:<text>` or
  // `solution:<text>`. A batch is several lines, so each line carries its own kind and is read on its own.
  const deleteTargets = (typeof e.pendingDelete === 'string' ? e.pendingDelete.split(/\r?\n/) : [])
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const cut = line.indexOf(':')
      return cut > 0 && (line.slice(0, cut) === 'solution' || line.slice(0, cut) === 'wording')
        ? { kind: line.slice(0, cut) as 'solution' | 'wording', text: line.slice(cut + 1) }
        : { kind: 'wording' as const, text: line }
    })
    .filter((target) => target.text !== '')
  const deleteWordings = deleteTargets.filter((target) => target.kind === 'wording').map((target) => target.text)
  const deleteSolutions = deleteTargets.filter((target) => target.kind === 'solution').map((target) => target.text)
  const deleteSolutionSet = new Set(deleteSolutions)
  return h(
    'table',
    { style: styles.table },
    h(
      'tbody',
      {},
      h(
        'tr',
        {},
        labelCell('标签'),
        // The value cell folds too: the empty space after the pills is part of the same row, and a click
        // there should not do nothing.
        h(
          'td',
          {
            style: { ...styles.tableCell, ...(onCollapse ? { cursor: 'pointer' } : undefined) },
            ...(onCollapse ? { onClick: onCollapse, title: '收起这一条' } : undefined),
          },
          tagRow,
          pendingTags.length > 0
            ? h(
                'div',
                {},
                h(
                  'div',
                  {
                    style: { ...styles.smallLine, color: colors.faint },
                  },
                  h('span', { style: { flex: '0 0 auto' } }, '新增标签'),
                  // Right beside the words, not at the far end: the button belongs to this label, and the
                  // rule fills whatever is left. One step down in size, because it sits inside a row.
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这几条待确认的标签，原有标签不受影响',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                  ...pendingTags.map((label, i) => h('span', { key: `pending-tag-${i}`, style: styles.pill }, label)),
                ),
              )
            : null,
          // A waiting deletion: the line it would take, struck through, so the reader sees the loss before
          // accepting it. Only a wording is drawn here; a solution waits in the solutions cell below.
          deleteWordings.length > 0
            ? h(
                'div',
                {},
                h(
                  'div',
                  { style: { ...styles.smallLine, color: colors.faint } },
                  h('span', { style: { flex: '0 0 auto' } }, '删除问法'),
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这条待确认的删除，不会删除已有的原始错误',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                ),
                ...deleteWordings.map((text, i) =>
                  h(
                    'code',
                    {
                      key: `delete-wording-${i}`,
                      style: { ...styles.chipFull, textDecoration: 'line-through' },
                      title: `采纳后删除：${text}`,
                    },
                    text,
                  ),
                ),
              )
            : null,
        ),
      ),
      h(
        'tr',
        {},
        // The wording is the row's identity: there is no separate code line any more.
        labelCell('原始错误'),
        h(
          'td',
          {
            style: { ...styles.tableCell, ...(onEditField ? { cursor: 'text' } : undefined) },
            ...(onEditField ? { onDoubleClick: onEditField, title: fieldTitle } : undefined),
          },
          // The raw wording stays alone here, so the exact line can still be copied into a log search.
          e.error ? h('code', { style: styles.chipFull, title: e.error }, wordings(e.error)) : null,
          // A wording a model filed and a person has not accepted. Drawn the way a waiting step is drawn: a
          // divider, then what would join the list. Without it the change sits in the queue as a row that looks
          // empty, because its wording is not one of the row's own yet.
          pendingWording
            ? h(
                'div',
                {},
                h(
                  'div',
                  {
                    style: { ...styles.smallLine, color: colors.faint },
                  },
                  h('span', { style: { flex: '0 0 auto' } }, '新增问法'),
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这条待确认的问法，不影响已有的原始错误',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                ),
                h('code', { style: styles.chipFull, title: pendingWording }, pendingWording),
              )
            : null,
        ),
      ),
      h(
        'tr',
        {},
        h('th', { style: styles.tableHead }, FIELD.cause),
        h(
          'td',
          {
            style: { ...styles.tableCell, ...(onEditField ? { cursor: 'text' } : undefined) },
            ...(onEditField ? { onDoubleClick: onEditField, title: fieldTitle } : undefined),
          },
          causeLines(e.cause),
          // A second diagnosis waiting for a person, drawn the way a waiting solution is: a divider, then what
          // would replace the text above. It is not appended like a label or a wording -- a lookup answers with
          // one conclusion, so accepting this one is what "覆盖" means, and discarding it keeps the old.
          pendingCause
            ? h(
                'div',
                {},
                h(
                  'div',
                  { style: { ...styles.smallLine, color: colors.faint } },
                  h('span', { style: { flex: '0 0 auto' } }, '待确认原因'),
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这条待确认的原因，原有故障原因不受影响',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                ),
                h('div', { style: { marginTop: 2 } }, causeLines(pendingCause)),
              )
            : null,
        ),
      ),
      h(
        'tr',
        {},
        h('th', { style: styles.tableHead }, FIELD.solution),
        h(
          'td',
          {
            style: { ...styles.tableCell, ...(onEditField ? { cursor: 'text' } : undefined) },
            ...(onEditField ? { onDoubleClick: onEditField, title: fieldTitle } : undefined),
          },
          h(
            'div',
            {},
            // Two blocks, one divider. Above is the solution as it stands today; below is what the proposal
            // would add. Drawn as separate lists rather than one coloured list because the reader's first
            // question is "how far does the current answer reach?" -- a highlight inside one list answers
            // "which lines are new" but leaves that edge invisible.
            deleteSolutions.length > 0
              ? h(
                  'div',
                  { style: { ...styles.smallLine, color: colors.faint } },
                  h('span', { style: { flex: '0 0 auto' } }, '删除步骤'),
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这条待确认的删除，不会删除已有的解决方案',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                )
              : null,
            solution.length > 0
              ? numberedSolution(solution, {}, { struck: deleteSolutionSet })
              : addedSolution.length > 0
                ? null
                : h('span', { style: styles.faint }, '暂无步骤'),
            addedSolution.length > 0
              ? h(
                  'div',
                  {
                    style: { ...styles.smallLine, color: colors.faint },
                  },
                  h('span', { style: { flex: '0 0 auto' } }, '新增改动'),
                  // Beside the thing it removes: one click, no confirmation. Nothing that is on file is at
                  // stake -- only the increment, which a caller can propose again.
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这段待确认的改动，已有步骤不受影响',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  // The rule fills whatever is left, so the label and the line read as one divider.
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                )
              : null,
            addedSolution.length > 0 ? numberedSolution(addedSolution, {}, { start: solution.length }) : null,
            h(
              'div',
              { style: { ...styles.row, marginTop: 4, marginBottom: 0 } },
              // One action, not two: the solution are what a reader pastes into a terminal or a report.
              // Fixed width: 「已复制」 is one character longer than 「复制」, and a button that grows under
              // the pointer shifts the row at the moment the click lands.
              h(
                'button',
                {
                  style: {
                    ...styles.btn,
                    width: 64,
                    boxSizing: 'border-box',
                    ...(copied === 'solution:' + e.id
                      ? { background: colors.accent, borderColor: colors.accent, color: '#fff' }
                      : undefined),
                  },
                  title: '复制解决方案（含步骤编号）',
                  onClick: (ev: DomEvent) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation()
                    copy()
                  },
                },
                copied === 'solution:' + e.id ? '已复制' : '复制',
              ),
              copyFailed ? h('span', { style: styles.faint }, '复制失败，请手动选择文本') : null,
              actions || null,
            ),
          ),
        ),
      ),
      // What the conclusion rests on. A person confirming a model's proposal is judging a claim, and the
      // claim is only checkable if the line it was derived from is on screen. The row is always drawn: a
      // row with nothing there says so, instead of looking like a field the card forgot.
      h(
        'tr',
        {},
        h('th', { style: styles.tableHead }, FIELD.evidence),
        h(
          'td',
          { style: styles.tableCell },
          e.evidence
            ? h('div', { style: { whiteSpace: 'pre-wrap' } }, String(e.evidence))
            : pendingEvidence === ''
              ? h('span', { style: styles.faint }, '无')
              : null,
          pendingEvidence !== ''
            ? h(
                'div',
                {},
                h(
                  'div',
                  { style: { ...styles.smallLine, color: colors.faint } },
                  h('span', { style: { flex: '0 0 auto' } }, '待确认依据'),
                  onDiscard
                    ? h(
                        'button',
                        {
                          style: { ...styles.btnText, color: colors.danger, flex: '0 0 auto' },
                          title: '忽略这条待确认的依据，原有依据不受影响',
                          onClick: (ev: DomEvent) => {
                            if (ev && ev.stopPropagation) ev.stopPropagation()
                            onDiscard()
                          },
                        },
                        '忽略',
                      )
                    : null,
                  h('span', { style: { flex: 1, height: 1, background: 'rgba(127,127,127,0.3)' } }),
                ),
                h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 2 } }, pendingEvidence),
              )
            : null,
        ),
      ),
      h(
        'tr',
        {},
        h('th', { style: styles.tableHead }, FIELD.source),
        h(
          'td',
          { style: styles.tableCell },
          source.href === ''
            ? source.label
            : h(
                'a',
                {
                  href: source.href,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: 'inherit', textDecoration: 'underline' },
                  title: source.full,
                  onClick: (ev: DomEvent) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation()
                  },
                },
                source.label,
              ),
        ),
      ),
    ),
  )
}

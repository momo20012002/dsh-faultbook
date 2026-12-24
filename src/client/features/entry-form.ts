import { styles } from '../style.js'
import { colors } from '../components.js'
import { h } from '../h.ts'
import { FIELD } from './labels.js'
import { StepsEditor } from './solution-editor.js'
import { cleanSteps } from './solution.js'
import type { DomEvent } from '../panel-shared.js'
import { Area } from './area.js'
import type { EntryFields, EntryFormProps } from './entry-form-state.js'
import { formErrors } from './entry-form-state.js'

const { useMemo, useRef, useState } = require('react')

/**
 * The card the one editor is drawn as, at its fixed place above the list.
 *
 * There is only this one look: adding, editing a row and answering a question all draw it, so the three
 * entrance points cannot drift apart in appearance. The grid inside it takes the lighter border, so the frame
 * reads as the outer surface and the table as the content; the card's title is inside, and the keyboard hint
 * shares the footer line with the actions.
 */
const EMBEDDED_BOX = {
  background: colors.bg2,
  border: '1px solid rgba(127,127,127,.45)',
  borderRadius: 6,
  padding: 8,
  marginTop: 8,
}

/**
 * `width: '1%'` plus `nowrap` shrinks the label column onto its longest field name -- 原始错误, 解决方案 and so
 * on -- and lets the content column take everything else. A fixed width would either clip a longer label or
 * leave a gutter the content cannot use.
 */
const EMBEDDED_HEAD = {
  ...styles.tableHead,
  width: '1%',
  color: colors.faint,
  background: 'transparent',
  opacity: 1,
}

const EMBEDDED_BAR = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  marginTop: 8,
  paddingTop: 6,
  justifyContent: 'flex-end',
}

/** One field's complaint, under the box it is about. */
function FieldError({ text }: { text?: string }) {
  if (!text) return null
  return h('div', { role: 'alert', style: { fontSize: 11, color: colors.danger, marginTop: 3 } }, text)
}

function TagChipRow(props: {
  labels: string[]
  typing: string
  typingRef: unknown
  onLabel: (index: number, text: string) => void
  onLabelKey: (e: DomEvent) => void
  onLabelDone: (label: string, text: string) => void
  onRemove: (label: string) => void
  onTyping: (value: string) => void
  onTypingKey: (e: DomEvent) => void
  placeholder: string
}) {
  const { labels, typing, typingRef } = props
  const chips = labels.map((label: string, index: number) =>
    h(
      'span',
      {
        key: `chip-${index}-${label}`,
        style: { ...styles.pill, display: 'inline-flex', alignItems: 'center', opacity: 1, paddingRight: 4 },
        'data-tag': label,
      },
      h('input', {
        // The box is the chip: it keeps the pill's type and the browser sizes it to its own text, so a label is
        // read and changed in one place, and the row grows with the name as it is typed.
        className: 'fb-field fb-chip',
        style: {
          ...styles.fieldBare,
          display: 'inline-block',
          width: 'auto',
          minWidth: 16,
          padding: 0,
          fontFamily: 'inherit',
          fontSize: 11,
          lineHeight: '17px',
          whiteSpace: 'nowrap',
        },
        'aria-label': `${FIELD.tags}：${label}`,
        title: '点击标签可修改，点击 × 删除',
        value: label,
        onChange: (e: DomEvent) => props.onLabel(index, e.target?.value ?? ''),
        onKeyDown: props.onLabelKey,
        onBlur: (e: DomEvent) => props.onLabelDone(label, e.target?.value ?? ''),
      }),
      h(
        'span',
        {
          style: { marginLeft: 2, opacity: 0.55, fontSize: 12, lineHeight: '17px', cursor: 'pointer' },
          title: `删掉「${label}」`,
          role: 'button',
          'aria-label': `删掉「${label}」`,
          onClick: () => props.onRemove(label),
        },
        '×',
      ),
    ),
  )
  return h(
    'div',
    {},
    // The labels take the row and wrap among themselves; the box that adds one gets a line under them, so a long
    // name never pushes it out of sight and the place to type is always in the same spot.
    chips.length > 0
      ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' } }, ...chips)
      : null,
    h('input', {
      ref: typingRef,
      // The typing box is a chip too, so a new label looks like the ones it joins; it is only on its own line.
      className: 'fb-field fb-chip',
      style: {
        ...styles.fieldBare,
        display: 'block',
        width: '100%',
        minWidth: 96,
        padding: 0,
        marginTop: chips.length > 0 ? 6 : 0,
        fontSize: 12,
        lineHeight: '18px',
      },
      'aria-label': `${FIELD.tags}（继续输入）`,
      placeholder: props.placeholder,
      value: typing,
      onChange: (e: DomEvent) => props.onTyping(e.target?.value ?? ''),
      onKeyDown: props.onTypingKey,
    }),
  )
}

/** The add/edit table: only verified faults, with the classification chosen or typed. */
export function EntryForm(props: EntryFormProps) {
  const { form, editing, dirty, tagHints, formRef, onChange, onCancel, onSave, onSaveToBook } = props
  const solution = cleanSteps(form.solution)
  const [errors, setErrors] = useState({} as Record<string, string>)
  /** The word being typed into the box for a new label. It is not part of the row until Enter settles it. */
  const [draft, setDraft] = useState('')
  /** The second click on 取消: the first one says what dropping the changes would lose. */
  const [leavingArmed, setLeavingArmed] = useState(false)
  const triggerRef = useRef(null)
  const causeRef = useRef(null)
  const evidenceRef = useRef(null)
  const typingRef = useRef(null as unknown)

  const fields = (): EntryFields => {
    return {
      error: form.error,
      cause: form.cause,
      solution: solution,
      tags: form.tags.replace(/\r\n/g, '\n').trim(),
      evidence: form.evidence.trim() || null,
    }
  }

  /**
   * Check the five boxes a save cannot do without, and put the reader in the first one that is wrong.
   *
   * The rules themselves are `formErrors`, where they can be read and tested on their own.
   */
  const submit = () => {
    const found = formErrors(form, solution)
    setErrors(found)
    // The first wrong row, in the order the table draws them.
    const focusOf: Array<[string, unknown]> = [
      ['tags', typingRef],
      ['error', triggerRef],
      ['cause', causeRef],
      ['evidence', evidenceRef],
    ]
    for (const [key, ref] of focusOf) {
      if (found[key] === undefined) continue
      ;(ref as { current?: { focus?: () => void } | null }).current?.focus?.()
      return
    }
    if (Object.keys(found).length > 0) return
    if (editing) onSaveToBook(fields())
    else onSave()
  }

  const leave = () => {
    if (dirty === true && !leavingArmed) {
      setLeavingArmed(true)
      return
    }
    onCancel()
  }

  /**
   * The labels the row holds, one name per line, and the box for the next one.
   *
   * A blank line is a label box being cleared: it keeps its place until it is left, and only then is it dropped,
   * so the box does not vanish from under the pointer, and it is never drawn as a label of its own.
   */
  const raw = form.tags.split(/\r?\n/).map((line: string) => line.trim())
  /**
   * Every line in the box is a label, and the box holds no label of its own.
   *
   * The box is where a *new* name is typed, so nothing in it can be one of the row's labels: one name per line,
   * and a saved row — no trailing newline — is as much a row of labels as one still being written. Keeping the
   * last line back as a draft is what left the last label drawn as a box instead of a chip.
   */
  const done = raw.filter((line: string) => line !== '')
  const held = done
  const typing = draft

  /**
   * Write the labels the row now holds, in order.
   *
   * The box is not part of this: what is being typed lives in the form's own draft, so a label added or changed
   * never moves the caret out of the box the reader is typing in.
   */
  const withLabels = (labels: string[]) => onChange({ tags: labels.join('\n') })

  /**
   * A label chip fills the box.
   *
   * The chip is the label being typed, so it *completes* that line instead of appending another one — otherwise
   * the half-written keyword stays in the box as a stray label. A label already written is left where it is and
   * does not go in twice.
   */
  const addLabel = (label: string, remove = false) => {
    if (remove) {
      // The word being typed is the form's own draft and is not part of the row, so removing a chip leaves it be.
      withLabels(done.filter((line: string) => line !== label))
      return
    }
    if (done.includes(label)) return
    withLabels([...done, label])
  }

  /**
   * Every label sits in a box of its own, so an edit is written straight into the row.
   *
   * A name another label already holds is refused rather than merged: two labels with one name is one label in
   * the row, and one of them would vanish on the next read.
   */
  const editLabel = (index: number, text: string) => {
    const label = done[index]
    if (label === undefined) return
    // Only what the reader typed is compared: an empty box mid-edit is a label being cleared, not one to drop
    // yet — leaving the box is what drops it (`dropEmptyLabel`).
    const next = text.trim()
    if (next === label) return
    if (next !== '' && done.some((line: string, at: number) => at !== index && line === next)) {
      setErrors({ ...errors, tags: `「${next}」已存在` })
      return
    }
    if (errors.tags !== undefined) setErrors({ ...errors, tags: undefined })
    if (next === '') return
    const nextRow = done.map((line: string, at: number) => (at === index ? next : line))
    withLabels(nextRow)
  }

  /**
   * A label box left empty gives up its label, the same as its `×`.
   *
   * Only an empty box drops: a name left in the box is the label the row already holds, so leaving it untouched
   * must not lose it.
   */
  const dropEmptyLabel = (label: string, text: string) => {
    if (text.trim() !== '') return
    const at = done.indexOf(label)
    if (at < 0) return
    withLabels(done.filter((line: string, index: number) => index !== at))
  }

  /**
   * The box for a new name changed.
   *
   * One line is the ordinary case: it is the word being typed and nothing is settled until Enter. A block pasted
   * in arrives as one change holding newlines, and every line in it is a finished label: they settle after the
   * ones already written, in order, and one already there does not go in twice.
   */
  const onTyping = (value: string) => {
    const lines = value.split(/\r?\n/).map((line: string) => line.trim())
    if (lines.length === 1) {
      setDraft(lines[0] ?? '')
      return
    }
    const fresh = lines.filter((line: string) => line !== '' && !done.includes(line))
    setDraft('')
    if (fresh.length === 0) return
    withLabels([...done, ...fresh])
  }

  /**
   * Enter in the box keeps what is in it, if it is a label worth keeping.
   *
   * A name the row already holds is refused: two labels with one name is one label in the row, and the second
   * would vanish on the next read.
   */
  const typeKey = (e: DomEvent) => {
    if (e.key !== 'Enter') return
    e.preventDefault?.()
    commitTyping()
  }

  /** What is in the box becomes a chip of its own, and the box is left empty for the next one. */
  const commitTyping = () => {
    const settled = draft.trim()
    if (settled === '') return
    if (done.includes(settled)) {
      setErrors({ ...errors, tags: `「${settled}」已存在` })
      return
    }
    setDraft('')
    withLabels([...done, settled])
  }

  /**
   * The label chips under the box, filtered by what is being typed.
   *
   * The keyword is the label the reader is writing right now. Recommending is left to the box's own input: the
   * row is read at a glance, and a second wall of buttons under it is not part of what a label row looks like.
   * Matching ignores case, because labels are full of lowercase English (`app`, `dsh-plugin`).
   */
  const hints = useMemo(() => {
    const typed = typing.trim().toLowerCase()
    if (typed === '') return [] as string[]
    return (tagHints ?? [])
      .filter((label: string) => label !== '' && !held.includes(label) && label.toLowerCase().includes(typed))
      .slice(0, 8)
  }, [tagHints, typing, form.tags])

  /**
   * A click anywhere in a value cell puts the caret in its field.
   *
   * What the reader sees as "the box" is the cell — it carries the border. The field inside it is a borderless
   * textarea, and a click on the box's padding reached the cell and focused nothing: no caret, and the report
   * "clicked the empty box, no cursor". This only acts when the click did not land on the field itself, so
   * clicking the text, a chip or an error line keeps its own behaviour.
   */
  const cellFocus = (ev: DomEvent) => {
    if (ev?.target !== ev?.currentTarget) return
    const cell = ev?.currentTarget as { querySelector?: (selector: string) => { focus?: () => void } | null }
    cell?.querySelector?.('textarea, input')?.focus?.()
  }

  return h(
    'div',
    {
      ref: formRef,
      style: EMBEDDED_BOX,
      onKeyDown: (e: DomEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault?.()
          leave()
          return
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault?.()
          submit()
        }
      },
    },
    // The card names itself from inside: there is one editor, and its heading says which of the three ways in
    // the reader is on. The heading folds the card with the panel's own convention -- a click on the title, a
    // 14px muted chevron, `aria-expanded` -- rather than a second kind of toggle invented here.
    h(
      'div',
      { style: { display: 'flex', alignItems: 'baseline', gap: 6 } },
      props.onToggle === undefined
        ? h(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
            h(
              'span',
              { style: { width: 14, flex: '0 0 auto', fontSize: 14, lineHeight: 1, color: colors.muted } },
              props.collapsed === true ? '▸' : '▾',
            ),
            h('span', { style: { fontSize: 13, fontWeight: 600 } }, props.title ?? '编辑条目'),
          )
        : h(
            'button',
            {
              type: 'button',
              'aria-expanded': props.collapsed !== true,
              title: props.collapsed === true ? '展开编辑区' : '收起编辑区',
              onClick: props.onToggle,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                margin: 0,
                padding: 0,
                background: 'transparent',
                border: 0,
                cursor: 'pointer',
                color: 'inherit',
                font: 'inherit',
              },
            },
            h(
              'span',
              { style: { width: 14, flex: '0 0 auto', fontSize: 14, lineHeight: 1, color: colors.muted } },
              props.collapsed === true ? '▸' : '▾',
            ),
            h('span', { style: { fontSize: 13, fontWeight: 600 } }, props.title ?? '编辑条目'),
          ),
      h('span', { style: { ...styles.faint, fontSize: 11 } }, props.note ?? '改动只写入此条目。'),
    ),
    props.collapsed === true
      ? null
      : h(
          'table',
          { style: styles.table },
          h(
            'tbody',
            {},
            h(
              'tr',
              {},
              h('th', { style: EMBEDDED_HEAD }, FIELD.tags),
              h(
                'td',
                { style: styles.tableCell, onClick: cellFocus },
                h(TagChipRow, {
                  labels: done,
                  typing,
                  typingRef,
                  onLabel: editLabel,
                  // Enter leaves the label alone: the box is written as it is typed, so there is nothing to
                  // commit and nothing to lose -- Tab moves to the next box.
                  onLabelKey: (e: DomEvent) => {
                    if (e.key === 'Enter') e.preventDefault?.()
                    else e.stopPropagation?.()
                  },
                  onLabelDone: dropEmptyLabel,
                  onRemove: (label: string) => addLabel(label, true),
                  onTyping,
                  onTypingKey: typeKey,
                  placeholder: '例如：平台:dsh',
                }),
                h(FieldError, { text: errors.tags }),
                hints.length > 0
                  ? h(
                      'div',
                      { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4, alignItems: 'center' } },
                      h('span', { style: { ...styles.faint, fontSize: 11 } }, '推荐标签：'),
                      ...hints.map((label: string) =>
                        h(
                          'button',
                          {
                            key: label,
                            style: { ...styles.pill, cursor: 'pointer' },
                            title: `加上「${label}」`,
                            onClick: () => addLabel(label),
                          },
                          label,
                        ),
                      ),
                    )
                  : null,
              ),
            ),
            h(
              'tr',
              {},
              h('th', { style: EMBEDDED_HEAD }, FIELD.error),
              h(
                'td',
                { style: styles.tableCell, onClick: cellFocus },
                h(StepsEditor, {
                  solution: form.error === '' ? [] : form.error.split(/\r?\n/),
                  label: '原始错误',
                  unit: '条',
                  placeholder: '一行一条错误原文，可直接粘贴日志',
                  inputRef: triggerRef,
                  onChange: (next: string[]) => onChange({ error: next.join('\n') }),
                }),
                h(FieldError, { text: errors.error }),
              ),
            ),
            h(
              'tr',
              {},
              h('th', { style: EMBEDDED_HEAD }, FIELD.cause),
              h(
                'td',
                { style: styles.tableCell, onClick: cellFocus },
                h(StepsEditor, {
                  solution: form.cause === '' ? [] : form.cause.split(/\r?\n/),
                  label: FIELD.cause,
                  unit: '条',
                  placeholder: '是什么导致的',
                  inputRef: causeRef,
                  onChange: (next: string[]) => onChange({ cause: next.join('\n') }),
                }),
                h(FieldError, { text: errors.cause }),
              ),
            ),
            h(
              'tr',
              {},
              h('th', { style: EMBEDDED_HEAD }, FIELD.solution),
              h(
                'td',
                { style: styles.tableCell },
                h(StepsEditor, {
                  solution: form.solution,
                  label: FIELD.solution,
                  invalid: errors.solution !== undefined,
                  onChange: (next: string[]) => onChange({ solution: next }),
                }),
                h(FieldError, { text: errors.solution }),
              ),
            ),
            h(
              'tr',
              {},
              h('th', { style: EMBEDDED_HEAD }, FIELD.evidence),
              h(
                'td',
                { style: styles.tableCell, onClick: cellFocus },
                h(Area, {
                  value: form.evidence,
                  minRows: 1,
                  inputRef: evidenceRef,
                  label: FIELD.evidence,
                  // No promise about emptiness: the box is required now, and the hint only says what belongs in it.
                  placeholder: '出自哪份日志、实验或文档',
                  invalid: errors.evidence !== undefined,
                  onChange: (value: string) => onChange({ evidence: value }),
                }),
                h(FieldError, { text: errors.evidence }),
              ),
            ),
          ),
        ),
    props.collapsed === true
      ? null
      : h(
          'div',
          { style: EMBEDDED_BAR },
          h(
            'button',
            {
              style: styles.btn,
              title: leavingArmed
                ? '放弃未保存的改动并关闭'
                : dirty === true
                  ? '有未保存的改动，再次点击将放弃并关闭'
                  : '不保存并关闭表单',
              onClick: leave,
            },
            leavingArmed ? '放弃修改' : '取消',
          ),
          h(
            'button',
            {
              style: { ...styles.btn, background: colors.accent, borderColor: colors.accent, color: '#fff' },
              title: '保存（Ctrl+Enter）',
              onClick: submit,
            },
            '保存',
          ),
        ),
  )
}

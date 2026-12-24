import { styles } from '../style.js'
import { colors } from '../components.js'
import { dataBlockChevron, rowButton } from './data-block.js'
import { h } from '../h.ts'
import { stamp } from './format.js'
import type { DomEvent } from '../panel-shared.js'

/** One saved commit, as the host lists it. */
export interface VersionRow {
  rev: string
  at: number
  note?: string
  /** Rows added / changed / removed against the previous version; absent when that version was not measured. */
  added?: number
  changed?: number
  removed?: number
}

/** The change a version carries, in the same words the note uses; empty when it changed nothing. */
function deltaOf(row: VersionRow): string {
  const parts: string[] = []
  if ((row.added ?? 0) > 0) parts.push('新增 ' + row.added)
  if ((row.changed ?? 0) > 0) parts.push('修改 ' + row.changed)
  if ((row.removed ?? 0) > 0) parts.push('删除 ' + row.removed)
  return parts.join(' · ')
}

export interface VersionSectionProps {
  versions: VersionRow[]
  open: boolean
  /** The commit the reader has picked; empty when nothing is picked and no detail box is drawn. */
  selectedRev: string
  onSelect: (rev: string) => void
  /** The commit the second click would restore; empty when nothing is armed. */
  restorePick: string
  /** A restore is running: every row waits for it. */
  restoreBusy?: boolean
  /** What the reader has typed for the next commit. It is required: an empty one cannot be committed. */
  note: string
  onNote: (value: string) => void
  /** The measured sentence for the field, and whether the book differs from HEAD at all. One diff on the host. */
  suggested: string
  changed: boolean
  /** A commit is running: the field and the button wait together, so one click cannot become two commits. */
  snapBusy?: boolean
  /**
   * The branch HEAD is on: empty for a detached head, absent when git could not answer. The panel only reads
   * it; creating, switching and merging branches is the reader's own git work.
   */
  branch?: string
  onToggle: () => void
  onRestore: (rev: string) => void
  onCommit: () => void
}

/** The commit field: one line, full width, and the same box whether it is empty or filled. */
const FIELD = {
  width: '100%',
  height: 28,
  fontFamily: 'inherit',
  fontSize: 13,
  color: 'inherit',
  padding: '0 8px',
  borderRadius: 5,
  border: '1px solid rgba(127,127,127,0.45)',
  background: 'transparent',
  boxSizing: 'border-box' as const,
  display: 'block',
  marginBottom: 0,
  caretColor: 'var(--dsw-alias-brand-primary, #4f6ef7)',
}

/** The commit action: full width under the field, one box, never greyed out for an empty note. */
const COMMIT = {
  width: '100%',
  height: 28,
  marginTop: 8,
  fontSize: 13,
  fontFamily: 'inherit',
  borderRadius: 5,
  border: '1px solid rgba(127,127,127,0.45)',
  background: 'transparent',
  color: 'inherit',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
}

/** One row's box, shared by every state: selecting only repaints the background, never the layout. */
const ROW_BOX = {
  boxSizing: 'border-box' as const,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  // 20px of type plus 4px above and below. No left inset: the 22 that used to be here carried on the
  // 14px chevron column plus its 8px gap, to line a row's text up with the fold's arrow — and the fold itself
  // has gone back to 0, so the 22 was left as a bare offset. The card's own 9px padding keeps text off its edge.
  minHeight: 28,
  padding: '4px 8px 4px 0',
}

/** The picked row's wash. No rounding: the row is a line in a list, not a card. */
const SELECTED_BG = 'rgba(79,110,247,.10)'

/** The full note is clamped to three lines in the detail box; everything after that is still in the tooltip. */
const CLAMP = {
  display: '-webkit-box',
  WebkitLineClamp: 3,
  WebkitBoxOrient: 'vertical' as const,
  overflow: 'hidden',
}

const HASH_FONT = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }

/** The labels the restore action can wear; all of them share one grid cell, so the box is as wide as the longest. */
const RESTORE_LABELS = ['确认回退', '回退中…', '回退'] as const

/**
 * The one control in the detail box: 回退, then 确认回退, then nothing for eight seconds.
 *
 * The three labels are stacked invisibly in the same cell rather than sized by the visible text: switching to
 * 回退中… must not make the button wider. No pixel width to keep in sync.
 */
function restoreButton(busy: boolean, armed: boolean, rev: string, onRestore: (rev: string) => void) {
  const active = busy ? '回退中…' : armed ? '确认回退' : '回退'
  return rowButton(active, {
    danger: armed || busy,
    disabled: busy,
    title: armed ? '再次点击确认回退；8 秒内未确认将自动取消' : `回退到 ${rev} 这一版，覆盖当前手册`,
    // The visible label and its tooltip cannot be reached by a screen reader, so the consequence goes here too.
    ariaLabel: armed ? '确认回退，8 秒内未确认将自动取消' : undefined,
    content: h(
      'span',
      { style: { display: 'grid', alignItems: 'center' } },
      ...RESTORE_LABELS.map((label) =>
        h(
          'span',
          {
            key: label,
            'aria-hidden': label === active ? undefined : true,
            style: { gridArea: '1 / 1', visibility: label === active ? 'visible' : 'hidden', whiteSpace: 'nowrap' },
          },
          label,
        ),
      ),
    ),
    onClick: () => onRestore(rev),
  })
}

/**
 * The 提交 block: a standing commit field, its action, and the 提交历史 fold below.
 *
 * One shape, copied from the editor's commit box: the sentence that names this commit is written where it is
 * read, so it is on screen before 提交 is pressed rather than behind a second click. The note is optional and
 * the button looks the same either way; only a running commit changes anything (the whole group dims and both
 * controls wait). Ctrl / ⌘ + Enter commits, Esc clears what was typed.
 *
 * The list is one row per commit, one line: the time first, then the note, with the hash kept off screen — it
 * lives in the row's title. Pressing a row picks it (pressing it again unpicks it) and the detail box below the
 * list shows that commit in full, with the only control in the block: 回退, which asks for a second click.
 */
export function VersionSection(props: VersionSectionProps) {
  const {
    versions,
    open,
    selectedRev,
    onSelect,
    restorePick,
    restoreBusy = false,
    note,
    onNote,
    suggested,
    changed,
    snapBusy = false,
    branch,
    onToggle,
    onRestore,
    onCommit,
  } = props
  const none = versions.length === 0
  const selected = versions.find((row) => row.rev === selectedRev)
  const selectedNote = String(selected?.note ?? '').trim()
  // The detail box: the picked commit in full, and the block's only control. Nothing is drawn until a row is
  // picked, so the closed state is the list plus one line.
  const detail = !selected
    ? null
    : h(
        'div',
        {
          style: {
            boxSizing: 'border-box' as const,
            // A face of its own, one step above the panel: without it the box read as another row of the list.
            background: colors.bg2,
            border: '1px solid rgba(127,127,127,0.22)',
            borderRadius: 6,
            // The box has a face of its own, so its text keeps 8 off every edge. It is not lined up with the
            // list's text column: a box's inner padding wins over a cross-element left line, and text touching
            // its own frame looks far worse than 8px off the rows.
            padding: '8px 8px 8px 8px',
            marginTop: 6,
          },
        },
        // `git show` order: the commit first, what it says underneath. The time is not repeated here — the list
        // row above already shows it.
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', minHeight: 20 } },
          h('span', { style: { ...HASH_FONT, fontSize: 11, lineHeight: '20px', color: colors.faint } }, selected.rev),
          h(
            'span',
            { key: 'restore', style: { marginLeft: 'auto', display: 'flex' } },
            restoreButton(restoreBusy, restorePick === selected.rev, selected.rev, onRestore),
          ),
        ),
        selectedNote !== ''
          ? h('div', { style: { fontSize: 13, lineHeight: '20px', marginTop: 4, ...CLAMP } }, selectedNote)
          : h(
              'div',
              { style: { fontSize: 11, lineHeight: '20px', color: colors.faint, marginTop: 4 } },
              '本次提交未填写提交说明',
            ),
      )
  const commit = () => {
    if (canCommit) onCommit()
  }
  // One rule for both the button and the shortcut: the note is required, and a book that matches HEAD has nothing
  // to say. The button keeps its action name and greys out; the reason lives in its tooltip and, for the note,
  // on the line under it.
  const canCommit = changed && note.trim() !== '' && !snapBusy
  const hint = changed && note.trim() === '' ? '请填写本次提交说明' : ''
  const actionLabel = snapBusy ? '提交中…' : '提交'
  const actionTitle = !changed
    ? '手册与上次提交相同'
    : note.trim() === ''
      ? '请填写本次提交说明'
      : '将当前手册的完整内容保存为一次提交'
  // The field starts empty; 生成 fills it from the measurement, × empties it again. With nothing changed there is
  // no 生成 at all — the field has nothing to offer and 提交 is disabled anyway.
  const tail = snapBusy ? '' : note !== '' ? '×' : changed && suggested !== '' ? '生成' : ''
  return h(
    'div',
    {},
    // 提交 · <branch>: the branch is a caption on the title, not a control and not a pill. A failed read has no
    // branch to name, and then the dot goes with it.
    h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 22, margin: '2px 0 0', paddingRight: 8 },
      },
      h('span', { style: { fontSize: 13, fontWeight: 600, letterSpacing: 0.3, lineHeight: '18px' } }, '提交'),
      branch === undefined
        ? null
        : [
            h('span', { key: 'dot', style: { fontSize: 11, color: 'rgba(148,148,160,0.45)' } }, '·'),
            h(
              'span',
              {
                key: 'branch',
                title: '面板只显示当前分支的提交；其他分支操作请在外部完成',
                style: {
                  fontSize: 11,
                  color: colors.faint,
                  lineHeight: '16px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: '45%',
                },
              },
              branch === '' ? '未在分支上' : branch,
            ),
          ],
    ),
    // The commit group. The action waits until the note says something and the book has changed; a running commit
    // dims the group and disables both controls at once. The block title names the field; a second label line would
    // only repeat it, so the name lives on the control itself.
    h(
      'div',
      { style: { padding: '6px 8px 0 0', ...(snapBusy ? { opacity: 0.5 } : undefined) } },
      h(
        'div',
        { style: { position: 'relative', display: 'flex' } },
        h('input', {
          className: 'fb-commit-field',
          style: { ...FIELD, paddingRight: tail === '' ? 8 : 40 },
          value: note,
          placeholder: '例如：新增 1 条，修改 1 条',
          title: '提交说明',
          'aria-label': '本次提交的说明',
          disabled: snapBusy,
          onInput: (e: DomEvent) => onNote(String(e.target?.value ?? '')),
          onKeyDown: (e: DomEvent) => {
            if (e.key === 'Escape') {
              e.preventDefault?.()
              onNote('')
              return
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault?.()
              commit()
            }
          },
        }),
        // The field's tail: 生成 while it is empty, × once it has something. Same place and size as the filter's
        // clear button; the sentence it fills is editable the moment it lands.
        tail === ''
          ? null
          : h(
              'button',
              {
                style: {
                  position: 'absolute',
                  right: 4,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  border: 'none',
                  background: 'transparent',
                  color: colors.faint,
                  cursor: 'pointer',
                  padding: '0 4px',
                  fontSize: 11,
                  lineHeight: 1,
                  fontFamily: 'inherit',
                },
                title: tail === '生成' ? '根据当前改动生成提交说明，可修改' : '清空这一版的说明',
                'aria-label': tail === '生成' ? '生成说明' : '清空说明',
                onClick: () => onNote(tail === '生成' ? suggested : ''),
              },
              tail,
            ),
      ),
      h(
        'button',
        {
          style: {
            ...COMMIT,
            cursor: canCommit ? 'pointer' : 'not-allowed',
            opacity: canCommit ? 1 : 0.5,
          },
          disabled: !canCommit,
          title: actionTitle,
          onClick: commit,
        },
        actionLabel,
      ),
      hint === ''
        ? null
        : h('div', { style: { fontSize: 11, lineHeight: '16px', color: colors.faint, marginTop: 6 } }, hint),
    ),
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          minHeight: 26,
          padding: '1px 8px 1px 0',
          marginTop: 12,
          cursor: 'pointer',
        },
        role: 'button',
        'aria-expanded': open,
        title: open ? '收起提交历史' : '查看提交历史，可回退到某个版本',
        onClick: onToggle,
      },
      dataBlockChevron(open),
      h('span', { style: { fontSize: 13, flex: '0 0 auto' } }, '提交历史'),
      h('span', { style: { flex: '1 1 auto' } }),
      h('span', { style: { ...styles.pill, color: colors.faint } }, `${versions.length} 次`),
    ),
    open
      ? [
          h(
            'div',
            {
              key: 'list',
              role: 'listbox',
              style: {
                borderTop: '1px solid rgba(127,127,127,0.22)',
                marginTop: 2,
                maxHeight: 168,
                overflowY: 'auto',
              },
            },
            none
              ? h(
                  'div',
                  // The same left edge as a row: the empty sentence is the list's text, not an inset of it.
                  { style: { padding: '4px 8px 4px 0' } },
                  h('span', { style: { fontSize: 11, color: colors.faint } }, '暂无提交记录'),
                )
              : null,
            ...versions.map((row: VersionRow, index: number) => {
              const picked = selectedRev === row.rev
              // The note names a commit; the time places it; the hash stays in the tooltip. A commit can have no
              // note at all — then the row is just its time, and the empty space says nothing was written.
              const label = String(row.note ?? '').trim()
              const when = stamp(row.at)
              // What this version changed against the one before it, measured from the two snapshots. A version
              // with no counts reads as before, with no extra marker.
              const delta = deltaOf(row)
              const tooltip = [delta, label, when, row.rev].filter((part) => part !== '').join(' · ')
              // A row-level line, lighter than the block divider (0.22) so the two never compete. The last row has
              // none: the box below already closes the list.
              const rule =
                index < versions.length - 1 ? { borderBottom: '1px solid rgba(127,127,127,0.12)' } : undefined
              return h(
                'div',
                // One line, and the row is a pick target only: no button lives here any more, so a stray click can
                // never write anything. Pressing it again unpicks it.
                {
                  key: row.rev,
                  role: 'option',
                  'aria-selected': picked,
                  tabIndex: 0,
                  title: tooltip,
                  style: {
                    ...ROW_BOX,
                    cursor: 'pointer',
                    ...rule,
                    ...(picked ? { background: SELECTED_BG } : undefined),
                  },
                  onClick: () => onSelect(row.rev),
                  onKeyDown: (e: DomEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault?.()
                      onSelect(row.rev)
                    }
                  },
                },
                // The time's format is fixed, so its width never jumps between rows; the note takes the rest and
                // ellipsises. The hash is not on screen — it is in the title, and in full in the detail box.
                h(
                  'span',
                  {
                    style: {
                      flex: '0 0 auto',
                      fontSize: 11,
                      lineHeight: '20px',
                      color: colors.faint,
                      fontVariantNumeric: 'tabular-nums',
                      whiteSpace: 'nowrap',
                    },
                  },
                  when,
                ),
                delta !== ''
                  ? h(
                      'span',
                      {
                        style: {
                          flex: '0 0 auto',
                          fontSize: 11,
                          lineHeight: '20px',
                          color: colors.faint,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                        },
                      },
                      delta,
                    )
                  : null,
                label !== ''
                  ? h(
                      'span',
                      {
                        style: {
                          flex: '1 1 auto',
                          minWidth: 0,
                          fontSize: 13,
                          lineHeight: '20px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      },
                      label,
                    )
                  : null,
              )
            }),
          ),
          // The detail box sits below the list, outside its scroll area: a picked commit stays readable while the
          // list itself scrolls.
          detail,
        ]
      : null,
  )
}

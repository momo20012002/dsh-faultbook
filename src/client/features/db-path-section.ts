import { styles } from '../style.js'
import { colors } from '../components.js'
import { h } from '../h.ts'
import { type RowButtonOptions, dataBlockRowStyle, rowButton } from './data-block.js'

const { useRef } = require('react')

export interface DbPathSectionProps {
  value: string
  onInput: (value: string) => void
  /** Takes the path it switches to: bound bare, React's event would arrive as the path. */
  onApply: (next: string) => void
  /** The folder is opening; the button waits. */
  openBusy?: boolean
  onOpenFolder: () => void
  /** No book is on disk at this path yet: a red line under the row says so and offers 新建. */
  missing?: boolean
  /** The book is being made: the button waits instead of firing twice. */
  creating?: boolean
  onCreate: () => void
  /**
   * Puts the «不存在，是否创建» line away without making anything.
   *
   * The line asks a question, so it needs a way to be answered "no": a reader who mistyped a path wants to correct
   * the field, not to be asked about it until they do. Nothing is written either way.
   */
  onDismissMissing: () => void
  /** The other book picked for a merge; empty until one is chosen. */
  mergeSource: string
  /** What merging that book would do, once it has been read. */
  mergePreview: MergeBookView | null
  /** Why the last 导入 was refused: shown on the row for a few seconds, then cleared by the panel. */
  mergeNote?: { text: string } | null
  /** The path in the import field: typed or pasted, or filled in by 选择文件. */
  mergeInput: string
  /** The source is being read or written; both of its buttons wait. */
  mergeBusy: boolean
  /** The desktop shell can turn a file chosen in its dialog into a real path. */
  canPickFile: boolean
  onMergeInput: (value: string) => void
  /** 导入: read the path in the field and show what merging it would do. */
  onMergeApply: () => void
  /** A file was chosen in the system dialog. */
  onMergePick: (file: File) => void
  /** A browser tab has no bridge: say so rather than falling back to a picker of our own. */
  onDesktopOnly: () => void
  onMergeCancel: () => void
  onMergeConfirm: () => void
}

/** The counts a merge reports, before and after. */
export interface MergeBookView {
  total: number
  live: number
  /** The source's unanswered questions, which stay behind. */
  drafts: number
  added: number
  merged: number
  skipped: number
  /** Rows the source called answers yet lacked a field that would make one: left where they are. */
  incomplete: number
  /** What those rows lacked, one sentence per field with how many rows, e.g. `解决方案 2 条`. */
  lacking: string[]
}

/**
 * The filled path field: a dark box with its own border, the way a picker row reads in the host. Used by the
 * table-path row, so the value looks like the same kind of value as the rest of the block.
 */
export const pathFieldStyle = {
  ...styles.input,
  background: '#20242b',
  color: '#e8e8e8',
  colorScheme: 'dark' as const,
  caretColor: 'currentColor' as const,
  border: '1px solid rgba(127,127,127,0.32)',
  borderRadius: 6,
  marginBottom: 0,
  width: '100%',
  boxSizing: 'border-box' as const,
  // A fixed height, or the input and the read-only div disagree: each computes its line box its own way,
  // and the two rows of this block end up a few pixels apart.
  height: 26,
  lineHeight: '18px',
  padding: '0 6px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 11,
}

/** Labels in this block share one column, so the rows start their controls on the same edge. */
const labelStyle = { flex: '0 0 auto', width: 78, fontSize: 12, color: colors.muted, whiteSpace: 'nowrap' }

/** The gap between two buttons that share the action column. */
const ACTION_GAP = 4

/** How many buttons the action column is measured for: every row in this block draws at most two. */
const ACTION_SLOTS = 2

/**
 * The widest label the column is measured against: long enough for 「打开目录」 / 「选择文件」, the longest
 * button labels in these rows. Labels never change with state, so one ruler covers them all and the 2-character
 * buttons (创建, 取消, 确认) still line up with the 4-character neighbours.
 */
const COLUMN_LABEL = '打开目录'

/**
 * The box a row button occupies: padding, border and type all borrowed, so what is measured here is what a real
 * button will need. Only the paint is dropped.
 */
const rulerBoxStyle = {
  gridArea: '1 / 1',
  visibility: 'hidden' as const,
  fontSize: 11,
  lineHeight: '16px',
  whiteSpace: 'nowrap' as const,
  padding: '1px 6px',
  border: '1px solid transparent',
}

/** The action column an item of one of these rows ends with: the label and its options, or nothing at all. */
interface ActionItem {
  label: string
  options?: RowButtonOptions
}

/**
 * The right-hand action column of one row: the same width in every row of the block, and in both the desktop and
 * the browser build, so the path field never changes width under the reader.
 *
 * The width is measured, never written down: an invisible row of {@link ACTION_SLOTS} button boxes plus the gaps
 * between them sizes the cell, and the column is that wide however many buttons a row draws (two on the path,
 * two on the import row). The buttons split it evenly — each needs room for the longest label, which the same
 * ruler guarantees.
 */
function actionColumn(items: (ActionItem | null)[]) {
  const present = items.filter((item): item is ActionItem => item !== null)
  const share = present.length > 1 ? { flex: '1 1 0', minWidth: 0 } : { width: '100%' }
  // The ruler takes the widest label, not COLUMN_LABEL: a longer button would make this row's column wider than
  // its neighbour's, and the two action columns stop lining up down the card.
  const ruler = (label: string) =>
    h('span', { 'aria-hidden': true, style: { ...rulerBoxStyle, display: 'inline-block' } }, label)
  const widest = present.reduce(
    (longest, item) => (item.label.length > longest.length ? item.label : longest),
    COLUMN_LABEL,
  )
  return h(
    'span',
    { style: { flex: '0 0 auto', display: 'grid', alignItems: 'center' } },
    // Wide enough for every action a row draws at once, plus the single widest label.
    h(
      'span',
      {
        'aria-hidden': true,
        style: { ...rulerBoxStyle, display: 'flex', gap: ACTION_GAP, padding: 0, border: 'none' },
      },
      ...Array.from({ length: ACTION_SLOTS }, () => ruler(widest)),
    ),
    h(
      'span',
      {
        'aria-hidden': true,
        style: { ...rulerBoxStyle, display: 'flex', gap: ACTION_GAP, padding: 0, border: 'none' },
      },
      ruler(widest),
    ),
    h(
      'span',
      {
        style: {
          gridArea: '1 / 1',
          display: 'flex',
          gap: ACTION_GAP,
          alignItems: 'center',
          width: '100%',
          minWidth: 0,
        },
      },
      ...present.map((item) => rowButton(item.label, { ...item.options, style: { ...share, ...item.options?.style } })),
    ),
  )
}

/**
 * The one sentence a merge preview says: what the other book holds and what it would do here.
 *
 * A row the source said was confirmed and lacks a field is named with the field and the count, not just
 * counted: 「解决方案 2 条」 is what the reader has to go and write in that book, and the reason it is here.
 */
function mergeSentence(view: MergeBookView): string {
  const rest = [
    view.skipped > 0 ? `本手册已撤回 ${view.skipped} 条` : '',
    view.incomplete > 0 ? `数据不完整 ${view.incomplete} 条（${view.lacking.join('、')}）` : '',
    view.drafts > 0 ? `另一本手册待确认 ${view.drafts} 条` : '',
  ]
    .filter((part) => part !== '')
    .join('，')
  return `对方 ${view.total} 条，可并入 ${view.live} 条，其中新增 ${view.added} 条、并入已有 ${view.merged} 条${
    rest === '' ? '' : `，跳过 ${rest}`
  }`
}

/**
 * The two file-level blocks' controls: the table's path and importing another book.
 *
 * The browser tab has no bridge, so 打开 is not drawn there and the import button says the one
 * thing a reader can act on; the path field stays editable, because the host still resolves what is typed.
 */
export function DbPathSection(props: DbPathSectionProps) {
  const {
    value,
    onInput,
    onApply,
    openBusy = false,
    onOpenFolder,
    missing = false,
    creating = false,
    onCreate,
    onDismissMissing,
    mergeSource,
    mergePreview,
    mergeNote = null,
    mergeInput,
    mergeBusy,
    canPickFile,
    onMergeInput,
    onMergeApply,
    onMergePick,
    onDesktopOnly,
    onMergeCancel,
    onMergeConfirm,
  } = props
  /** The hidden input the visible button opens: the desktop shell's own file dialog. */
  const fileRef = useRef(null as { click?: () => void } | null)
  /** One line of the preview, or the wait before it: the sentence is the decision, so it stays visible. */
  const mergeLine = mergePreview
    ? mergeSentence(mergePreview)
    : mergeBusy
      ? '正在读取另一份手册…'
      : '导入另一份手册的条目：原始错误相同的条目会更新，不重复写入。'
  return h(
    'div',
    {},
    // Label, field and buttons on one line: the label names the value, the field holds it, the buttons act
    // on it. The text controls never shrink, or the squeeze turns them into one character per line.
    h(
      'div',
      { style: dataBlockRowStyle },
      h('span', { style: labelStyle }, '故障手册路径'),
      h('input', {
        className: 'fb-field',
        style: { ...pathFieldStyle, flex: '1 1 auto', minWidth: 0 },
        value,
        placeholder: '',
        title: '故障手册路径；留空并点击「应用」恢复默认路径',
        onInput: (ev: { target?: { value?: string } }) => onInput(String(ev.target?.value ?? '')),
      }),
      // No inline word for a missing book here: the red line under the row says which kind of absence it is,
      // and carries the press that answers it. Two marks for one fact is one too many, and this one had the
      // fewest words.
      // The folder dialog exists only in the desktop shell. A browser tab keeps the field editable instead.
      // 打开目录 sits last, at the far right of the row: 应用 acts on the field beside it, and the button that
      // acts on the library as a whole takes the outer edge. The path is typed or pasted: the host's file
      // dialog cannot pick a folder and a file in one go, so the row offers no 浏览 button at all.
      actionColumn([
        // The field's text goes into 应用, not the click: bound bare, the press hands React's event in as the
        // path and the request to the host cannot be serialised.
        {
          label: '应用',
          options: { title: '应用这个路径并重新读取故障手册', onClick: () => onApply(value) },
        },
        {
          label: '打开目录',
          options: {
            // A button keeps focus after a pointer press (and gets it back when Explorer returns the window),
            // so the host's focus ring stays around it. A span never takes focus: the press still opens the
            // folder, and there is nothing left to paint a ring around.
            as: 'span',
            className: 'fb-open-dir',
            title: '在文件管理器中显示这份手册的文件；未创建时打开工作区目录',
            disabled: openBusy,
            onClick: () => {
              onOpenFolder()
            },
            // No press highlight: the label never changes and the Explorer window is the feedback itself.
            style: { outline: 'none', boxShadow: 'none' },
          },
        },
      ]),
    ),
    // Why there is no book, in one red line under the row, with the press that answers it on the right.
    //
    // One sentence, not two. Whether a person typed the path or the workspace fell back to its own default, the
    // field is showing *a path* -- and 'this workspace has no book yet' leaves the reader to work out which file
    // that means when one is written in front of them. The path itself goes in the parenthesis. The other
    // sentence survives only for the one case with nothing to name: an empty field.
    missing
      ? h(
          'div',
          { style: { ...dataBlockRowStyle, paddingTop: 2 } },
          h(
            'span',
            {
              style: {
                flex: '1 1 auto',
                minWidth: 0,
                fontSize: 11,
                color: colors.danger,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
              // The path travels inside the line and not only in the tooltip: a reader deciding whether to create
              // the file has to see *which* file, and the tooltip is one hover away from a decision that is not.
              // The line ellipsises when the panel is narrow, and the tooltip then carries the whole of it.
              title:
                String(value ?? '').trim() !== ''
                  ? `该故障手册（${value}）不存在\n可以检查路径，或在这里创建它`
                  : '此工作区尚未创建故障手册，创建后可收录与查询。',
            },
            String(value ?? '').trim() !== ''
              ? `该故障手册（${value}）不存在，是否创建`
              : '此工作区尚未创建故障手册，是否创建',
          ),
          // Two presses, because the line asks a question: 创建 answers it, 取消 puts the question away without
          // changing anything. No book is made by answering nothing.
          actionColumn([
            {
              label: '创建',
              options: {
                title: '在此创建一份空白故障手册',
                disabled: creating,
                onClick: onCreate,
              },
            },
            {
              label: '取消',
              options: {
                title: '暂不创建，路径保持不变',
                disabled: creating,
                onClick: onDismissMissing,
              },
            },
          ]),
        )
      : null,
    // Importing another book: a path typed or pasted into the field and 导入 reads it, or the shell's own file
    // dialog behind 选择文件 fills the field in. A browser tab has no bridge, so 选择文件 says so and does nothing else —
    // no second picker of our own. The two buttons sit in the same action column as the path row above.
    h(
      'div',
      { style: dataBlockRowStyle },
      h('span', { style: labelStyle }, '导入其他手册'),
      h('input', {
        className: 'fb-field',
        style: { ...pathFieldStyle, flex: '1 1 auto', minWidth: 0 },
        value: mergeInput,
        placeholder: '文件路径',
        title: '要导入的手册文件路径',
        onInput: (ev: { target?: { value?: string } }) => onMergeInput(String(ev.target?.value ?? '')),
      }),
      actionColumn([
        {
          label: '导入',
          options: {
            title: '读取这份手册，预览将导入的条目数',
            disabled: mergeBusy,
            // The field's text goes into 导入, not the click: bound bare, the press hands React's event in as the
            // path and the request to the host cannot be serialised.
            onClick: onMergeApply,
          },
        },
        {
          label: '选择文件',
          options: {
            title: canPickFile ? '选择一份手册文件，填入左侧输入框' : '仅桌面版支持',
            disabled: mergeBusy,
            onClick: () => {
              if (canPickFile) fileRef.current?.click()
              else onDesktopOnly()
            },
          },
        },
      ]),
      canPickFile
        ? h('input', {
            type: 'file',
            // The picker starts on the fault-book type filter, so only .db files are offered.
            accept: '.db',
            ref: fileRef,
            style: { display: 'none' },
            onChange: (ev: { target?: { files?: ArrayLike<File>; value?: string } }) => {
              const file = ev.target?.files?.[0]
              // Clearing the field lets the same file be chosen again after a cancel or a refusal.
              if (ev.target) ev.target.value = ''
              if (file) onMergePick(file)
            },
          })
        : null,
    ),
    // The preview line, or why the last 导入 was refused. Both stand in the same place under the import row's
    // action column, so an answer and a refusal are read in one spot.
    mergeSource || mergeNote
      ? h(
          'div',
          { style: dataBlockRowStyle },
          h(
            'span',
            {
              style: {
                flex: '1 1 auto',
                minWidth: 0,
                fontSize: 11,
                color: mergeSource ? colors.faint : colors.danger,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
              title: mergeSource || mergeNote?.text,
            },
            mergeNote?.text ?? mergeLine,
          ),
          mergeSource
            ? actionColumn([
                {
                  label: '确认',
                  options: {
                    title: '将可导入的条目写入这份手册',
                    disabled: mergeBusy || mergePreview === null,
                    onClick: onMergeConfirm,
                  },
                },
                { label: '取消', options: { disabled: mergeBusy, onClick: onMergeCancel } },
              ])
            : null,
        )
      : null,
  )
}

import { desktopBridge } from '../desktop-bridge.ts'
import {
  callDbPath,
  callSwitchDbPath,
  callHistorySnap,
  callMergeFrom,
  callMergePreview,
  callOpenFolder,
  type PanelCall,
} from '../client-api.js'
import { notices } from '../notice.js'
import { messageOf } from '../../domain/error.ts'
import type { MergeBookView } from './db-path-section.ts'

const { useState } = require('react')

/**
 * How long a refused import stays on its row. Long enough to read one sentence, short enough that the row goes
 * back to being a field — and the next 导入 answers before it whether or not this has faded.
 */
const NOTE_MS = 4000

export interface BookFilesState {
  /** The database file this workspace uses; edited here and stored beside the table on the host. */
  dbPathInput: string
  /** The other book a merge would read; empty until one is picked. */
  mergeSource: string
  /** What merging it would do; null until the preview answers. */
  mergePreview: MergeBookView | null
  /** The path typed into the import row: empty until one is typed or picked, and cleared again by 取消. */
  mergeInput: string
  /** Why the last 导入 was refused; shown on the row for a few seconds, then gone. */
  mergeNote: { text: string } | null
  /** A preview or a merge is running: the row's buttons wait instead of firing twice. */
  mergeBusy: boolean
  /** 打开文件夹 is running: its button waits instead of firing twice. */
  openFolderBusy: boolean
  /** No book is on disk at this path yet: the row offers 新建 instead of reading an empty file. */
  missing: boolean
  /** A book is being created: the button waits instead of firing twice. */
  creating: boolean
  /** Make the book at this path, after the reader agreed to it. */
  onCreate: () => void
  /**
   * Puts the «不存在，是否创建» question away without making anything.
   *
   * A reader who mistyped a path wants to fix the field, not to keep being asked about it. Nothing is written:
   * the next 应用 asks again if the path is still not there.
   */
  dismissMissing: () => void
  onInput: (value: string) => void
  /** Read the open book's path back from the host; the refresh button calls this. */
  reloadDbPath: () => Promise<void>
  /** Show what the host answered this session's book is; both halves of `entries.workspace` arrive here. */
  showPath: (value: string) => void
  onApply: (next: string) => void
  onOpenFolder: () => void
  onMergeInput: (value: string) => void
  onMergeApply: () => void
  onMergePick: (file: File) => void
  onMergeCancel: () => void
  onMergeConfirm: () => void
}

/**
 * The book-file card under 更多: which file this workspace reads, and merging another book into it.
 *
 * One hook because these eight pieces are one subject: a path being typed, the folder it lives in, a
 * second book being previewed, and the flags that keep those buttons from firing twice. The panel used to hold
 * them beside everything else, which made "what changes a row" and "which file are we even reading" look like
 * the same kind of state.
 *
 * Two things stay the caller's: `setError` (the panel owns the one error banner) and the follow-up a real
 * change needs (`onBookChanged`, which drops stale cards and re-reads the list). A merge commits itself to the
 * book's history, so nothing is handed back for a manual 提交.
 */
export function useBookFiles(
  call: PanelCall,
  setError: (message: string) => void,
  onBookChanged: () => void | Promise<void>,
): BookFilesState {
  /** The desktop shell's bridges; a browser tab has none of them. */
  const desktop = desktopBridge()
  const [dbPathInput, setDbPathInput] = useState('')
  /** The other book a merge would read; empty until one is picked. */
  const [mergeSource, setMergeSource] = useState('')
  /** The path typed into the import row; whatever the field shows is what 导入 reads. */
  const [mergeInput, setMergeInput] = useState('')
  /** Why the last 导入 was refused; cleared when the timer below retires it. */
  const [mergeNote, setMergeNote] = useState(null as { text: string } | null)
  /** The one timer that retires a refusal, so a second one replaces it rather than stacking up. */
  let noteTimer: ReturnType<typeof setTimeout> | null = null
  /** What merging it would do; null until the preview answers. */
  const [mergePreview, setMergePreview] = useState(null as MergeBookView | null)
  /** A preview or a merge is running: the row's buttons wait instead of firing twice. */
  const [mergeBusy, setMergeBusy] = useState(false)
  const [openFolderBusy, setOpenFolderBusy] = useState(false)
  /** No book on disk at this path: the row says 未创建 and offers 新建 in place of reading it. */
  const [missing, setMissing] = useState(false)
  const [creating, setCreating] = useState(false)
  /**
   * The book this session reads, as the host answers it.
   *
   * Kept apart from `dbPathInput`, which is the field: what the host answered is the one text that stays right
   * once the book is made -- `createBook` reads this rather than the field, so a new book's path is the one the
   * host will look at again, not what the panel happened to be showing before the read came back.
   */
  const [bookPath, setBookPath] = useState('')
  /** Show the host's answer for the book; the caller hands it both halves of what `entries.workspace` said. */
  const showPath = (value: string) => {
    setDbPathInput(value)
    setBookPath(value)
  }

  const openFolder = async () => {
    if (openFolderBusy) return
    setOpenFolderBusy(true)
    try {
      const value = await callOpenFolder(call)
      // A fallback is said out loud: the reader pressed a button about a file, and what opened was the workspace
      // that would hold it. Reporting that as "opened in Explorer" hides the one fact they need.
      // The normal case needs no notice: the Explorer window opening is the feedback itself.
      if (value?.fellBackToWorkspace === true) {
        notices.say({ text: '故障手册尚未创建，已打开其所在的工作区' })
      }
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setOpenFolderBusy(false)
    }
  }

  /**
   * Show the book this workspace actually reads, straight from the host.
   *
   * The field is not the source of truth: another session (or the 应用 on another tab) can change which file
   * is open, and the field would keep showing the old one. Reading it back is what makes 刷新 refresh the
   * whole card and not just the list below it.
   */
  const reloadDbPath = async (): Promise<void> => {
    try {
      const value = await callDbPath(call)
      showPath(String(value && value.dbPath ? value.dbPath : ''))
      setMissing(value !== null && value !== undefined && value.exists === false)
    } catch {
      /* the field keeps what it had; 刷新 reports the failure on the list it did read */
    }
  }

  const applyDbPath = async (next: string) => {
    try {
      const value = await callSwitchDbPath(call, next)
      // A path with no book is not a failure: it is the question the row then asks, and the answer names the exact
      // file that would be made. Nothing has been written at this point, so the field keeps what was typed and
      // 新建 creates *that* file rather than the default one.
      if (value.exists === false) {
        setDbPathInput(next)
        setMissing(true)
        return
      }
      setMissing(false)
      // The answer is the file this path turned out to be, written out in full — the absolute path, and never
      // shortened to a workspace-relative form the reader did not type.
      setDbPathInput(String(value && value.dbPath ? value.dbPath : next))
      setBookPath(String(value && value.dbPath ? value.dbPath : next))
      // Another book entirely: nothing cached from the old one applies, and a merge preview was about the old
      // one. The caller drops that cache and re-reads; this hook only clears what it owns.
      setMergeSource('')
      setMergePreview(null)
      await onBookChanged()
      const inUse = String(value && value.dbPath ? value.dbPath : next)
      // A folder was answered with the book inside it, so the line says which file that turned out to be.
      // The file the field now shows is the one that was filled in, whatever the folder was called.
      const named = value && value.namedFolder === true ? `已补上 ${inUse.split(/[\\/]/).pop()}：` : ''
      notices.say({ text: `${named}故障手册已切换：${inUse}` })
    } catch (e) {
      // A genuine failure -- a folder that is not there, a file that is not a book -- still says so at the top:
      // it is not a question the row can answer, and there is no 新建 that would help.
      notices.say({ text: '切换故障手册失败：' + messageOf(e), tone: 'warning' })
    }
  }

  /**
   * Make the book at the path in the field, once the reader has agreed to it.
   *
   * A new workspace must not grow a book by being opened — an empty table reads exactly like lost data — so this
   * is only ever reached from a press on 创建, which itself comes after 应用 said the file is not there.
   */
  const createBook = async () => {
    if (creating) return
    setCreating(true)
    try {
      // The path the reader was shown is the path to make. Sending nothing made the host fall back on the book
      // this workspace already pointed at, so 新建 on a typed path built the default one and left the field
      // pointing at a file nobody had asked for.
      const value = await call('book.create', dbPathInput.trim() === '' ? {} : { path: dbPathInput })
      // The field may still be empty or hold another session's path: the book the host just made is the one to
      // show, and the host's path is what it falls back on.
      const made = String(value && value.dbPath ? value.dbPath : bookPath)
      showPath(made)
      setMissing(false)
      setMergeSource('')
      setMergePreview(null)
      await onBookChanged()
      notices.say({ text: value && value.created === false ? `故障手册已存在：${made}` : `已创建故障手册：${made}` })
    } catch (e) {
      notices.say({ text: '创建故障手册失败：' + messageOf(e), tone: 'warning' })
    } finally {
      setCreating(false)
    }
  }

  /**
   * Read the chosen book and say what it would do; the write waits for the second click.
   *
   * The desktop shell's file dialog hands over a `File`; its bridge turns that into the real path, and the host
   * reads the book from there. A browser tab has no bridge, so the button reports that instead.
   */
  const pickMergeFile = (file: File) => {
    const pathFor = desktop.pathFor
    if (pathFor === undefined) {
      notices.say({ text: '仅桌面版支持', tone: 'warning' })
      return
    }
    let source = ''
    try {
      source = String(pathFor(file) ?? '').trim()
    } catch (e) {
      setError(messageOf(e))
      return
    }
    if (source === '') {
      setError('未能获取文件路径，请重新选择')
      return
    }
    // 选择文件 only puts the path in the field; 导入 is what reads it.
    setMergeInput(source)
  }

  /** Read the chosen book (by path) and show what a merge would do. */
  const previewMerge = async (source: string) => {
    if (mergeBusy) return
    setMergeSource(source)
    setMergePreview(null)
    setMergeBusy(true)
    try {
      setMergePreview(await callMergePreview(call, source))
    } catch (e) {
      setMergeSource('')
      // Said on the row the reader is looking at, not in the panel's banner: the import is one row's work.
      // It stays a moment and then goes, unless the next 导入 answers first.
      setMergeNote({ text: messageOf(e) })
      if (noteTimer !== null) clearTimeout(noteTimer)
      noteTimer = setTimeout(() => {
        noteTimer = null
        setMergeNote(null)
      }, NOTE_MS)
    } finally {
      setMergeBusy(false)
    }
  }

  const cancelMerge = () => {
    setMergeSource('')
    setMergePreview(null)
    setMergeInput('')
  }

  /** Merge the previewed book, then let the caller re-read the page: it may have changed rows already on it. */
  /**
   * The merge itself, once the book's current state has been saved as a version.
   *
   * The version is the undo key, so it goes in *before* the rows do: if it fails, nothing is imported and the row
   * says why. A book whose history already holds this state reports 无变化 and that is not a failure — there is
   * simply nothing new to save before the merge.
   */
  const mergeRows = async (source: string) => {
    try {
      await callHistorySnap(call, '并入另一本手册前的版本')
    } catch (e) {
      setError(`提交版本失败，未导入：${messageOf(e)}`)
      return
    }
    const value = await callMergeFrom(call, source)
    await onBookChanged()
    const skipped = value.skipped > 0 ? `，跳过 ${value.skipped} 条` : ''
    // A row the other book said was confirmed but could not answer with is named here too: the preview's
    // sentence is where the reader saw it, and this is the line they read after the write.
    const incomplete =
      value.incomplete > 0 ? `；${value.incomplete} 条数据不完整未导入（${value.lacking.join('、')}）` : ''
    notices.say({ text: `已导入：新增 ${value.added} 条，并入 ${value.merged} 条${skipped}${incomplete}` })
    cancelMerge()
  }

  const confirmMerge = async () => {
    if (!mergeSource || mergeBusy) return
    setMergeBusy(true)
    try {
      await mergeRows(mergeSource)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setMergeBusy(false)
    }
  }

  /**
   * The shell's folder dialog used to sit behind a 浏览 button; it only ever answered with a directory, which read
   * as a broken file picker. The field is typed or pasted instead, so nothing here opens a dialog for the path.
   */

  return {
    dbPathInput,
    showPath,
    mergeSource,
    mergePreview,
    mergeInput,
    mergeNote,
    mergeBusy,
    openFolderBusy,
    missing,
    creating,
    onCreate: () => {
      void createBook()
    },
    dismissMissing: () => {
      setMissing(false)
    },
    onInput: setDbPathInput,
    reloadDbPath,
    onApply: (next: string) => {
      void applyDbPath(next)
    },
    onOpenFolder: () => {
      void openFolder()
    },
    onMergeInput: setMergeInput,
    onMergeApply: () => {
      void previewMerge(mergeInput.trim())
    },
    onMergePick: pickMergeFile,
    onMergeCancel: cancelMerge,
    onMergeConfirm: () => {
      void confirmMerge()
    },
  }
}

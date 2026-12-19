import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { databaseFile, sessionWorkspace } from '../book/store.ts'
import { messageOf } from '../domain/error.ts'

/**
 * The two things the folder action needs from the desktop, kept behind an interface so tests can decide what
 * the machine would do without opening a real window.
 */
export interface FolderOps {
  /** Bring an already-open window for this directory to the front; false when there is none to raise. */
  raiseWindow: (dir: string) => Promise<boolean>
  /** Open a new window on this directory. */
  openWindow: (dir: string) => Promise<void>
  /**
   * Select the book file in the desktop's file manager, showing it inside its folder.
   *
   * Absent when the host offers no file-manager reveal (a browser host, another platform), in which case a press
   * opens the folder itself as before.
   */
  revealFile?: (file: string) => Promise<void>
}

/** What the panel is told: the folder that was opened, and whether its window was already there. */
export interface OpenFolderResult {
  ok: true
  dir: string
  /** True when an existing window was brought forward instead of opening another one. */
  raised: boolean
  /**
   * True when the book is not on disk, so the folder opened is the workspace instead of its `.dsh-faultbook`.
   *
   * A path nobody has created yet has no folder to open. Explorer given a non-existent directory either reports
   * an error or lands somewhere the reader did not ask for, and both read as a broken button; the workspace is
   * one directory up and is always there, which is where a person would go to make the file anyway.
   */
  fellBackToWorkspace?: boolean
}

/** How long the window lookup may take before the click falls back to opening a new window. */
const RAISE_TIMEOUT_MS = 8000

/**
 * Windows PowerShell, by absolute path: the DSH host's PATH does not include its directory, and `powershell.exe`
 * alone answers ENOENT there — which would silently turn every raise into "no window, open another".
 */
const POWERSHELL = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)

/** The desktop side effects, optionally asking for the book itself to be selected instead of opening its folder. */
export function folderOpsWith(revealFile?: (file: string) => Promise<void>): FolderOps {
  return {
    raiseWindow: raiseExplorerWindow,
    openWindow: spawnExplorer,
    ...(revealFile === undefined ? {} : { revealFile }),
  }
}

/**
 * Open the folder that holds the book.
 *
 * No copy is written: the reader picks the `.db` itself wherever it lives, so there is nothing to carry away.
 * A window that is already open is brought forward instead of opening a second one — five presses used to leave
 * five windows stacked behind the panel. `explorer.exe` is started detached, with an argument array and no
 * `windowsHide`, so the window belongs to the desktop rather than to this process.
 *
 * @param exec - the workspace whose configured database is located.
 * @param ops - the desktop side effects; tests pass their own.
 * @returns the folder and whether an existing window was raised.
 */
export async function openFolderFor(exec: unknown, ops: FolderOps = folderOpsWith()): Promise<OpenFolderResult> {
  if (process.platform !== 'win32') throw new Error('打开文件夹只在 Windows 上可用')
  const file = databaseFile(exec)
  // No book yet means no folder to open: `.dsh-faultbook` is made when the file is. Opening its parent instead
  // puts the reader where they can see the workspace and decide, rather than on an error dialog.
  const fellBackToWorkspace = !existsSync(file)
  if (!fellBackToWorkspace && ops.revealFile !== undefined) {
    // The book is on disk: let the desktop select it in its folder, the same way 在文件管理器中显示 does. The
    // window manager belongs to the desktop, so there is no window to raise or spawn here.
    await ops.revealFile(file)
    return { ok: true, dir: dirname(file), raised: false }
  }
  const dir = fellBackToWorkspace ? sessionWorkspace(exec) : dirname(file)
  const raised = await ops.raiseWindow(dir)
  if (!raised) await ops.openWindow(dir)
  return { ok: true, dir, raised, ...(fellBackToWorkspace ? { fellBackToWorkspace: true } : {}) }
}

/**
 * Start a detached `explorer.exe` on the folder.
 *
 * `detached` + `unref` keep the window independent of the host process, so closing DSH does not close it. A
 * missing program is the only failure worth reporting: explorer exits with code 1 even when it opened a window.
 */
function spawnExplorer(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' })
    let settled = false
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      if (error.code === 'ENOENT') {
        reject(new Error(`找不到资源管理器：${messageOf(error)}`))
        return
      }
      reject(new Error(`打开资源管理器失败：${messageOf(error)}`))
    })
    child.on('spawn', () => {
      if (settled) return
      settled = true
      child.unref()
      resolve()
    })
  })
}

/**
 * Bring an explorer window showing this directory to the front.
 *
 * Explorer has no scripting API for "activate window N", so this asks the shell for its windows, finds the one
 * whose URL is this folder, and calls the Win32 calls a taskbar click would: restore it, then foreground it. A
 * window only counts as raised when it really is the foreground window afterwards; anything else — no
 * PowerShell, no window, a window that would not come forward — answers false, and the caller opens one.
 */
async function raiseExplorerWindow(dir: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const url = pathToFileURL(dir).href.replace(/'/g, "''")
  const script = [
    "$ErrorActionPreference='Stop'",
    `$url='${url}'`,
    '$shell=New-Object -ComObject Shell.Application',
    '$w=@($shell.Windows()) | Where-Object { $_.LocationURL -eq $url } | Select-Object -First 1',
    "if ($null -eq $w) { 'none'; exit 0 }",
    'try {',
    '  Add-Type -Namespace Fb -Name Win -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();\'',
    '  $h=[IntPtr]([int64]$w.HWND)',
    '  [Fb.Win]::ShowWindow($h, 9) | Out-Null',
    '  [Fb.Win]::SetForegroundWindow($h) | Out-Null',
    '  Start-Sleep -Milliseconds 120',
    "  if ([Fb.Win]::GetForegroundWindow() -eq $h) { 'raised' } else { 'none' }",
    "} catch { 'none' }",
  ].join('; ')
  return new Promise((resolve) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: RAISE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        // A shell that cannot answer is not a failure the reader can act on: it just means no window to raise.
        resolve(!error && String(stdout).includes('raised'))
      },
    )
  })
}

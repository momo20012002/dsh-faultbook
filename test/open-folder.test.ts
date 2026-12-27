/**
 * 「打开」: the window that opens onto the book's folder.
 *
 * The desktop side effects (finding a window, raising it, starting explorer) sit behind {@link FolderOps}, so
 * these tests decide what the machine would do. The point they lock down: the folder is the book's own, a
 * folder already open is brought forward instead of stacked a second time, and nothing is written on the way.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openFolderFor, type FolderOps } from '../src/app/folder.ts'
import { createApi } from '../src/api.ts'
import { saveAttribution } from '../src/db/save.ts'
import { closeStores, storeFor } from '../src/book/store.ts'

const dirs: string[] = []
function workspace(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `faultbook-open-${label}-`))
  dirs.push(dir)
  return dir
}

after(() => {
  closeStores()
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      /* windows may still hold the file for a moment */
    }
  }
})

const winOnly = process.platform === 'win32' ? {} : { skip: '打开文件夹只在 Windows 上可用' }

function book(label: string): { ws: string; dir: string; file: string } {
  const ws = workspace(label)
  const dir = join(ws, '.dsh-faultbook')
  const file = join(dir, 'faultbook.db')
  saveAttribution(storeFor(ws), { error: `OPEN-${label}`, cause: '原因', solution: ['一步'], state: 1 })
  return { ws, dir, file }
}

test('with no window open, a press opens one on the book’s folder', winOnly, async () => {
  const { ws, dir } = book('open')
  const opened: string[] = []
  const ops: FolderOps = {
    raiseWindow: async () => false,
    openWindow: async (target: string) => {
      opened.push(target)
    },
  }
  const result = await openFolderFor(ws, ops)
  assert.equal(result.raised, false)
  assert.equal(result.dir, dir)
  assert.deepEqual(opened, [dir], 'one window, on the book’s folder')
})

test('with no book yet, the press opens the workspace and says so', winOnly, async () => {
  // A path nobody has created has no `.dsh-faultbook` to open. Explorer given a directory that is not there either
  // reports an error or lands somewhere the reader did not ask for; the workspace one level up always exists, and
  // is where a person would go to make the file.
  const ws = workspace('no-book')
  const opened: string[] = []
  const result = await openFolderFor(ws, {
    raiseWindow: async () => false,
    openWindow: async (target: string) => {
      opened.push(target)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.fellBackToWorkspace, true, '面板据此说「故障手册还没创建」')
  assert.equal(result.dir, ws, '开的是工作区本身')
  assert.deepEqual(opened, [ws], '一个窗口，落在工作区')
  assert.equal(existsSync(join(ws, '.dsh-faultbook')), false, '打开文件夹不建目录')
})

test('with the book there, the press opens its folder and no fallback is reported', winOnly, async () => {
  const { ws, dir } = book('real')
  const result = await openFolderFor(ws, { raiseWindow: async () => false, openWindow: async () => {} })
  assert.equal(result.dir, dir)
  assert.equal(result.fellBackToWorkspace, undefined, '有书就没有退回这一说')
})

test('a press writes nothing beside the book', winOnly, async () => {
  const { ws, dir } = book('quiet')
  const before = readdirSync(dir).sort()
  await openFolderFor(ws, { raiseWindow: async () => false, openWindow: async () => {} })
  assert.deepEqual(readdirSync(dir).sort(), before, 'opening a folder is not a file operation')
  assert.equal(existsSync(join(dir, 'faultbook.db.copy')), false)
})

test('with the window already open, a press raises it and opens nothing', winOnly, async () => {
  const { ws } = book('raise')
  let opened = 0
  const result = await openFolderFor(ws, {
    raiseWindow: async () => true,
    openWindow: async () => {
      opened += 1
    },
  })
  assert.equal(result.raised, true)
  assert.equal(opened, 0, 'no second window')
})

test('a window that refuses to come forward falls back to opening one', winOnly, async () => {
  const { ws } = book('fallback')
  // `raiseWindow` answers false both when there is no window and when it would not come forward; either way the
  // press opens a window, and a failure to start explorer is the one error the reader can act on.
  const result = await openFolderFor(ws, { raiseWindow: async () => false, openWindow: async () => {} })
  assert.equal(result.raised, false)

  await assert.rejects(
    openFolderFor(ws, {
      raiseWindow: async () => false,
      openWindow: async () => {
        throw new Error('找不到资源管理器：spawn explorer.exe ENOENT')
      },
    }),
    /找不到资源管理器/,
  )
})

test('the action is Windows-only', async () => {
  if (process.platform === 'win32') {
    assert.ok(true, 'this machine is Windows; the guard cannot be reached here')
    return
  }
  const { ws } = book('platform')
  await assert.rejects(openFolderFor(ws, { raiseWindow: async () => false, openWindow: async () => {} }), /Windows/)
})

test('with the desktop able to reveal, a press selects the book itself and opens no window', winOnly, async () => {
  const { ws, dir, file } = book('reveal')
  const revealed: string[] = []
  let opened = 0
  const result = await openFolderFor(ws, {
    raiseWindow: async () => {
      throw new Error('should not raise a window')
    },
    openWindow: async () => {
      opened += 1
    },
    revealFile: async (target: string) => {
      revealed.push(target)
    },
  })
  assert.deepEqual(revealed, [file], '让桌面选中故障手册文件本身')
  assert.equal(result.dir, dir, '答案仍说这本手册所在的目录')
  assert.equal(result.raised, false, '没有窗口被提到前面')
  assert.equal(opened, 0, '不再由插件自己开资源管理器窗口')
  assert.equal(result.fellBackToWorkspace, undefined, '有书就没有退回这一说')
})

test('with no book yet, reveal is not used and the workspace opens as before', winOnly, async () => {
  const ws = workspace('reveal-none')
  const revealed: string[] = []
  const opened: string[] = []
  const result = await openFolderFor(ws, {
    raiseWindow: async () => false,
    openWindow: async (target: string) => {
      opened.push(target)
    },
    revealFile: async (target: string) => {
      revealed.push(target)
    },
  })
  assert.deepEqual(revealed, [], '没有手册文件可选中')
  assert.deepEqual(opened, [ws], '退回打开工作区')
  assert.equal(result.fellBackToWorkspace, true)
})

test('the host desktopFiles service is asked to reveal the book path', winOnly, async () => {
  const { ws, file } = book('host-reveal')
  const requests: unknown[] = []
  const api = createApi({
    get(name: string) {
      if (name !== 'desktopFiles') return undefined
      return {
        canOpen: () => true,
        open: async (request: unknown) => {
          requests.push(request)
          return { opened: true }
        },
      }
    },
  } as never)
  const result = (await api['db.openFolder']({ workspace: ws }, undefined)) as { ok: boolean; dir: string }
  assert.equal(result.ok, true)
  assert.deepEqual(requests, [{ path: file, action: 'reveal' }], '走宿主的 desktopFiles.open')
})

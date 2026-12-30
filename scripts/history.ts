#!/usr/bin/env node
/**
 * faultbook 历史快照工具（标准 SQLite 格式路线）
 *
 * 只导出「源数据」，不导出派生数据：
 *   - 导出业务表为 JSON Lines（.jsonl），按主键排序、按 schema 列顺序
 *   - 只导已确认、未撤回的行（`liveRowWhere`）：草稿、待确认改动、回收站里的条目都不是「书上有的答案」
 *   - 跳过 faults_fts*（索引，回退时 rebuild）、sqlite_sequence（半派生）、config（只记版本号）
 *   - meta.json 里绝不写「导出时刻」，否则每次都会产生假 diff
 *   - meta.json 只写 user_version；行数以 .jsonl 文件本身为准，不在 meta 里重复记行数
 *
 * 用法：
 *   node scripts/history.ts snap [备注]   导出并提交（无变化则不提交）
 *   node scripts/history.ts log           看历史
 *   node scripts/history.ts diff [rev]    看当前与某版（默认 HEAD）的差异
 *
 * 选项：
 *   --db <路径>   指定库文件，默认 ../../../.dsh-faultbook/faultbook.db
 */
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 要版本化的业务表（源数据）。派生表一律不在这里，遥测表在 v34 已删。
 *
 * 只有 `faults`。未命中问题（`misses`）**不进版本库**：它是使用记录，查一次表就会变，而且表上有 200 条上限——
 * 每进一条就挤掉一条，所以每次快照都是「整行替换」而不是追加，一条与条目无关的 diff 会混进每一次提交。
 * 更关键的是回滚语义：回到 11-14 的条目快照时，把 11-22 的问句记录一起抹掉，等于丢掉一批还没补的真实缺口，
 * 而回滚的意图是「条目回到那一版」，不是「把这期间谁问过什么也忘掉」。
 *
 * 所以 misses 只活在 `faultbook.db` 里：它一直在，不需要额外导一份到 git，回滚时也不碰它。
 */
const TABLES = ['faults']
/**
 * 快照只收「书上真有的答案」：已确认、未撤回。
 *
 * 待确认草稿（`state = 0`）、挂在父条目下的待确认改动（`state = 2`，靠 `parent_id` 认出来）、
 * 以及撤回进回收站的条目（`state = 3`）都不进版本库——它们要么还没定，要么已经不是答案。快照是
 * 「书的某一版」，而书上只有已确认的行；把草稿也塞进去，回退时只能连带把草稿一起写回，等于替人做了决定。
 *
 * 这条条件必须同时用在导出、比对和回退三处，否则「有差异却不产生提交」「回退后行数不符」会轮流出现。
 * 撤回只靠 `state = 3` 这个值认，`retired_at` 只记时间，不再参与判断（v43 起）。
 */
type Row = Record<string, unknown>

function liveRowWhere(_db: DatabaseSync, _table: string): string {
  return 'state = 1 AND parent_id IS NULL'
}

const here = dirname(fileURLToPath(import.meta.url))
const defaultDb = resolve(join(here, '..', '..', '..', '.dsh-faultbook', 'faultbook.db'))

function parseArgs(argv: string[]): { db: string; rest: string[] } {
  const args = [...argv]
  let db = defaultDb
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') {
      db = resolve(args[++i])
    } else {
      rest.push(args[i])
    }
  }
  return { db, rest }
}

/**
 * 每个库一个独立仓库：history/<库名>/.git
 * 仓库根目录里只有要跟踪的 jsonl，因此不需要 .gitignore，也不会误把库本体卷进来。
 * 整个目录拷走就是完整历史。
 */
function repoDirOf(db: string): string {
  const name = basename(db).replace(/\.[^.]+$/, '') || 'db'
  return join(dirname(db), 'history', name)
}

function historyDirOf(db: string): string {
  return repoDirOf(db)
}

function git(repo: string, args: string[], { allowFail = false }: { allowFail?: boolean } = {}): string | undefined {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (allowFail) return undefined
    const e = error as { stderr?: { toString?: () => string }; message?: string } | null
    const detail = e?.stderr?.toString?.() ?? e?.message ?? String(error)
    throw new Error(`git ${args.join(' ')} 失败：${detail.trim()}`)
  }
}

/** 把一行按列顺序、可 JSON 化的值导出 */
function rowToObject(row: Row, columns: string[]): Row {
  const out: Row = {}
  for (const column of columns) {
    let value = row[column]
    if (typeof value === 'bigint') value = Number(value)
    if (value instanceof Uint8Array) value = { __blob_base64: Buffer.from(value).toString('base64') }
    out[column] = value === undefined ? null : value
  }
  return out
}

function tableShape(db: DatabaseSync, table: string): { columns: string[]; keys: string[] } {
  const info = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; pk: number }>
  const columns = info.map((c) => c.name)
  const keys = info
    .filter((c) => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((c) => c.name)
  return { columns, keys }
}

/** schema 版本记录在 PRAGMA user_version */
function readSchemaVersion(db: DatabaseSync): number | undefined {
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
    return row ? Number(row.user_version) : undefined
  } catch {
    return undefined
  }
}

/** 导出全部业务表到一个目录 */
function exportTables(db: DatabaseSync, outDir: string): Record<string, number> {
  mkdirSync(outDir, { recursive: true })
  const counts: Record<string, number> = {}
  for (const table of TABLES) {
    const { columns, keys } = tableShape(db, table)
    const order = keys.length > 0 ? keys : ['rowid']
    const orderBy = order.map((k) => (k === 'rowid' ? 'rowid' : `"${k}"`)).join(', ')
    const rows = db.prepare(`SELECT * FROM "${table}" WHERE ${liveRowWhere(db, table)} ORDER BY ${orderBy}`).all()
    const lines = rows.map((row) => JSON.stringify(rowToObject(row, columns)))
    writeFileSync(join(outDir, `${table}.jsonl`), lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8')
    counts[table] = rows.length
  }
  const meta = {
    user_version: readSchemaVersion(db),
  }
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  return counts
}

function ensureRepo(repo: string): void {
  if (!existsSync(join(repo, '.git'))) {
    mkdirSync(repo, { recursive: true })
    git(repo, ['init', '-q'])
    console.log('已初始化 git 仓库:', repo)
  }
}

function cmdSnap(db: string, note: string): void {
  if (!existsSync(db)) throw new Error(`库不存在：${db}`)
  const repo = repoDirOf(db)
  ensureRepo(repo)

  const conn = new DatabaseSync(db, { readOnly: true })
  let counts: Record<string, number>
  try {
    const target = historyDirOf(db)
    const tmp = `${target}.tmp`
    rmSync(tmp, { recursive: true, force: true })
    counts = exportTables(conn, tmp)
    // 只替换导出文件，绝不删整个目录——.git 就在里面
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(tmp)) {
      renameSync(join(tmp, name), join(target, name))
    }
    rmSync(tmp, { recursive: true, force: true })
  } finally {
    conn.close()
  }

  git(repo, ['add', '--', '.'])
  // 判断有没有改动也走真实 git 状态：失败必须抛出去，不能被当成“无变化”而放行升级。
  const changed = git(repo, ['status', '--porcelain']) ?? ''
  if (changed.trim() === '') {
    console.log('无变化，不产生提交。')
    return
  }
  const lines = Object.entries(counts)
    .map(([t, n]) => `${t} ${n}`)
    .join(' · ')
  const message = note && note.trim() !== '' ? `snap: ${note.trim()}` : 'snap'
  // Snapshot repos belong to the book, and a reader's machine may have no git user configured. Supply a
  // one-command identity only when git cannot resolve one; -c never overrides GIT_AUTHOR_* env or config.
  const hasIdentity = Boolean(git(repo, ['var', 'GIT_AUTHOR_IDENT'], { allowFail: true }))
  const identityFlags = hasIdentity ? [] : ['-c', 'user.name=dsh-faultbook', '-c', 'user.email=faultbook@localhost']
  git(repo, [...identityFlags, 'commit', '-q', '-m', message])
  const head = (git(repo, ['rev-parse', '--short', 'HEAD']) ?? '').trim()
  console.log(`已提交 ${head}  ${message}`)
  console.log(`  ${lines}`)

  // git 默认要攒到 6700 个松对象才自动 gc，小仓库永远等不到；那样每次改动都会把
  // 整份 faults.jsonl 存成完整新版本。这里自己控制：松对象一多就打包，
  // 打包后同一个文件的多个版本才会被 delta 压缩。
  const info = git(repo, ['count-objects', '-v'], { allowFail: true }) ?? ''
  const loose = Number((info.match(/^count:\s*(\d+)/m) ?? [])[1] ?? 0)
  if (loose > 20) {
    git(repo, ['gc', '--quiet'], { allowFail: true })
    console.log(`  已打包（松对象 ${loose} 个）`)
  }
}

function cmdLog(db: string, asJson: boolean): void {
  const repo = repoDirOf(db)
  // 仓库根目录就是历史目录，这里不要再加 pathspec：原来写的 `-- history` 什么都匹配不到，有历史也会读成空。
  if (asJson) {
    const out = git(repo, ['log', '--pretty=format:%h%x09%ct%x09%s'], { allowFail: true })
    const versions = (out ?? '')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const [rev, at, ...rest] = line.split('\t')
        const subject = rest.join('\t')
        // 一版是 "snap: 备注" 或纯 "snap"；面板只显示备注，没有备注就是空串。
        const note = subject === 'snap' ? '' : subject.startsWith('snap: ') ? subject.slice(6) : subject
        const entry: { rev: string; at: number; note: string; added?: number; changed?: number; removed?: number } = {
          rev,
          at: Number(at) * 1000,
          note,
        }
        return entry
      })
    // 每一版相对上一版改了几条账本条目（新增 / 修改 / 删除），面板列表行用。口径与 diffTable 相同：
    // 只看 faults 的内容列，使用痕迹（updated_at、hit_count）不算修改。只按当前版本算：上一版快照的列
    // 必须与当前库 faults 对齐（列名一致），对不齐的旧快照不做兼容，该版不报计数。
    let conn = null
    try {
      try {
        conn = new DatabaseSync(db, { readOnly: true })
      } catch {
        conn = null // 还没有库：不报计数，历史照常列出
      }
      const rowsAt = (rev: string) => readNdjsonAt(repo, rev, 'faults')
      for (const version of versions) {
        let after: Row[] | null, before: Row[] | null
        try {
          after = rowsAt(version.rev)
          before = rowsAt(version.rev + '^')
        } catch {
          continue // 旧快照读不出或不完整，不对它做兼容，这一版不报计数
        }
        if (after === null || before === null || after.length === 0 || before.length === 0) continue
        const d = diffTable('faults', before, after)
        version.added = d.added.length
        version.changed = d.changed.length
        version.removed = d.removed.length
      }
    } finally {
      conn?.close()
    }
    // 面板只显示当前分支（HEAD）上的历史，所以这里把 HEAD 落在哪条线上一起报出去：一次调用、只读。
    // 游离 HEAD 时 `--show-current` 是空串，原样上报（面板显示「未在分支上」）；取不到（没装 git、
    // 仓库缺失或损坏）就整项省略——面板少一个分支名，不报错，也不影响下面的提交列表。
    let branch
    try {
      branch = (git(repo, ['branch', '--show-current']) ?? '').trim()
    } catch {
      branch = undefined
    }
    process.stdout.write(JSON.stringify(branch === undefined ? { versions } : { versions, branch }) + '\n')
    return
  }
  const out = git(repo, ['log', '--oneline'], { allowFail: true })
  if (!out || out.trim() === '') {
    console.log('还没有历史。先运行 snap。')
    return
  }
  console.log(out.trimEnd())
}

function readNdjsonAt(repo: string, revision: string, table: string): Row[] | null {
  const read = (name: string): Row[] | null => {
    const out = git(repo, ['show', `${revision}:${name}.jsonl`], { allowFail: true })
    if (out === undefined) return null
    return out
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line))
  }
  return read(table)
}

/** 直读当前库，用于「当前库 vs 某版」的实时比对，不依赖上一次导出。行集与导出同一口径。 */
function readTableFromDb(conn: DatabaseSync, table: string): Row[] {
  const { columns, keys } = tableShape(conn, table)
  const order = keys.length > 0 ? keys : ['rowid']
  const orderBy = order.map((k) => (k === 'rowid' ? 'rowid' : `"${k}"`)).join(', ')
  return conn
    .prepare(`SELECT * FROM "${table}" WHERE ${liveRowWhere(conn, table)} ORDER BY ${orderBy}`)
    .all()
    .map((row) => rowToObject(row, columns))
}

function keyOf(row: Row): string {
  const keys = ['id', 'key', 'day']
  for (const k of keys) if (row[k] !== undefined && row[k] !== null) return String(row[k])
  return JSON.stringify(row)
}

/**
 * 使用痕迹列：查表命中只写 hit_count；updated_at 跟着任何一次写入动，所以也不算内容。
 * 这些不是内容变化，不能进摘要——否则一条被查中过的旧条目会显示成「修改」，用户核对时会发现内容一字未改。
 * state 与 retired_at 不在此列：确认和撤回都是人做的动作，属于内容变化。
 */
const TRACE_FIELDS = new Set(['updated_at', 'hit_count'])

function diffTable(
  _table: string,
  before: Row[],
  after: Row[],
): { added: string[]; changed: Array<{ key: string; fields: string[] }>; removed: string[] } {
  const beforeMap = new Map(before.map((row) => [keyOf(row), row]))
  const afterMap = new Map(after.map((row) => [keyOf(row), row]))
  const added: string[] = []
  const changed: Array<{ key: string; fields: string[] }> = []
  const removed: string[] = []
  for (const [key, row] of afterMap) {
    if (!beforeMap.has(key)) added.push(key)
    else {
      const old = beforeMap.get(key) as Row
      const fields = []
      for (const field of Object.keys(row)) {
        if (TRACE_FIELDS.has(field)) continue
        if (JSON.stringify(old[field]) !== JSON.stringify(row[field])) fields.push(field)
      }
      if (fields.length > 0) changed.push({ key, fields })
    }
  }
  for (const key of beforeMap.keys()) if (!afterMap.has(key)) removed.push(key)
  return { added, changed, removed }
}

function cmdDiff(db: string, revision?: string): void {
  const repo = repoDirOf(db)
  const rev = revision ?? 'HEAD'
  if (!existsSync(join(repo, '.git'))) throw new Error('还没有 git 仓库，先运行 snap。')
  if (!existsSync(db)) throw new Error(`库不存在：${db}`)
  const conn = new DatabaseSync(db, { readOnly: true })
  let any = false
  const report: string[] = []
  try {
    for (const table of TABLES) {
      const before = readNdjsonAt(repo, rev, table)
      const after = readTableFromDb(conn, table)
      if (before === null) {
        report.push(`${table}: ${rev} 里没有这份表，当前 ${after.length} 行`)
        any = true
        continue
      }
      const d = diffTable(table, before, after)
      if (d.added.length === 0 && d.changed.length === 0 && d.removed.length === 0) continue
      any = true
      const parts = []
      if (d.added.length > 0)
        parts.push(`新增 ${d.added.length} 条（${d.added.slice(0, 8).join('、')}${d.added.length > 8 ? '…' : ''}）`)
      if (d.changed.length > 0) {
        const detail = d.changed
          .slice(0, 6)
          .map((c) => `#${c.key} ${c.fields.join('/')}`)
          .join('， ')
        parts.push(`修改 ${d.changed.length} 条（${detail}${d.changed.length > 6 ? '…' : ''}）`)
      }
      if (d.removed.length > 0)
        parts.push(
          `删除 ${d.removed.length} 条（${d.removed.slice(0, 8).join('、')}${d.removed.length > 8 ? '…' : ''}）`,
        )
      report.push(`${table}: ${parts.join('；')}`)
    }
  } finally {
    conn.close()
  }
  if (!any) {
    console.log(`当前库与 ${rev} 相比没有差异。`)
    return
  }
  console.log(`当前库与 ${rev} 相比：`)
  for (const line of report) console.log(`  ${line}`)
}

/**
 * 从某个版本把库重建回来。
 * 顺序不能变：校验 schema → 强制备份 → 事务内清空并写回 → 重建 FTS → 校验行数。
 */
function cmdRestore(db: string, revision?: string): void {
  if (!existsSync(db)) throw new Error(`库不存在：${db}`)
  const repo = repoDirOf(db)
  const rev = revision ?? 'HEAD'
  const metaRaw = git(repo, ['show', `${rev}:meta.json`], { allowFail: true })
  if (metaRaw === undefined) throw new Error(`${rev} 里没有 meta.json，无法回退`)
  const meta = JSON.parse(metaRaw) as { user_version?: number }

  const conn = new DatabaseSync(db)
  try {
    const currentSchema = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
    // Only a snapshot from the exact same schema version as the current database may restore; snapshots from
    // any older or newer schema are refused rather than upgraded or filled with NULL columns.
    if (meta.user_version === undefined) {
      throw new Error('快照没有 user_version 字段（可能是旧格式快照），无法回退')
    }
    const snapshotSchema = Number(meta.user_version)
    if (snapshotSchema !== currentSchema) {
      throw new Error(`schema 不匹配：快照是 ${meta.user_version}，当前库是 ${currentSchema}；拒绝回退，以免丢字段`)
    }
    // 1) 写库前先留退路：同一个 `.bak`，只留最近一份。VACUUM INTO 不能覆盖已存在文件，
    //    所以先写 .bak.tmp，成功后再 rename 盖过去；失败只删 .tmp，旧的 .bak 保持原样。
    const backupPath = `${db}.bak`
    const backupTemp = `${backupPath}.tmp`
    rmSync(backupTemp, { force: true })
    try {
      conn.exec(`VACUUM INTO '${backupTemp.replace(/\\/g, '/')}'`)
      renameSync(backupTemp, backupPath)
    } catch (error) {
      rmSync(backupTemp, { force: true })
      throw error
    }
    console.log(`已备份当前库：${backupPath}`)

    // 2) 先把 FTS 与主表对齐，否则 DELETE 时触发器的 delete 指令会对不上
    conn.exec("INSERT INTO faults_fts(faults_fts) VALUES('rebuild')")

    const data: Record<string, Row[]> = {}
    for (const table of TABLES) data[table] = readNdjsonAt(repo, rev, table) ?? []

    // 快照里只有已确认、未撤回的行（`LIVE_ROW`），所以整表清空会把书里另一半一起抹掉：
    // 待确认草稿、挂在父条目下的改动、撤回进回收站的条目。它们不在版本库里，回退也就没有义务管它们，
    // 但丢掉它们是回退顺手造成的损失。先原样收下来，写完快照的行之后原样放回去。
    //
    // 这也让「回退」与「misses 不倒退」是同一个道理：回退只把答案回到那一版，不抹掉这期间人还在做的事。
    const kept: Record<string, Row[]> = {}
    for (const table of TABLES) {
      const { columns } = tableShape(conn, table)
      kept[table] = conn
        .prepare(`SELECT * FROM "${table}" WHERE NOT (${liveRowWhere(conn, table)}) ORDER BY rowid`)
        .all()
        .map((row) => rowToObject(row, columns))
    }

    // 3) 事务内清空并写回（保留触发器，让它们照常维护 FTS 与版本号）
    //
    // 清空只针对 `TABLES` 里的表，而这一版的 `TABLES` 只有 `faults`。`misses` 不在其中，所以回退
    // **既不读也不写**它：旧快照里可能还带着 `miss.ndjson`（11-21 那份就有），这里有意忽略——
    // 未命中问题是使用记录，回退条目不该让这批问句倒退，更不该把它们抹掉。回退前那句
    // `DELETE FROM misses` 已经去掉。`faults` 里未确认的行同理，见第 2 步的 `kept`。
    conn.exec('BEGIN')
    try {
      for (const table of TABLES) conn.exec(`DELETE FROM "${table}"`)
      for (const table of TABLES) {
        const rows = data[table]
        if (rows.length === 0) continue
        // 快照 schema 已核对与当前库严格相等，两边列一致，直接按当前库列名写回。
        const { columns } = tableShape(conn, table)
        const columnSql = columns.map((c) => `"${c}"`).join(', ')
        const placeholders = columns.map(() => '?').join(', ')
        const insert = conn.prepare(`INSERT INTO "${table}" (${columnSql}) VALUES (${placeholders})`)
        for (const row of rows) {
          insert.run(...columns.map((c) => (row[c] ?? null) as import('node:sqlite').SQLInputValue))
        }
        // 第 2 步收下的非确认行原样放回。父行回退后可能已经不在（快照里没有它），
        // 那样这行会带着指向空父的 parent_id 留在库里，所以先筛掉父已不在的子行。
        for (const row of kept[table] ?? []) {
          const parent = row.parent_id === undefined || row.parent_id === null ? null : Number(row.parent_id)
          if (parent !== null) {
            const alive = Number(
              (conn.prepare(`SELECT count(*) AS n FROM "${table}" WHERE id = ?`).get(parent) as { n: number }).n,
            )
            if (alive === 0) continue
          }
          insert.run(...columns.map((c) => (row[c] ?? null) as import('node:sqlite').SQLInputValue))
        }
      }
      conn.exec('COMMIT')
    } catch (error) {
      conn.exec('ROLLBACK')
      throw error
    }

    // 4) 再重建一次索引，确保与主表一致
    conn.exec("INSERT INTO faults_fts(faults_fts) VALUES('rebuild')")

    // 5) 校验行数
    const problems = []
    for (const table of TABLES) {
      // 比的是已确认的行：快照里只存这些，库里另外那些（草稿、改动、回收站）不算进这一版。
      // 期望行数以本次读到的快照文件本身为准（不另读 meta 里的重复计数，避免两处不一致）。
      const actual = Number(
        (conn.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${liveRowWhere(conn, table)}`).get() as { n: number })
          .n,
      )
      const expected = data[table].length
      if (actual !== expected) problems.push(`${table}: 期望 ${expected}，实际 ${actual}`)
    }
    if (problems.length > 0) throw new Error(`回退后行数不符：\n  ${problems.join('\n  ')}`)

    console.log(`已回退到 ${rev}（schema ${meta.user_version}）`)
    for (const table of TABLES) {
      const other = (kept[table] ?? []).length
      console.log(
        `  ${table.padEnd(14)} ${data[table].length} 行${other > 0 ? `（另有 ${other} 行未确认原样保留）` : ''}`,
      )
    }
  } finally {
    conn.close()
  }
}

/**
 * 一句话摘要，同时回答「有没有可提交的改动」——面板的预填文案与「提交」按钮的可用性都必须来自这里，
 * 否则会出现「摘要说没变、按钮却能点」这种自相矛盾。
 *
 * 只比 faults：未命中问题是使用记录，查表一次就会变，把它们算进改动会让默认文案每次都是
 * 「新增 1 条」，那是噪音。首次提交（HEAD 里还没有 faults.jsonl）单独给一句。
 */
function cmdSuggest(db: string, asJson: boolean): void {
  if (!existsSync(db)) throw new Error(`库不存在：${db}`)
  const repo = repoDirOf(db)
  const conn = new DatabaseSync(db, { readOnly: true })
  let note = ''
  let changed = false
  try {
    const after = readTableFromDb(conn, 'faults')
    const before = existsSync(join(repo, '.git')) ? readNdjsonAt(repo, 'HEAD', 'faults') : null
    if (before === null) {
      note = `首次提交，共 ${after.length} 条`
      changed = true
    } else {
      const d = diffTable('faults', before, after)
      const parts = []
      if (d.added.length > 0) parts.push(`新增 ${d.added.length} 条`)
      if (d.changed.length > 0) parts.push(`修改 ${d.changed.length} 条`)
      if (d.removed.length > 0) parts.push(`删除 ${d.removed.length} 条`)
      note = parts.join('，')
      changed = parts.length > 0
    }
  } finally {
    conn.close()
  }
  if (asJson) {
    process.stdout.write(JSON.stringify({ note, changed }) + '\n')
    return
  }
  console.log(changed ? note : '没有改动。')
}

function main() {
  const { db, rest } = parseArgs(process.argv.slice(2))
  const command = rest[0] ?? 'help'
  try {
    if (command === 'snap') cmdSnap(db, rest.slice(1).join(' '))
    else if (command === 'log') cmdLog(db, rest.includes('--json'))
    else if (command === 'diff') cmdDiff(db, rest[1])
    else if (command === 'suggest') cmdSuggest(db, rest.includes('--json'))
    else if (command === 'restore') cmdRestore(db, rest[1])
    else {
      console.log(
        [
          'faultbook 历史快照',
          '',
          '  node scripts/history.ts snap [备注]      导出并提交（无变化则不提交）',
          '  node scripts/history.ts log              看历史',
          '  node scripts/history.ts diff [rev]       看当前库与某版的差异（默认 HEAD）',
          '  node scripts/history.ts restore [rev]    用某版重建库（会先备份当前库）',
          '  node scripts/history.ts log --json       机器可读的历史（面板用）',
          '',
          `  默认库：${defaultDb}`,
          '  用 --db <路径> 指定别的库',
        ].join('\n'),
      )
    }
  } catch (error) {
    console.error(`错误：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

main()

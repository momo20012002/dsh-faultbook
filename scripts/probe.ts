#!/usr/bin/env node
/**
 * 副本验证的统一入口：先证明「打开的就是指定的那本」，再决定能不能写。
 *
 * 库路径按 `$DSH_HOME/dsh-faultbook/config.json` 与给定工作区解析，相对路径按 `process.cwd()` 解析。
 * 为避免实际打开的库与调用方预期不一致，脚本在打开前先过三道闸门：
 *
 *   1. 断言解析出的库文件路径逐字等于 `--book` 给的路径，不等就退出码 9；
 *   2. 默认只读打开（`readOnly: true`），要写必须显式加 `--write`；
 *   3. 结束时打印读/写的行数，标出本次是否改动了行数。
 *
 * 它只服务开发时的验证，不进发布包（不在 package.json 的 files 白名单里），也不被 src/ 引用。
 *
 * 用法：
 *   npm run probe -- --book <库文件路径> [--exec <工作区路径>] [--write] [--sql "SELECT ..."]
 *   npm run probe -- --book <库文件路径> --sql "SELECT COUNT(*) AS n FROM faults"
 *
 * 参数：
 *   --book   要验证的库文件，写成绝对路径最稳（相对路径按当前目录解析后再比对）
 *   --exec   交给 storeFor 的工作区，默认是当前目录；它决定读设置文件里的哪一条记录
 *   --write  允许写。不加时连接是只读的，写语句会直接失败
 *   --sql    跑一条只读查询并打印结果（可重复给多条）
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** 退出码：与 node 的常规退出区分开，脚本里一看就知道是闸门拦下的。 */
const EXIT_MISMATCH = 9
const EXIT_USAGE = 2

function usage(message: string): never {
  console.error(message)
  console.error('用法：npm run probe -- --book <库文件路径> [--exec <工作区路径>] [--write] [--sql "..."]')
  process.exit(EXIT_USAGE)
}

const argv = process.argv.slice(2)
const flags: { book: string | null; exec: string; write: boolean; sql: string[] } = {
  book: null,
  exec: process.cwd(),
  write: false,
  sql: [],
}
for (let index = 0; index < argv.length; index += 1) {
  const flag = argv[index]
  const value = argv[index + 1]
  if (flag === '--book') flags.book = value
  else if (flag === '--exec') flags.exec = value
  else if (flag === '--sql') flags.sql.push(value)
  else if (flag === '--write') {
    flags.write = true
    continue
  } else usage(`未知参数：${flag}`)
  index += 1
}
if (!flags.book) usage('缺少 --book：要说清这次验证的是哪一本')

const asked = resolve(flags.book)
const workspace = resolve(flags.exec)
if (!existsSync(asked) || !statSync(asked).isFile()) {
  console.error(`中止：指定的库文件不存在：${asked}`)
  process.exit(EXIT_USAGE)
}

// ---- 闸门一：解析出来的路径必须逐字等于 --book ----
// 不 import src/（那是 .ts，脚本要能直接 node 跑），也不开 lib 产物（它只导出插件的 apply）。
// 所以照 src/store.ts 的 databaseFile 把同一套规则写一遍：设置文件按「工作区默认库路径」这一条作键，
// 它的 dbPath 优先（相对工作区解析），否则 <工作区>/.dsh-faultbook/faultbook.db。
// 规则变了要两边一起改——这条注释就是提醒，test/probe-parity.test.ts 会在走散时变红。
const DB_DIR = '.dsh-faultbook'
const DB_FILE = 'faultbook.db'
const CONFIG_FILE = 'config.json'
const defaultBook = resolve(workspace, DB_DIR, DB_FILE)
const configPath = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'dsh-faultbook', CONFIG_FILE)
let chosen: unknown
try {
  const entry = JSON.parse(readFileSync(configPath, 'utf8'))[defaultBook] as { dbPath?: unknown } | undefined
  chosen = entry !== null && typeof entry === 'object' ? entry.dbPath : undefined
} catch {
  chosen = undefined
}
const resolved =
  typeof chosen === 'string' && chosen.trim() && resolve(workspace, chosen.trim()) !== defaultBook
    ? resolve(workspace, chosen.trim())
    : defaultBook

if (resolve(resolved) !== asked) {
  console.error('中止：打开的会是你没指定的那本书')
  console.error(`  解析结果：${resolve(resolved)}`)
  console.error(`  你指定的：${asked}`)
  console.error(`  工作区：  ${workspace}`)
  console.error('  原因通常是：--exec 指错了工作区，或设置文件里那个工作区的记录写着别的绝对路径。')
  process.exit(EXIT_MISMATCH)
}
console.log(`闸门通过，打开的是：${asked}`)
console.log(`写入：${flags.write ? '允许（--write）' : '不允许（默认只读）'}`)

// ---- 闸门二：默认只读 ----
const db = new DatabaseSync(asked, { readOnly: !flags.write })
const countOf = (table: string): number | null => {
  try {
    return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)
  } catch {
    return null
  }
}
const before = { faults: countOf('faults'), misses: countOf('misses') }
console.log(`打开前：faults ${before.faults} 行，misses ${before.misses} 行`)

let exitCode = 0
try {
  for (const statement of flags.sql) {
    const rows = db.prepare(statement).all()
    console.log(`\n${statement}`)
    if (rows.length === 0) console.log('  （没有结果行）')
    for (const row of rows.slice(0, 50)) console.log(' ', JSON.stringify(row))
    if (rows.length > 50) console.log(`  …另有 ${rows.length - 50} 行未打印`)
  }
  if (flags.sql.length === 0) console.log('\n（只打开了库，没有给 --sql；闸门已经过了）')
} catch (error) {
  console.error(`查询失败：${error instanceof Error ? error.message : String(error)}`)
  exitCode = 1
} finally {
  const after = { faults: countOf('faults'), misses: countOf('misses') }
  db.close()
  const written = after.faults !== before.faults || after.misses !== before.misses
  console.log(`\n关闭前：faults ${after.faults} 行，misses ${after.misses} 行`)
  console.log(written ? '注意：这次验证改动了库（行数有变化）' : '这次验证没有改动库（行数不变）')
}
process.exit(exitCode)

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The script published beside the bundle: `<package>/scripts/history.ts`.
 *
 * The source module sits at `src` and the built host at `lib`, so the package root is one or two directories
 * up depending on which half is running; look for the script instead of counting solution.
 */
export function historyScriptPath(): string {
  let dir = import.meta.dirname
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'scripts', 'history.ts')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error('找不到 scripts/history.ts，插件包不完整')
}

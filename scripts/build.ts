// dsh-faultbook build script (esbuild).
//   host:   src/index.ts          -> lib/index.js   (ESM, node builtins kept)
//   client: src/client/index.ts   -> lib/client.js  (wrapped for __ModuleLoader__)
// Artifacts stay single-file: bundle both halves, and take react from the loader's require.
import { createRequire } from 'node:module'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
let esbuild
try {
  esbuild = require('esbuild')
} catch {
  throw new Error('esbuild 未安装,请先在插件目录运行 `npm install`,再 `npm run build`')
}
const { build } = esbuild

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const ID = 'dsh-faultbook'

mkdirSync(join(root, 'lib'), { recursive: true })
// Declarations are emitted by tsc after this script; a type file for a module that was renamed or deleted
// would otherwise stay behind and ship in the package (`files` includes lib/types).
rmSync(join(root, 'lib', 'types'), { recursive: true, force: true })

await build({
  entryPoints: [join(root, 'src', 'index.ts')],
  outfile: join(root, 'lib', 'index.js'),
  format: 'esm',
  platform: 'node',
  bundle: true,
  target: 'node22',
  sourcemap: false,
  logLevel: 'warning',
})

// The client half appears once its source does; until then the host bundle alone is the artifact.
const clientEntry = join(root, 'src', 'client', 'index.ts')
if (existsSync(clientEntry)) {
  const clientBanner = `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => { const module = { exports: {} }; const exports = module.exports; Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });`
  const clientFooter = `return module.exports; } });`
  await build({
    entryPoints: [clientEntry],
    outfile: join(root, 'lib', 'client.js'),
    format: 'cjs',
    platform: 'browser',
    bundle: true,
    external: ['react', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-store'],
    target: 'es2020',
    banner: { js: clientBanner },
    footer: { js: clientFooter },
    sourcemap: false,
    logLevel: 'warning',
  })
  // The same bundle under a .cjs name: package exports can then describe it as CommonJS without the
  // ESM/CJS ambiguity publint reports for a .js file inside "type": "module". The DSH loader still reads
  // lib/client.js by path; both files are byte-identical.
  copyFileSync(join(root, 'lib', 'client.js'), join(root, 'lib', 'client.cjs'))
  console.log('build ok -> lib/index.js, lib/client.js, lib/client.cjs')
} else {
  console.log('build ok -> lib/index.js (client source not written yet)')
}

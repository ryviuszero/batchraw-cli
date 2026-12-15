import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '..')
const repoRoot = pkgRoot
const distDir = resolve(pkgRoot, 'dist')

rmSync(distDir, { recursive: true, force: true })
mkdirSync(distDir, { recursive: true })

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  minify: false,
  external: ['jpeg-js', 'utif2', 'libraw-wasm', 'libraw-wasm/*'],
  nodePaths: [resolve(repoRoot, 'node_modules')],
}

await Promise.all([
  build({
    ...shared,
    entryPoints: [resolve(pkgRoot, 'src/cli.ts')],
    outfile: resolve(distDir, 'cli.js'),
    banner: { js: '#!/usr/bin/env node' },
  }),
  build({
    ...shared,
    entryPoints: [resolve(pkgRoot, 'src/index.ts')],
    outfile: resolve(distDir, 'index.js'),
  }),
  build({
    ...shared,
    entryPoints: [resolve(pkgRoot, 'src/unpack-worker.ts')],
    outfile: resolve(distDir, 'unpack-worker.js'),
  }),
])

try {
  chmodSync(resolve(distDir, 'cli.js'), 0o755)
} catch {
  // Windows does not require POSIX execute bits; npm sets bin shims on publish/install.
}

const tscBin = resolve(repoRoot, 'node_modules/typescript/bin/tsc')
execFileSync(process.execPath, [tscBin, '-p', resolve(pkgRoot, 'tsconfig.json')], {
  cwd: pkgRoot,
  stdio: 'inherit',
})
copyFileSync(resolve(pkgRoot, 'src/index.d.ts'), resolve(distDir, 'index.d.ts'))

console.log('Built packages/cli/dist (cli.js, index.js, index.d.ts, types.d.ts, unpack-worker.js)')

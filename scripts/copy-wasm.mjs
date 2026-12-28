import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'node_modules/@rhwp/core/rhwp_bg.wasm')
const destDir = join(root, 'src/renderer/public')
const dest = join(destDir, 'rhwp_bg.wasm')

if (!existsSync(src)) {
  console.warn('[copy-wasm] @rhwp/core WASM not found, skip')
  process.exit(0)
}

mkdirSync(destDir, { recursive: true })
copyFileSync(src, dest)
console.log('[copy-wasm] copied rhwp_bg.wasm -> src/renderer/public/')

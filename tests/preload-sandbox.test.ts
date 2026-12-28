import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()

describe('sandboxed preload CommonJS output', () => {
  it('keeps sandbox enabled and points BrowserWindow at a .cjs preload', () => {
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
    const vite = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')

    expect(main).toMatch(/sandbox:\s*true/)
    expect(main).toContain('../preload/index.cjs')
    expect(main).not.toContain('../preload/index.mjs')
    expect(vite).toMatch(/format:\s*'cjs'/)
    expect(vite).toMatch(/entryFileNames:\s*'index\.cjs'/)
    expect(builder).toContain('out/preload/index.cjs')
  })

  it('emits a CommonJS preload bundle without top-level import when built', () => {
    const built = join(root, 'out/preload/index.cjs')
    if (!existsSync(built)) return
    const source = readFileSync(built, 'utf8')
    expect(source).toMatch(/require\(/)
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).toContain('hanEditor')
  })
})

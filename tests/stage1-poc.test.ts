import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHwpxPackage, saveHwpxPackage } from '../src/shared/hwpx/package'
import { firstZipEntry, listZipLocalEntries } from '../src/shared/hwpx/zip-inspect'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { PatchError } from '../src/shared/hwpx/patcher'
import { atomicWriteFile, ensureBackup, leftoverTempFiles } from '../src/shared/hwpx/file-safety'
import { DiffNavigator } from '../src/shared/diff/navigator'
import { ProjectHub } from '../src/shared/refs/project-hub'
import { extractTextFromFile } from '../src/shared/refs/extract-text'
import { ANTI_FABRICATION_RULE, buildSystemPrompt } from '../src/shared/ai/prompt'
import { installRhwpRuntimePolyfill } from '../src/shared/rhwp/polyfill'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')
const mdPath = join(process.cwd(), 'tests/fixtures/sample-project.md')
const txtPath = join(process.cwd(), 'tests/fixtures/sample-notes.txt')

const temps: string[] = []
afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  return { bytes, pkg }
}

describe('Stage 1 PoC', () => {
  it('1. @rhwp/core loads WASM offline and renders non-empty SVG pages', async () => {
    installRhwpRuntimePolyfill()
    const init = (await import('@rhwp/core')).default
    const { HwpDocument } = await import('@rhwp/core')
    const wasm = readFileSync(join(process.cwd(), 'node_modules/@rhwp/core/rhwp_bg.wasm'))
    await init({ module_or_path: wasm })
    const bytes = new Uint8Array(readFileSync(fixturePath))
    const doc = new HwpDocument(bytes)
    try {
      expect(doc.pageCount()).toBeGreaterThanOrEqual(1)
      const svg = doc.renderPageSvg(0)
      expect(svg.includes('<svg')).toBe(true)
      expect(svg.length).toBeGreaterThan(100)
    } finally {
      doc.free()
    }
  })

  it('2. mimetype stays the first ZIP entry and is stored uncompressed after patch+save', async () => {
    const { pkg } = await loadFixture()
    const history = new PatchHistory(pkg, readFileSync(fixturePath))
    const index = history.index()
    const target = index.formSlots.find((s) => s.labelText === '과제명')?.targetNodeId
    expect(target).toBeTruthy()
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target!, newText: '샘플 EMS 구축 과제' }])
    const saved = await saveHwpxPackage(history.current)
    const first = firstZipEntry(saved)
    expect(first?.name).toBe('mimetype')
    expect(first?.compressionMethod).toBe(0)
    expect(saved.subarray(0, 2).toString()).toBe('PK')
  })

  it('3. unmodified ZIP entries keep identical SHA-256 hashes after save', async () => {
    const { pkg } = await loadFixture()
    const watch = pkg.listNames().filter((n) => n.startsWith('BinData/') || n === 'Contents/header.xml' || n.startsWith('META-INF/'))
    const before = Object.fromEntries(watch.filter((n) => pkg.get(n) && !pkg.get(n)!.directory).map((n) => [n, pkg.sha256(n)]))
    const history = new PatchHistory(pkg, readFileSync(fixturePath))
    const target = history.index().formSlots.find((s) => s.labelText === '수행기관')?.targetNodeId
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target!, newText: '(주)샘플기업' }])
    const saved = await saveHwpxPackage(history.current)
    const reloaded = await loadHwpxPackage(saved)
    for (const [name, hash] of Object.entries(before)) {
      expect(reloaded.sha256(name), name).toBe(hash)
    }
  })

  it('4. fill_table_cell updates text while preserving cellAddr, cellSpan, header/footer, charPrIDRef', async () => {
    const { pkg } = await loadFixture()
    const beforeXml = pkg.getText('Contents/section0.xml')
    expect(beforeXml).toContain('<hp:header')
    expect(beforeXml).toContain('<hp:footer')
    const history = new PatchHistory(pkg, readFileSync(fixturePath))
    const cell = history.index().cells.find((c) => c.text === '' && c.colAddr === 1 && c.rowAddr === 1)
    expect(cell).toBeTruthy()
    const charPr = history.index().paragraphs.find((p) => p.cellNodeId === cell!.nodeId)?.firstCharPrIDRef
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: cell!.nodeId, newText: '샘플 EMS 구축 과제' }])
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('샘플 EMS 구축 과제')
    expect(xml).toContain(`colAddr="${cell!.colAddr}"`)
    expect(xml).toContain(`rowAddr="${cell!.rowAddr}"`)
    expect(xml).toContain(`colSpan="${cell!.colSpan}"`)
    expect(xml).toContain(`rowSpan="${cell!.rowSpan}"`)
    expect(xml).toContain('<hp:header')
    expect(xml).toContain('<hp:footer')
    expect(xml).toContain(`charPrIDRef="${charPr}"`)
    const after = history.index().cells.find((c) => c.nodeId === cell!.nodeId)
    expect(after?.text).toBe('샘플 EMS 구축 과제')
    expect(after?.colSpan).toBe(cell!.colSpan)
    expect(after?.rowSpan).toBe(cell!.rowSpan)
    expect(after?.borderFillIDRef).toBe(cell!.borderFillIDRef)
  })

  it('5. insert_image adds BinData, registers content.hpf, and inserts hp:pic', async () => {
    const { pkg } = await loadFixture()
    const history = new PatchHistory(pkg, readFileSync(fixturePath))
    const target = history.index().paragraphs.find((p) => p.text.includes('작성 안내'))
    expect(target).toBeTruthy()
    const png = readFileSync(fixturePath) && Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target!.nodeId,
        imageDataBase64: png.toString('base64'),
        mimeType: 'image/png',
        widthMm: 30,
        heightMm: 12,
        caption: '샘플 삽입 이미지'
      }
    ])
    const names = history.current.listNames()
    expect(names.some((n) => /^BinData\/image\d+\.png$/.test(n) && n !== 'BinData/image1.png')).toBe(true)
    const hpf = history.current.getText('Contents/content.hpf')
    expect(hpf).toMatch(/opf:item id="image\d+"/)
    expect(hpf).toContain('BinData/image')
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('<hp:pic')
    expect(xml).toContain('binaryItemIDRef="image')
  })

  it('6. single-transaction undo/redo restores state and dry-run rejects invalid patches atomically', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const originalA = history.index().cells.find((c) => c.rowAddr === 1 && c.colAddr === 1)?.text ?? ''
    const originalB = history.index().cells.find((c) => c.rowAddr === 2 && c.colAddr === 3)?.text ?? ''
    const slots = history.index().formSlots
    const a = slots.find((s) => s.labelText === '과제명')!.targetNodeId
    const b = slots.find((s) => s.labelText === '담당자')!.targetNodeId
    await history.applyTurn([
      { type: 'fill_table_cell', nodeId: a, newText: '샘플 EMS 구축 과제' },
      { type: 'fill_table_cell', nodeId: b, newText: '샘플 담당' }
    ])
    expect(history.undoCount).toBe(1)
    expect(history.index().cells.find((c) => c.nodeId === a)?.text).toBe('샘플 EMS 구축 과제')
    await history.undo()
    expect(history.index().cells.find((c) => c.nodeId === a)?.text).toBe(originalA)
    expect(history.index().cells.find((c) => c.nodeId === b)?.text).toBe(originalB)
    await history.redo()
    expect(history.index().cells.find((c) => c.nodeId === a)?.text).toBe('샘플 EMS 구축 과제')

    const snapshot = history.current.getText('Contents/section0.xml')
    await expect(
      history.applyTurn([
        { type: 'fill_table_cell', nodeId: a, newText: '다시 수정' },
        { type: 'fill_table_cell', nodeId: 'sec0:tbl:missing:r0c0', newText: '실패해야 함' }
      ])
    ).rejects.toBeInstanceOf(PatchError)
    expect(history.current.getText('Contents/section0.xml')).toBe(snapshot)
  })

  it('7. auto-backup runs before first save and atomic write leaves no .tmp files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-editer-'))
    temps.push(dir)
    const target = join(dir, 'deliverable.hwpx')
    copyFileSync(fixturePath, target)
    const backed = new Set<string>()
    const backup = ensureBackup(target, backed)
    expect(backup).toBeTruthy()
    expect(existsSync(backup!)).toBe(true)
    expect(sha256(readFileSync(backup!))).toBe(sha256(readFileSync(fixturePath)))
    expect(ensureBackup(target, backed)).toBeNull()

    const { pkg } = await loadFixture()
    const history = new PatchHistory(pkg, readFileSync(target))
    const nodeId = history.index().formSlots.find((s) => s.labelText === '구축 기간')!.targetNodeId
    await history.applyTurn([{ type: 'fill_table_cell', nodeId, newText: '2026-03-01 ~ 2026-11-30' }])
    const saved = await saveHwpxPackage(history.current)
    atomicWriteFile(target, saved)
    expect(leftoverTempFiles(target)).toEqual([])
    expect(existsSync(`${target}.tmp.${process.pid}`)).toBe(false)
    const reloaded = await loadHwpxPackage(readFileSync(target))
    expect(indexHwpxPackage(reloaded).cells.find((c) => c.nodeId === nodeId)?.text).toContain('2026-03-01')
  })

  it('8. multi-diff navigation cycles through modified nodes', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const slots = history.index().formSlots
    const ops = [
      { type: 'fill_table_cell' as const, nodeId: slots.find((s) => s.labelText === '과제명')!.targetNodeId, newText: '샘플 EMS 구축 과제' },
      { type: 'fill_table_cell' as const, nodeId: slots.find((s) => s.labelText === '수행기관')!.targetNodeId, newText: '(주)샘플기업' },
      { type: 'fill_table_cell' as const, nodeId: slots.find((s) => s.labelText === '담당자')!.targetNodeId, newText: '샘플 담당' }
    ]
    const tx = await history.applyTurn(ops)
    expect(tx.changes.length).toBe(3)
    const nav = new DiffNavigator(tx.changes)
    expect(nav.snapshot().label).toBe('1 / 3')
    expect(nav.next()?.nodeId).toBe(tx.changes[1].nodeId)
    expect(nav.snapshot().label).toBe('2 / 3')
    expect(nav.next()?.nodeId).toBe(tx.changes[2].nodeId)
    expect(nav.next()?.nodeId).toBe(tx.changes[0].nodeId)
    expect(nav.prev()?.nodeId).toBe(tx.changes[2].nodeId)
  })

  it('9. project reference hub persists, filters ON/OFF, and extracts md/txt/hwpx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-hub-'))
    temps.push(dir)
    const hub = new ProjectHub(dir)
    const project = hub.createProject('샘플 프로젝트')
    await hub.addReferenceFile(project.id, mdPath)
    await hub.addReferenceFile(project.id, txtPath)
    await hub.addReferenceFile(project.id, fixturePath)
    const loaded = hub.load(project.id)!
    expect(loaded.files).toHaveLength(3)
    const md = loaded.files.find((f) => f.ext === '.md')!
    hub.setFileEnabled(project.id, md.id, false)
    const ctx = hub.enabledContext(project.id)
    expect(ctx).not.toContain('전력 절감률 수치는 이 메모에 포함되어 있지 않다.')
    expect(ctx).toContain('(주)샘플기업')
    expect(await extractTextFromFile(mdPath)).toContain('샘플 EMS 구축 과제')
    expect(await extractTextFromFile(txtPath)).toContain('(주)샘플기업')
    expect(await extractTextFromFile(fixturePath)).toContain('샘플 EMS 구축 과제')

    const hub2 = new ProjectHub(dir)
    const persisted = hub2.load(project.id)
    expect(persisted?.files).toHaveLength(3)
    expect(persisted?.files.find((f) => f.id === md.id)?.enabled).toBe(false)
  })

  it('10. AI system prompt includes the [확인 필요: ○○○] anti-fabrication rule', async () => {
    const { pkg } = await loadFixture()
    const prompt = buildSystemPrompt(indexHwpxPackage(pkg))
    expect(prompt).toContain('[확인 필요: ○○○]')
    expect(prompt).toContain(ANTI_FABRICATION_RULE)
    expect(prompt).toContain('절대 만들어내지 마십시오')
  })
})

describe('fixture packaging', () => {
  it('fixture mimetype is first and STORE', () => {
    const bytes = readFileSync(fixturePath)
    const entries = listZipLocalEntries(bytes)
    expect(entries[0]?.name).toBe('mimetype')
    expect(entries[0]?.compressionMethod).toBe(0)
  })
})

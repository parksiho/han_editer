import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { installRhwpRuntimePolyfill } from '../src/shared/rhwp/polyfill'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { parseRhwpJson, readHwpxSectionXmls, type RhwpControl, type RhwpPageInfo, type RhwpTextRun } from '../src/shared/hwpx/direct-edit'
import { locateChangeRect, locateChangeRects, type PageLayoutSnapshot } from '../src/shared/hwpx/change-layout'
import { clientPointToPagePoint } from '../src/shared/hwpx/direct-edit'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadRhwp() {
  installRhwpRuntimePolyfill()
  const init = (await import('@rhwp/core')).default
  const { HwpDocument } = await import('@rhwp/core')
  const wasm = readFileSync(join(process.cwd(), 'node_modules/@rhwp/core/rhwp_bg.wasm'))
  await init({ module_or_path: wasm })
  return HwpDocument
}

async function loadLayouts(bytes: Uint8Array): Promise<PageLayoutSnapshot[]> {
  const HwpDocument = await loadRhwp()
  const doc = new HwpDocument(bytes)
  try {
    const layouts: PageLayoutSnapshot[] = []
    for (let page = 0; page < doc.pageCount(); page++) {
      layouts.push({
        page,
        pageInfo: parseRhwpJson<RhwpPageInfo>(doc.getPageInfo(page), { pageIndex: page, width: 0, height: 0 }),
        textRuns: parseRhwpJson<{ runs?: RhwpTextRun[] }>(doc.getPageTextLayout(page), { runs: [] }).runs ?? [],
        controls: parseRhwpJson<{ controls?: RhwpControl[] }>(doc.getPageControlLayout(page), { controls: [] }).controls ?? []
      })
    }
    return layouts
  } finally {
    doc.free()
  }
}

describe('change location highlights', () => {
  it('places filled table-cell highlights on the actual cell boxes', async () => {
    const bytes = new Uint8Array(readFileSync(fixturePath))
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, Buffer.from(bytes))
    const labels = ['과제명', '수행기관', '담당자', '구축 기간', '주요 성과', '전력 절감률']
    const ops = labels.map((label) => {
      const slot = history.index().formSlots.find((item) => item.labelText === label)
      if (!slot) throw new Error(`missing ${label}`)
      return { type: 'fill_table_cell' as const, nodeId: slot.targetNodeId, newText: `${label} 값` }
    })
    const tx = await history.applyTurn(ops)
    const afterBytes = tx.afterBytes
    const afterIndex = history.index()
    const layouts = await loadLayouts(new Uint8Array(afterBytes))
    const sections = await readHwpxSectionXmls(new Uint8Array(afterBytes))
    const located = locateChangeRects(layouts, sections, afterIndex, tx.changes)
    expect(located).toHaveLength(6)

    const title = locateChangeRect(layouts, sections, afterIndex, 'sec0:pord:0')
    expect(title).not.toBeNull()

    for (const item of located) {
      expect(item.page).toBe(0)
      expect(item.rect.w).toBeGreaterThan(80)
      expect(item.rect.h).toBeGreaterThan(16)
      expect(item.rect.y).toBeGreaterThan((title?.rect.y ?? 0) + (title?.rect.h ?? 0) - 1)
      const cell = afterIndex.cells.find((entry) => entry.nodeId === item.change.nodeId)
      expect(cell).toBeTruthy()
    }

    const period = located.find((item) => afterIndex.cells.find((cell) => cell.nodeId === item.change.nodeId && cell.rowAddr === 3 && cell.colAddr === 3))
    expect(period?.rect.x).toBeGreaterThan(480)
    expect(period?.rect.y).toBeGreaterThan(250)
  })

  it('keeps cell coordinates stable under zoom and scroll mapping', () => {
    const rect = { x: 220.1, y: 268.3, w: 176.8, h: 24 }
    const page = { width: 793.7, height: 1122.5 }
    const zoomed = clientPointToPagePoint(40 + rect.x * 1.5, 80 + rect.y * 1.5, { left: 40, top: 80, width: page.width * 1.5, height: page.height * 1.5 }, page.width, page.height)
    const scrolled = clientPointToPagePoint(40 + rect.x, -20 + rect.y, { left: 40, top: -20, width: page.width, height: page.height }, page.width, page.height)
    expect(zoomed?.x).toBeCloseTo(rect.x, 5)
    expect(zoomed?.y).toBeCloseTo(rect.y, 5)
    expect(scrolled?.x).toBeCloseTo(rect.x, 5)
    expect(scrolled?.y).toBeCloseTo(rect.y, 5)
  })

  it('omits highlights when the node cannot be located', async () => {
    const bytes = new Uint8Array(readFileSync(fixturePath))
    const pkg = await loadHwpxPackage(bytes)
    const index = indexHwpxPackage(pkg)
    const layouts = await loadLayouts(bytes)
    const sections = await readHwpxSectionXmls(bytes)
    expect(locateChangeRect(layouts, sections, index, 'sec0:tblord:0:r9c9')).toBeNull()
    expect(locateChangeRect(layouts, sections, index, 'sec0:pord:999')).toBeNull()
    expect(
      locateChangeRects(layouts, sections, index, [{ nodeId: 'sec0:tblord:0:r9c9', kind: 'modified', before: '', after: '없음' }])
    ).toEqual([])
  })
})

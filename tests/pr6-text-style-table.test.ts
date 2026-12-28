import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PATCH_TOOLS, buildSystemPrompt } from '../src/shared/ai/prompt'
import { localProposalPreview } from '../src/shared/diff/text-diff'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { loadHwpxPackage, saveHwpxPackage } from '../src/shared/hwpx/package'
import { PatchError, dryRunOps } from '../src/shared/hwpx/patcher'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { ancestor, attr, childElements, descendants, parseXml } from '../src/shared/hwpx/xml'
import type { PatchOp } from '../src/shared/types'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  return { bytes, pkg }
}

function charPrXmlById(headerXml: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of headerXml.matchAll(/<hh:charPr\b[^>]*\bid="([^"]+)"[\s\S]*?<\/hh:charPr>/g)) {
    out[match[1]] = match[0]
  }
  return out
}

function headerCounts(headerXml: string) {
  const doc = parseXml(headerXml)
  const facesRoot = descendants(doc, 'fontfaces')[0]
  const faces = facesRoot ? childElements(facesRoot, 'fontface') : []
  const props = descendants(doc, 'charProperties')[0]
  return {
    fontfacesItemCnt: Number(attr(facesRoot, 'itemCnt', '0')),
    fontfaceCount: faces.length,
    fontCnt: faces.map((face) => ({
      lang: attr(face, 'lang'),
      fontCnt: Number(attr(face, 'fontCnt', '0')),
      fonts: childElements(face, 'font').length,
      faces: childElements(face, 'font').map((font) => attr(font, 'face'))
    })),
    charItemCnt: Number(attr(props, 'itemCnt', '0')),
    charCount: descendants(doc, 'charPr').length,
    charIds: new Set(descendants(doc, 'charPr').map((el) => attr(el, 'id'))),
    borderIds: new Set(descendants(doc, 'borderFill').map((el) => attr(el, 'id')))
  }
}

describe('PR6 set_text_style + create_table', () => {
  it('exposes set_text_style and create_table in AI tools, prompt, and local diff preview', async () => {
    const { pkg } = await loadFixture()
    const names = PATCH_TOOLS.map((tool) => tool.name)
    expect(names).toContain('set_text_style')
    expect(names).toContain('create_table')
    const prompt = buildSystemPrompt(indexHwpxPackage(pkg))
    expect(prompt).toContain('set_text_style')
    expect(prompt).toContain('create_table')

    const stylePreview = localProposalPreview({
      type: 'set_text_style',
      nodeId: 'sec0:pord:3',
      fontName: '맑은 고딕',
      fontSizePt: 12,
      bold: true,
      textColor: '#CC0000'
    })
    expect(stylePreview.after).toContain('맑은 고딕')
    expect(stylePreview.after).toContain('12pt')

    const tablePreview = localProposalPreview({
      type: 'create_table',
      targetNodeId: 'sec0:pord:3',
      rows: 2,
      cols: 2,
      headers: ['항목', '값']
    })
    expect(tablePreview.after).toContain('표 2x2')
    expect(tablePreview.after).toContain('항목 | 값')
  })

  it('set_text_style round-trips cloned charPr, preserves other paragraphs, syncs itemCnt, and drops linesegarray', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const index = history.index()
    const target = index.paragraphs.find((p) => !p.inHeaderFooter && !p.tableNodeId && p.text.includes('본 문서는'))
    const other = index.paragraphs.find((p) => p.nodeId !== target?.nodeId && p.text.includes('작성 안내'))
    expect(target).toBeTruthy()
    expect(other).toBeTruthy()

    const beforeHeader = history.current.getText('Contents/header.xml')
    const beforeCharPr = charPrXmlById(beforeHeader)
    const beforeOtherChar = other!.firstCharPrIDRef
    const beforeTargetChar = target!.firstCharPrIDRef

    const preview = dryRunOps(history.current, [
      {
        type: 'set_text_style',
        nodeId: target!.nodeId,
        fontName: '맑은 고딕',
        fontSizePt: 12,
        bold: true,
        italic: true,
        underline: true,
        textColor: '#CC0000'
      }
    ])
    expect(preview[0]?.after).toContain('맑은 고딕')
    expect(preview[0]?.after).toContain('bold=true')

    await history.applyTurn([
      {
        type: 'set_text_style',
        nodeId: target!.nodeId,
        fontName: '맑은 고딕',
        fontSizePt: 12,
        bold: true,
        italic: true,
        underline: true,
        textColor: '#CC0000'
      }
    ])

    const saved = await saveHwpxPackage(history.current)
    const reloaded = await loadHwpxPackage(saved)
    const afterIndex = indexHwpxPackage(reloaded)
    const afterTarget = afterIndex.paragraphs.find((p) => p.text.includes('본 문서는'))
    const afterOther = afterIndex.paragraphs.find((p) => p.text.includes('작성 안내'))
    expect(afterTarget?.firstCharPrIDRef).toBeTruthy()
    expect(afterTarget?.firstCharPrIDRef).not.toBe(beforeTargetChar)
    expect(afterOther?.firstCharPrIDRef).toBe(beforeOtherChar)

    const afterHeader = reloaded.getText('Contents/header.xml')
    const afterCharPr = charPrXmlById(afterHeader)
    for (const [id, xml] of Object.entries(beforeCharPr)) {
      expect(afterCharPr[id], `charPr ${id}`).toBe(xml)
    }

    const counts = headerCounts(afterHeader)
    expect(counts.fontfacesItemCnt).toBe(counts.fontfaceCount)
    expect(counts.charItemCnt).toBe(counts.charCount)
    for (const face of counts.fontCnt) {
      expect(face.fontCnt, face.lang).toBe(face.fonts)
      expect(face.faces).toContain('맑은 고딕')
    }
    expect(counts.charIds.has(afterTarget!.firstCharPrIDRef)).toBe(true)

    const styled = parseXml(afterHeader)
    const newChar = descendants(styled, 'charPr').find((el) => attr(el, 'id') === afterTarget!.firstCharPrIDRef)
    expect(newChar).toBeTruthy()
    expect(attr(newChar!, 'height')).toBe('1200')
    expect(attr(newChar!, 'textColor').toUpperCase()).toBe('#CC0000')
    expect(childElements(newChar!, 'bold').length).toBeGreaterThan(0)
    expect(childElements(newChar!, 'italic').length).toBeGreaterThan(0)
    expect(childElements(newChar!, 'underline').length).toBeGreaterThan(0)

    const section = parseXml(reloaded.getText('Contents/section0.xml'))
    const targetPara = descendants(section, 'p').find((para) => {
      const texts = descendants(para, 't').filter((t) => ancestor(t, 'p') === para)
      return texts.map((t) => t.textContent ?? '').join('').includes('본 문서는')
    })
    expect(targetPara).toBeTruthy()
    expect(childElements(targetPara!, 'linesegarray').length).toBe(0)
    expect(attr(childElements(targetPara!, 'run')[0], 'charPrIDRef')).toBe(afterTarget!.firstCharPrIDRef)

    await history.undo()
    expect(history.index().paragraphs.find((p) => p.nodeId === target!.nodeId)?.firstCharPrIDRef).toBe(beforeTargetChar)
    await history.redo()
    expect(history.index().paragraphs.find((p) => p.text.includes('본 문서는'))?.firstCharPrIDRef).toBe(afterTarget!.firstCharPrIDRef)
  })

  it('set_text_style can target a table cell paragraph and rejects invalid size/color', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const cell = history.index().cells.find((c) => c.text === '과제명')
    expect(cell).toBeTruthy()
    const cellPara = history.index().paragraphs.find((p) => p.cellNodeId === cell!.nodeId)
    expect(cellPara).toBeTruthy()

    await history.applyTurn([{ type: 'set_text_style', nodeId: cell!.nodeId, bold: true, fontSizePt: 11 }])
    const after = history.index().paragraphs.find((p) => p.cellNodeId === cell!.nodeId)
    expect(after?.firstCharPrIDRef).not.toBe(cellPara!.firstCharPrIDRef)

    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: cellPara!.nodeId, fontSizePt: 0 }])
    ).rejects.toBeInstanceOf(PatchError)
    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: cellPara!.nodeId, textColor: 'red' }])
    ).rejects.toBeInstanceOf(PatchError)
  })

  it('create_table inserts a schema-valid table and round-trips headers, cells, addresses, and ids', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const anchor = history.index().paragraphs.find((p) => !p.inHeaderFooter && !p.tableNodeId && p.text.includes('작성 안내'))
    expect(anchor).toBeTruthy()
    const beforeTables = history.index().tables.length

    const op: PatchOp = {
      type: 'create_table',
      targetNodeId: anchor!.nodeId,
      position: 'after',
      rows: 3,
      cols: 2,
      headers: ['구분', '내용'],
      cells: [
        ['목표', '샘플 구축'],
        ['기간', '2026']
      ]
    }
    const preview = history.preview([op])
    expect(preview[0]?.after).toContain('표 3x2')
    expect(preview[0]?.after).toContain('구분 | 내용')

    await history.applyTurn([op])
    const saved = await saveHwpxPackage(history.current)
    const reloaded = await loadHwpxPackage(saved)
    const after = indexHwpxPackage(reloaded)
    expect(after.tables.length).toBe(beforeTables + 1)
    const table = after.tables[after.tables.length - 1]
    expect(table.rowCnt).toBe(3)
    expect(table.colCnt).toBe(2)
    expect(table.cells).toHaveLength(6)

    const header = reloaded.getText('Contents/header.xml')
    const counts = headerCounts(header)
    const subIds = new Set<string>()
    for (const cell of table.cells) {
      expect(cell.rowAddr).toBeGreaterThanOrEqual(0)
      expect(cell.colAddr).toBeGreaterThanOrEqual(0)
      expect(counts.borderIds.has(cell.borderFillIDRef)).toBe(true)
    }
    expect(table.cells.find((c) => c.rowAddr === 0 && c.colAddr === 0)?.text).toBe('구분')
    expect(table.cells.find((c) => c.rowAddr === 0 && c.colAddr === 1)?.text).toBe('내용')
    expect(table.cells.find((c) => c.rowAddr === 1 && c.colAddr === 0)?.text).toBe('목표')
    expect(table.cells.find((c) => c.rowAddr === 1 && c.colAddr === 1)?.text).toBe('샘플 구축')
    expect(table.cells.find((c) => c.rowAddr === 2 && c.colAddr === 0)?.text).toBe('기간')
    expect(table.cells.find((c) => c.rowAddr === 2 && c.colAddr === 1)?.text).toBe('2026')

    const section = parseXml(reloaded.getText('Contents/section0.xml'))
    const newTbl = descendants(section, 'tbl').at(-1)
    expect(newTbl).toBeTruthy()
    expect(attr(newTbl!, 'rowCnt')).toBe('3')
    expect(attr(newTbl!, 'colCnt')).toBe('2')
    expect(childElements(newTbl!, 'sz').length).toBe(1)
    expect(childElements(newTbl!, 'pos').length).toBe(1)
    expect(childElements(newTbl!, 'outMargin').length).toBe(1)
    expect(childElements(newTbl!, 'inMargin').length).toBe(1)
    for (const sub of descendants(newTbl!, 'subList')) {
      const id = attr(sub, 'id')
      expect(id).toBeTruthy()
      expect(subIds.has(id)).toBe(false)
      subIds.add(id)
    }
    expect(subIds.size).toBe(6)
    for (const tc of descendants(newTbl!, 'tc')) {
      expect(descendants(tc, 'cellAddr').length).toBe(1)
      expect(descendants(tc, 'cellSpan').length).toBe(1)
      expect(descendants(tc, 'cellSz').length).toBe(1)
      expect(descendants(tc, 'cellMargin').length).toBe(1)
      const run = descendants(tc, 'run')[0]
      expect(counts.charIds.has(attr(run, 'charPrIDRef'))).toBe(true)
    }

    await history.undo()
    expect(history.index().tables.length).toBe(beforeTables)
    await history.redo()
    expect(history.index().tables.length).toBe(beforeTables + 1)
  })

  it('create_table rejects invalid rows/cols and accepts anchorNodeId alias', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const anchor = history.index().paragraphs.find((p) => !p.inHeaderFooter && !p.tableNodeId && p.text.includes('작성 안내'))
    await expect(
      history.applyTurn([{ type: 'create_table', targetNodeId: anchor!.nodeId, rows: 0, cols: 2 }])
    ).rejects.toBeInstanceOf(PatchError)
    await history.applyTurn([
      {
        type: 'create_table',
        targetNodeId: '',
        anchorNodeId: anchor!.nodeId,
        rows: 1,
        cols: 2,
        cells: [['A', 'B']]
      }
    ])
    const table = history.index().tables.at(-1)
    expect(table?.rowCnt).toBe(1)
    expect(table?.cells.map((c) => c.text)).toEqual(['A', 'B'])
  })
})

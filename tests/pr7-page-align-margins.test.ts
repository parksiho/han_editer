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

function paraPrXmlById(headerXml: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const match of headerXml.matchAll(/<hh:paraPr\b[^>]*\bid="([^"]+)"[\s\S]*?<\/hh:paraPr>/g)) {
    out[match[1]] = match[0]
  }
  return out
}

function paraPropertyCounts(headerXml: string) {
  const doc = parseXml(headerXml)
  const props = descendants(doc, 'paraProperties')[0]
  return {
    itemCnt: Number(attr(props, 'itemCnt', '0')),
    paraCount: descendants(doc, 'paraPr').length
  }
}

function pageNumOf(sectionXml: string) {
  const doc = parseXml(sectionXml)
  return descendants(doc, 'pageNum')[0] ?? null
}

function marginOf(sectionXml: string) {
  const doc = parseXml(sectionXml)
  const pagePr = descendants(doc, 'pagePr')[0]
  return pagePr ? childElements(pagePr, 'margin')[0] : descendants(doc, 'margin')[0]
}

function paragraphByText(sectionXml: string, text: string) {
  const doc = parseXml(sectionXml)
  return descendants(doc, 'p').find((para) => {
    const texts = descendants(para, 't').filter((t) => ancestor(t, 'p') === para)
    return texts.map((t) => t.textContent ?? '').join('').includes(text)
  })
}

describe('PR7 set_page_number + set_alignment + set_page_margins', () => {
  it('exposes new tools in AI schema, prompt, and local diff preview', async () => {
    const { pkg } = await loadFixture()
    const names = PATCH_TOOLS.map((tool) => tool.name)
    expect(names).toEqual(
      expect.arrayContaining(['set_page_number', 'set_alignment', 'set_page_margins', 'set_text_style', 'create_table'])
    )
    const prompt = buildSystemPrompt(indexHwpxPackage(pkg))
    expect(prompt).toContain('set_page_number')
    expect(prompt).toContain('set_alignment')
    expect(prompt).toContain('set_page_margins')
    expect(prompt).toContain('set_text_style')
    expect(prompt).toContain('create_table')

    expect(localProposalPreview({ type: 'set_page_number', pos: 'BOTTOM_RIGHT', sideChar: '-' }).after).toContain(
      'BOTTOM_RIGHT'
    )
    expect(localProposalPreview({ type: 'set_alignment', nodeId: 'sec0:pord:3', alignment: 'CENTER' }).after).toContain(
      'CENTER'
    )
    expect(localProposalPreview({ type: 'set_page_margins', topMm: 20, leftMm: 15 }).after).toContain('20mm')
  })

  it('set_page_number inserts, updates, and removes page numbers across a save round-trip', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    expect(pageNumOf(history.current.getText('Contents/section0.xml'))).toBeNull()

    const insertPreview = dryRunOps(history.current, [{ type: 'set_page_number' }])
    expect(insertPreview[0]?.after).toContain('BOTTOM_CENTER')
    expect(insertPreview[0]?.after).toContain('DIGIT')

    await history.applyTurn([{ type: 'set_page_number' }])
    let saved = await saveHwpxPackage(history.current)
    let reloaded = await loadHwpxPackage(saved)
    let pageNum = pageNumOf(reloaded.getText('Contents/section0.xml'))
    expect(pageNum).toBeTruthy()
    expect(attr(pageNum!, 'pos')).toBe('BOTTOM_CENTER')
    expect(attr(pageNum!, 'formatType')).toBe('DIGIT')
    expect(attr(pageNum!, 'sideChar')).toBe('')
    expect(ancestor(pageNum!, 'ctrl')).toBeTruthy()

    await history.applyTurn([
      { type: 'set_page_number', pos: 'TOP_RIGHT', formatType: 'DIGIT', sideChar: '-' }
    ])
    saved = await saveHwpxPackage(history.current)
    reloaded = await loadHwpxPackage(saved)
    const section = parseXml(reloaded.getText('Contents/section0.xml'))
    expect(descendants(section, 'pageNum')).toHaveLength(1)
    pageNum = descendants(section, 'pageNum')[0]
    expect(attr(pageNum, 'pos')).toBe('TOP_RIGHT')
    expect(attr(pageNum, 'sideChar')).toBe('-')

    await history.applyTurn([{ type: 'set_page_number', enabled: false }])
    saved = await saveHwpxPackage(history.current)
    reloaded = await loadHwpxPackage(saved)
    const removed = parseXml(reloaded.getText('Contents/section0.xml'))
    expect(descendants(removed, 'pageNum')).toHaveLength(0)
    expect(descendants(removed, 'ctrl').every((ctrl) => childElements(ctrl).length > 0)).toBe(true)

    await history.undo()
    expect(pageNumOf(history.current.getText('Contents/section0.xml'))).toBeTruthy()
    await history.redo()
    expect(pageNumOf(history.current.getText('Contents/section0.xml'))).toBeNull()
  })

  it('set_alignment clones paraPr without mutating others, syncs itemCnt, and drops linesegarray', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const index = history.index()
    const target = index.paragraphs.find((p) => !p.inHeaderFooter && !p.tableNodeId && p.text.includes('본 문서는'))
    const other = index.paragraphs.find((p) => p.nodeId !== target?.nodeId && p.text.includes('작성 안내'))
    expect(target).toBeTruthy()
    expect(other).toBeTruthy()

    const beforeHeader = history.current.getText('Contents/header.xml')
    const beforeParaPr = paraPrXmlById(beforeHeader)
    const beforeOtherParaPr = other!.paraPrIDRef
    const beforeTargetParaPr = target!.paraPrIDRef

    const preview = dryRunOps(history.current, [{ type: 'set_alignment', nodeId: target!.nodeId, alignment: 'CENTER' }])
    expect(preview[0]?.after).toContain('CENTER')

    await history.applyTurn([{ type: 'set_alignment', nodeId: target!.nodeId, alignment: 'CENTER' }])
    const saved = await saveHwpxPackage(history.current)
    const reloaded = await loadHwpxPackage(saved)
    const afterIndex = indexHwpxPackage(reloaded)
    const afterTarget = afterIndex.paragraphs.find((p) => p.text.includes('본 문서는'))
    const afterOther = afterIndex.paragraphs.find((p) => p.text.includes('작성 안내'))
    expect(afterTarget?.paraPrIDRef).toBeTruthy()
    expect(afterTarget?.paraPrIDRef).not.toBe(beforeTargetParaPr)
    expect(afterOther?.paraPrIDRef).toBe(beforeOtherParaPr)

    const afterHeader = reloaded.getText('Contents/header.xml')
    const afterParaPr = paraPrXmlById(afterHeader)
    for (const [id, xml] of Object.entries(beforeParaPr)) {
      expect(afterParaPr[id], `paraPr ${id}`).toBe(xml)
    }
    const counts = paraPropertyCounts(afterHeader)
    expect(counts.itemCnt).toBe(counts.paraCount)

    const styled = parseXml(afterHeader)
    const newParaPr = descendants(styled, 'paraPr').find((el) => attr(el, 'id') === afterTarget!.paraPrIDRef)
    expect(newParaPr).toBeTruthy()
    expect(attr(childElements(newParaPr!, 'align')[0], 'horizontal')).toBe('CENTER')

    const targetPara = paragraphByText(reloaded.getText('Contents/section0.xml'), '본 문서는')
    expect(targetPara).toBeTruthy()
    expect(childElements(targetPara!, 'linesegarray').length).toBe(0)
    expect(attr(targetPara!, 'paraPrIDRef')).toBe(afterTarget!.paraPrIDRef)

    await history.applyTurn([{ type: 'set_alignment', nodeId: afterTarget!.nodeId, alignment: 'CENTER' }])
    const reusedHeader = history.current.getText('Contents/header.xml')
    expect(paraPropertyCounts(reusedHeader).paraCount).toBe(counts.paraCount)

    await history.undo()
    await history.undo()
    expect(history.index().paragraphs.find((p) => p.nodeId === target!.nodeId)?.paraPrIDRef).toBe(beforeTargetParaPr)
    await history.redo()
    expect(history.index().paragraphs.find((p) => p.text.includes('본 문서는'))?.paraPrIDRef).toBe(afterTarget!.paraPrIDRef)
  })

  it('set_alignment updates table/picture horzAlign and wrapping paragraph when treatAsChar=1', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const table = history.index().tables[0]
    expect(table).toBeTruthy()

    await history.applyTurn([{ type: 'set_alignment', nodeId: table.nodeId, alignment: 'RIGHT' }])
    let sectionXml = history.current.getText('Contents/section0.xml')
    let section = parseXml(sectionXml)
    const tbl = descendants(section, 'tbl')[0]
    expect(attr(childElements(tbl, 'pos')[0], 'horzAlign')).toBe('RIGHT')
    expect(attr(childElements(tbl, 'pos')[0], 'treatAsChar')).toBe('1')
    const wrappingTblPara = ancestor(tbl, 'p')
    expect(wrappingTblPara).toBeTruthy()
    const header = parseXml(history.current.getText('Contents/header.xml'))
    const tblParaPr = descendants(header, 'paraPr').find((el) => attr(el, 'id') === attr(wrappingTblPara!, 'paraPrIDRef'))
    expect(attr(childElements(tblParaPr!, 'align')[0], 'horizontal')).toBe('RIGHT')
    expect(childElements(wrappingTblPara!, 'linesegarray').length).toBe(0)

    await history.applyTurn([{ type: 'set_alignment', nodeId: 'sec0:picord:0', alignment: 'CENTER' }])
    sectionXml = history.current.getText('Contents/section0.xml')
    section = parseXml(sectionXml)
    const pic = descendants(section, 'pic')[0]
    expect(pic).toBeTruthy()
    expect(attr(childElements(pic, 'pos')[0], 'horzAlign')).toBe('CENTER')
    expect(attr(childElements(pic, 'pos')[0], 'treatAsChar')).toBe('1')
    const wrappingPicPara = ancestor(pic, 'p')
    const headerAfterPic = parseXml(history.current.getText('Contents/header.xml'))
    const picParaPr = descendants(headerAfterPic, 'paraPr').find(
      (el) => attr(el, 'id') === attr(wrappingPicPara!, 'paraPrIDRef')
    )
    expect(attr(childElements(picParaPr!, 'align')[0], 'horizontal')).toBe('CENTER')

    const cell = history.index().cells.find((c) => c.text === '과제명')
    expect(cell).toBeTruthy()
    await history.applyTurn([{ type: 'set_alignment', nodeId: cell!.nodeId, alignment: 'LEFT' }])
    const cellPara = history.index().paragraphs.find((p) => p.cellNodeId === cell!.nodeId)
    const headerAfterCell = parseXml(history.current.getText('Contents/header.xml'))
    const cellParaPr = descendants(headerAfterCell, 'paraPr').find((el) => attr(el, 'id') === cellPara!.paraPrIDRef)
    expect(attr(childElements(cellParaPr!, 'align')[0], 'horizontal')).toBe('LEFT')

    await expect(
      history.applyTurn([{ type: 'set_alignment', nodeId: table.nodeId, alignment: 'JUSTIFY' as 'LEFT' }])
    ).rejects.toBeInstanceOf(PatchError)
  })

  it('set_page_margins converts mm to HWPUNIT and rejects out-of-range values', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const before = marginOf(history.current.getText('Contents/section0.xml'))
    expect(before).toBeTruthy()
    const beforeGutter = attr(before!, 'gutter')

    const preview = history.preview([{ type: 'set_page_margins', topMm: 20, bottomMm: 15, leftMm: 25, rightMm: 25 }])
    expect(preview[0]?.after).toContain(`top=${Math.round(20 * 283.465)}`)

    await history.applyTurn([
      { type: 'set_page_margins', topMm: 20, bottomMm: 15, leftMm: 25, rightMm: 25, headerMm: 10, footerMm: 12 }
    ])
    const saved = await saveHwpxPackage(history.current)
    const reloaded = await loadHwpxPackage(saved)
    const margin = marginOf(reloaded.getText('Contents/section0.xml'))
    expect(margin).toBeTruthy()
    expect(attr(margin!, 'top')).toBe(String(Math.round(20 * 283.465)))
    expect(attr(margin!, 'bottom')).toBe(String(Math.round(15 * 283.465)))
    expect(attr(margin!, 'left')).toBe(String(Math.round(25 * 283.465)))
    expect(attr(margin!, 'right')).toBe(String(Math.round(25 * 283.465)))
    expect(attr(margin!, 'header')).toBe(String(Math.round(10 * 283.465)))
    expect(attr(margin!, 'footer')).toBe(String(Math.round(12 * 283.465)))
    expect(attr(margin!, 'gutter')).toBe(beforeGutter)

    await history.undo()
    expect(attr(marginOf(history.current.getText('Contents/section0.xml'))!, 'top')).toBe(attr(before!, 'top'))
    await history.redo()
    expect(attr(marginOf(history.current.getText('Contents/section0.xml'))!, 'top')).toBe(String(Math.round(20 * 283.465)))

    await expect(history.applyTurn([{ type: 'set_page_margins', topMm: -1 }])).rejects.toBeInstanceOf(PatchError)
    await expect(history.applyTurn([{ type: 'set_page_margins', leftMm: 100.1 }])).rejects.toBeInstanceOf(PatchError)
    await expect(history.applyTurn([{ type: 'set_page_margins', rightMm: Number.NaN }])).rejects.toBeInstanceOf(PatchError)
  })

  it('set_text_style QA P2 rejects fontSizePt outside 1~200 and non-boolean flags', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const target = history.index().paragraphs.find((p) => !p.inHeaderFooter && !p.tableNodeId && p.text.includes('본 문서는'))
    expect(target).toBeTruthy()

    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, fontSizePt: 0 }])
    ).rejects.toBeInstanceOf(PatchError)
    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, fontSizePt: 201 }])
    ).rejects.toBeInstanceOf(PatchError)
    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, bold: 'true' as unknown as boolean }])
    ).rejects.toBeInstanceOf(PatchError)
    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, italic: 1 as unknown as boolean }])
    ).rejects.toBeInstanceOf(PatchError)
    await expect(
      history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, underline: 'yes' as unknown as boolean }])
    ).rejects.toBeInstanceOf(PatchError)

    await history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, fontSizePt: 1, bold: true }])
    await history.applyTurn([{ type: 'set_text_style', nodeId: target!.nodeId, fontSizePt: 200, italic: false }])
  })
})

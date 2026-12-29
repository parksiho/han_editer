import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { installRhwpRuntimePolyfill } from '../src/shared/rhwp/polyfill'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { attr, childElements, descendants, directRuns, parseXml, serializeXml } from '../src/shared/hwpx/xml'
import { DEFAULT_TAB_ATTRS, readDirectEditParagraph } from '../src/shared/hwpx/direct-edit-text'
import { extractXlsxText } from '../src/shared/refs/xlsx-extract'
import {
  HWP_DIRECT_EDIT_NOTICE,
  STALE_AI_PROPOSAL_NOTICE,
  UNRESOLVED_EDIT_TARGET_NOTICE,
  buildDirectEditOp,
  canDirectEditDocument,
  clientPointToPagePoint,
  fitEditorRect,
  inlineEditKeyAction,
  inspectParagraphEditability,
  isProposalStale,
  paragraphPreservedAfterEdit,
  parseRhwpJson,
  readHwpxSectionXmls,
  resolveDirectEditTarget,
  shouldApplyInlineEdit,
  type LayoutHitSnapshot,
  type RhwpCellInfo,
  type RhwpControl,
  type RhwpHitResult,
  type RhwpPageInfo,
  type RhwpTextRun
} from '../src/shared/hwpx/direct-edit'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadRhwp() {
  installRhwpRuntimePolyfill()
  const init = (await import('@rhwp/core')).default
  const { HwpDocument } = await import('@rhwp/core')
  const wasm = readFileSync(join(process.cwd(), 'node_modules/@rhwp/core/rhwp_bg.wasm'))
  await init({ module_or_path: wasm })
  return HwpDocument
}

async function snapshotAt(bytes: Uint8Array, page: number, x: number, y: number): Promise<LayoutHitSnapshot> {
  const HwpDocument = await loadRhwp()
  const doc = new HwpDocument(bytes)
  try {
    const pageInfo = parseRhwpJson<RhwpPageInfo>(doc.getPageInfo(page), { pageIndex: page, width: 0, height: 0 })
    const hit = parseRhwpJson<RhwpHitResult>(doc.hitTest(page, x, y), {})
    const headerFooter = parseRhwpJson<RhwpHitResult>(doc.hitTestHeaderFooter(page, x, y), { hit: false })
    const headerText = parseRhwpJson<RhwpHitResult>(doc.hitTestInHeaderFooter(page, true, x, y), { hit: false })
    const footerText = parseRhwpJson<RhwpHitResult>(doc.hitTestInHeaderFooter(page, false, x, y), { hit: false })
    const textLayout = parseRhwpJson<{ runs?: RhwpTextRun[] }>(doc.getPageTextLayout(page), { runs: [] })
    const controlLayout = parseRhwpJson<{ controls?: RhwpControl[] }>(doc.getPageControlLayout(page), { controls: [] })
    let cellInfo: RhwpCellInfo | null = null
    let cellParagraphCount: number | null = null
    if (hit.sectionIndex != null && hit.parentParaIndex != null && hit.controlIndex != null && hit.cellIndex != null) {
      cellInfo = parseRhwpJson<RhwpCellInfo | null>(
        doc.getCellInfo(hit.sectionIndex, hit.parentParaIndex, hit.controlIndex, hit.cellIndex),
        null
      )
      cellParagraphCount = doc.getCellParagraphCount(hit.sectionIndex, hit.parentParaIndex, hit.controlIndex, hit.cellIndex)
    }
    return {
      page,
      click: { x, y },
      pageInfo,
      hit,
      headerFooter,
      headerText,
      footerText,
      textRuns: textLayout.runs ?? [],
      controls: controlLayout.controls ?? [],
      cellInfo,
      cellParagraphCount
    }
  } finally {
    doc.free()
  }
}

async function resolveAt(x: number, y: number) {
  const bytes = new Uint8Array(readFileSync(fixturePath))
  const pkg = await loadHwpxPackage(bytes)
  const index = indexHwpxPackage(pkg)
  const sections = await readHwpxSectionXmls(bytes)
  const snapshot = await snapshotAt(bytes, 0, x, y)
  return { resolved: resolveDirectEditTarget(snapshot, sections, index), snapshot, index, pkg, sections }
}

async function zipBytes(files: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(files)) zip.file(name, data)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

describe('PR12 direct document edit', () => {
  it('maps repeated body/table text by structure rather than string match', async () => {
    const title = await resolveAt(160, 138)
    expect(title.resolved.ok).toBe(true)
    if (!title.resolved.ok) return
    expect(title.resolved.target.nodeId).toBe('sec0:pord:0')
    expect(title.resolved.target.text).toContain('샘플 EMS 구축 과제')
    expect(title.resolved.target.cursorRect.w).toBeGreaterThan(500)
    expect(title.resolved.target.cursorRect.h).toBeGreaterThanOrEqual(36)
    expect(title.resolved.target.cursorRect.x + title.resolved.target.cursorRect.w).toBeLessThanOrEqual(title.snapshot.pageInfo.width + 0.1)
    expect(title.resolved.target.cursorRect.y + title.resolved.target.cursorRect.h).toBeLessThanOrEqual(title.snapshot.pageInfo.height + 0.1)

    const tableTitle = await resolveAt(160, 208)
    expect(tableTitle.resolved.ok).toBe(true)
    if (!tableTitle.resolved.ok) return
    expect(tableTitle.resolved.target.nodeId).toBe('sec0:pord:5')
    expect(tableTitle.resolved.target.cellNodeId).toBe('sec0:tblord:0:r0c0')
    expect(tableTitle.resolved.target.nodeId).not.toBe(title.resolved.target.nodeId)
  })

  it('opens empty table cells and refuses unresolved margin clicks', async () => {
    const empty = await resolveAt(250, 232)
    expect(empty.resolved.ok).toBe(true)
    if (!empty.resolved.ok) return
    expect(empty.resolved.target.cellNodeId).toBe('sec0:tblord:0:r1c1')
    expect(empty.resolved.target.text).toBe('')
    expect(empty.resolved.target.cursorRect.w).toBeGreaterThan(200)
    expect(empty.resolved.target.cursorRect.h).toBeGreaterThanOrEqual(24)
    expect(empty.resolved.target.cursorRect.x).toBeGreaterThan(200)

    const margin = await resolveAt(12, 12)
    expect(margin.resolved.ok).toBe(false)
    if (margin.resolved.ok) return
    expect(margin.resolved.reason).toBe(UNRESOLVED_EDIT_TARGET_NOTICE)

    const below = await resolveAt(200, 520)
    expect(below.resolved.ok).toBe(false)
  })

  it('sizes the editor to the target layout and keeps it on the page', () => {
    const paragraph = fitEditorRect({ x: 113.4, y: 132.3, w: 566.9, h: 18 }, { width: 793.7, height: 1122.5 })
    expect(paragraph.w).toBeGreaterThan(500)
    expect(paragraph.h).toBeGreaterThanOrEqual(36)
    const smallCell = fitEditorRect({ x: 700, y: 1080, w: 40, h: 16 }, { width: 793.7, height: 1122.5 })
    expect(smallCell.w).toBeGreaterThanOrEqual(180)
    expect(smallCell.h).toBeGreaterThanOrEqual(36)
    expect(smallCell.x + smallCell.w).toBeLessThanOrEqual(793.7)
    expect(smallCell.y + smallCell.h).toBeLessThanOrEqual(1122.5)
  })

  it('keeps page coordinates stable under zoom and scroll offsets', () => {
    const page = clientPointToPagePoint(150, 220, { left: 40, top: 80, width: 793.7, height: 1122.5 }, 793.7, 1122.5)
    const zoomed = clientPointToPagePoint(40 + 110 * 1.5, 80 + 140 * 1.5, { left: 40, top: 80, width: 793.7 * 1.5, height: 1122.5 * 1.5 }, 793.7, 1122.5)
    const scrolled = clientPointToPagePoint(150, 120, { left: 40, top: -20, width: 793.7, height: 1122.5 }, 793.7, 1122.5)
    expect(page).toEqual({ x: 110, y: 140 })
    expect(zoomed?.x).toBeCloseTo(110, 5)
    expect(zoomed?.y).toBeCloseTo(140, 5)
    expect(scrolled).toEqual({ x: 110, y: 140 })
  })

  it('handles Enter, Shift+Enter, Escape, IME composition, and unchanged drafts', () => {
    expect(inlineEditKeyAction({ key: 'Enter', shiftKey: false })).toBe('apply')
    expect(inlineEditKeyAction({ key: 'Enter', shiftKey: true })).toBe('newline')
    expect(inlineEditKeyAction({ key: 'Escape', shiftKey: false })).toBe('cancel')
    expect(inlineEditKeyAction({ key: 'Enter', shiftKey: false, isComposing: true })).toBe('none')
    expect(inlineEditKeyAction({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe('none')
    expect(shouldApplyInlineEdit('과제명', '과제명')).toBe(false)
    expect(shouldApplyInlineEdit('과제명', '샘플 과제')).toBe(true)
  })

  it('edits only the clicked paragraph in a multi-paragraph cell and preserves pictures/controls', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const section = pkg.getText('Contents/section0.xml')
    const withMulti = section.replace(
      '<hp:t></hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="1" rowAddr="1"/>',
      '<hp:t>첫째 문단</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p><hp:p id="2099" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>둘째 문단</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="1" rowAddr="1"/>'
    )
    expect(withMulti).not.toBe(section)
    pkg.setData('Contents/section0.xml', withMulti)
    const history = new PatchHistory(pkg, bytes)
    const cell = history.index().cells.find((c) => c.nodeId === 'sec0:tblord:0:r1c1')
    expect(cell?.paragraphIds.length).toBe(2)
    const second = cell!.paragraphIds[1]
    await history.applyTurn([buildDirectEditOp(second, '둘째만 수정')])
    const after = history.index()
    expect(after.paragraphs.find((p) => p.nodeId === cell!.paragraphIds[0])?.text).toBe('첫째 문단')
    expect(after.paragraphs.find((p) => p.nodeId === second)?.text).toBe('둘째만 수정')

    const imagePara = history.index().paragraphs.find((p) => p.text.includes('샘플 구성도'))
    expect(imagePara).toBeTruthy()
    const beforeXml = history.current.getText('Contents/section0.xml')
    expect(inspectParagraphEditability(beforeXml, 'Contents/section0.xml', imagePara!.nodeId).ok).toBe(true)
    await history.applyTurn([buildDirectEditOp(imagePara!.nodeId, '수정된 구성도')])
    const afterXml = history.current.getText('Contents/section0.xml')
    expect(paragraphPreservedAfterEdit(beforeXml, afterXml, imagePara!.nodeId)).toBe(true)
    expect(afterXml).toContain('<hp:pic')
    expect(history.index().paragraphs.find((p) => p.nodeId === imagePara!.nodeId)?.text).toBe('수정된 구성도')

    const first = history.index().paragraphs.find((p) => p.nodeId === 'sec0:pord:0')
    const beforeFirst = history.current.getText('Contents/section0.xml')
    await history.applyTurn([buildDirectEditOp(first!.nodeId, '수정된 제목')])
    const afterFirst = history.current.getText('Contents/section0.xml')
    expect(afterFirst).toContain('<hp:secPr')
    expect(afterFirst).toContain('<hp:header')
    expect(paragraphPreservedAfterEdit(beforeFirst, afterFirst, 'sec0:pord:0')).toBe(true)
  })

  it('reuses undo/redo for direct edits and keeps hwpx formatting markers', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, bytes)
    const target = history.index().cells.find((c) => c.nodeId === 'sec0:tblord:0:r1c1')
    expect(target?.paragraphIds[0]).toBeTruthy()
    await history.applyTurn([buildDirectEditOp(target!.paragraphIds[0], '직접 입력 과제명')])
    expect(history.index().cells.find((c) => c.nodeId === target!.nodeId)?.text).toBe('직접 입력 과제명')
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('cellAddr')
    expect(xml).toContain('borderFillIDRef')
    await history.undo()
    expect(history.index().cells.find((c) => c.nodeId === target!.nodeId)?.text).toBe('')
    await history.redo()
    expect(history.index().cells.find((c) => c.nodeId === target!.nodeId)?.text).toBe('직접 입력 과제명')
  })

  it('keeps .hwp read-only and invalidates stale AI proposals by document revision', () => {
    expect(canDirectEditDocument('hwp')).toBe(false)
    expect(canDirectEditDocument('hwpx')).toBe(true)
    expect(HWP_DIRECT_EDIT_NOTICE).toMatch(/읽기 전용/)
    expect(isProposalStale(0, 0)).toBe(false)
    expect(isProposalStale(0, 1)).toBe(true)
    expect(STALE_AI_PROPOSAL_NOTICE).toMatch(/AI 제안/)
  })

  it('round-trips tabs, line breaks, and special spaces inside hp:t for direct edits', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const xml = pkg.getText('Contents/section0.xml')
    const marked = xml.replace(
      '<hp:t>본 문서는 가상 기관의 에너지관리시스템(EMS) 구축 과제 산출 서식 예시입니다. 수행기관은 (주)샘플기업입니다.</hp:t>',
      '<hp:t>앞<hp:tab width="2400" leader="3" type="2"/>가운데<hp:lineBreak/>뒤<hp:nbSpace/><hp:fwSpace/>끝</hp:t>'
    )
    expect(marked).not.toBe(xml)
    pkg.setData('Contents/section0.xml', marked)
    const history = new PatchHistory(pkg, bytes)
    const intro = history.index().paragraphs.find((p) => p.nodeId === 'sec0:pord:3')
    expect(intro).toBeTruthy()
    const readable = inspectParagraphEditability(history.current.getText('Contents/section0.xml'), 'Contents/section0.xml', intro!.nodeId)
    expect(readable.ok).toBe(true)
    if (!readable.ok) return
    expect(readable.text).toBe('앞\t가운데\n뒤\u00A0\u3000끝')

    await history.applyTurn([buildDirectEditOp(intro!.nodeId, '앞\t가운데\n뒤\u00A0\u3000끝!')])
    const afterXml = history.current.getText('Contents/section0.xml')
    expect(afterXml).toContain('<hp:tab width="2400" leader="3" type="2"/>')
    expect(afterXml).toContain('<hp:lineBreak')
    expect(afterXml).toContain('<hp:nbSpace')
    expect(afterXml).toContain('<hp:fwSpace')
    const afterDoc = parseXml(afterXml)
    const afterPara = descendants(afterDoc, 'p')[3]
    const afterRead = readDirectEditParagraph(afterPara)
    expect(afterRead.ok && afterRead.text).toBe('앞\t가운데\n뒤\u00A0\u3000끝!')

    await history.applyTurn([buildDirectEditOp(intro!.nodeId, '앞\t가운데\n뒤\u00A0\u3000끝!\t추가')])
    const withNewTab = history.current.getText('Contents/section0.xml')
    expect(withNewTab).toContain(`<hp:tab width="${DEFAULT_TAB_ATTRS.width}" leader="${DEFAULT_TAB_ATTRS.leader}" type="${DEFAULT_TAB_ATTRS.type}"/>`)
    expect(withNewTab).toContain('<hp:tab width="2400" leader="3" type="2"/>')
  })

  it('refuses direct edit when hp:t contains an unknown inline element', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const xml = pkg.getText('Contents/section0.xml')
    pkg.setData(
      'Contents/section0.xml',
      xml.replace(
        '<hp:t>본 문서는 가상 기관의 에너지관리시스템(EMS) 구축 과제 산출 서식 예시입니다. 수행기관은 (주)샘플기업입니다.</hp:t>',
        '<hp:t>본문<hp:foo/>유지</hp:t>'
      )
    )
    expect(inspectParagraphEditability(pkg.getText('Contents/section0.xml'), 'Contents/section0.xml', 'sec0:pord:3').ok).toBe(false)
  })

  it('preserves untouched run styles on direct edit and still flattens AI update_paragraph', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, bytes)
    const title = history.index().paragraphs.find((p) => p.nodeId === 'sec0:pord:0')
    expect(title).toBeTruthy()
    await history.applyTurn([buildDirectEditOp(title!.nodeId, '샘플 EMS 구축 과제 성과 산출 서식 수정')])
    const directDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const directPara = descendants(directDoc, 'p')[0]
    const directRunsAfter = directRuns(directPara).map((run) => ({
      charPr: attr(run, 'charPrIDRef'),
      text: childElements(run, 't').map((t) => t.textContent ?? '').join('')
    }))
    expect(directRunsAfter.some((run) => run.charPr === '1' && run.text.includes('샘플 EMS 구축 과제'))).toBe(true)
    expect(directRunsAfter.some((run) => run.charPr === '0' && run.text.includes('성과 산출 서식 수정'))).toBe(true)

    await history.undo()
    await history.applyTurn([{ type: 'update_paragraph', nodeId: title!.nodeId, newText: '샘플 EMS 구축 과제 성과 산출 서식 수정' }])
    const aiDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const aiPara = descendants(aiDoc, 'p')[0]
    const firstTextRun = directRuns(aiPara).find((run) => childElements(run, 't').some((t) => (t.textContent ?? '').includes('수정')))
    expect(firstTextRun).toBeTruthy()
    expect(childElements(firstTextRun!, 't').map((t) => t.textContent ?? '').join('')).toContain('샘플 EMS 구축 과제 성과 산출 서식 수정')
  })

  it('applies a direct edit that spans multiple runs without dropping later run styles', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, bytes)
    await history.applyTurn([buildDirectEditOp('sec0:pord:0', '샘플 EMS 한 줄 서식')])
    const doc = parseXml(history.current.getText('Contents/section0.xml'))
    const para = descendants(doc, 'p')[0]
    const runs = directRuns(para).map((run) => ({
      charPr: attr(run, 'charPrIDRef'),
      text: childElements(run, 't').map((t) => t.textContent ?? '').join('')
    }))
    expect(runs.some((run) => run.charPr === '1' && run.text.includes('샘플 EMS'))).toBe(true)
    expect(runs.some((run) => run.charPr === '0' && run.text.includes('서식'))).toBe(true)
    const readable = readDirectEditParagraph(para)
    expect(readable.ok && readable.text).toBe('샘플 EMS 한 줄 서식')
  })

  it('keeps text between controls and footnote order when editing in place', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const xml = pkg.getText('Contents/section0.xml')
    const marked = xml.replace(
      '<hp:run charPrIDRef="0"><hp:t>본 문서는 가상 기관의 에너지관리시스템(EMS) 구축 과제 산출 서식 예시입니다. 수행기관은 (주)샘플기업입니다.</hp:t></hp:run>',
      '<hp:run charPrIDRef="0"><hp:t>앞AAA</hp:t><hp:ctrl><hp:footNote><hp:subList><hp:p id="3901" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>각주본문</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl><hp:t>가운데BBB</hp:t><hp:pic id="8002"></hp:pic><hp:t>뒤CCC</hp:t></hp:run>'
    )
    expect(marked).not.toBe(xml)
    pkg.setData('Contents/section0.xml', marked)
    const history = new PatchHistory(pkg, bytes)
    const target = history.index().paragraphs.find((p) => p.text.includes('앞AAA') && p.text.includes('가운데BBB'))
    expect(target).toBeTruthy()
    await history.applyTurn([buildDirectEditOp(target!.nodeId, '앞AAA가운데수정BBB뒤CCC')])
    const after = history.current.getText('Contents/section0.xml')
    const runXml = after.slice(after.indexOf('앞AAA') - 80, after.indexOf('뒤CCC') + 20)
    expect(runXml.indexOf('앞AAA')).toBeLessThan(runXml.indexOf('<hp:ctrl>'))
    expect(runXml.indexOf('<hp:ctrl>')).toBeLessThan(runXml.indexOf('가운데수정BBB'))
    expect(runXml.indexOf('가운데수정BBB')).toBeLessThan(runXml.indexOf('<hp:pic'))
    expect(runXml.indexOf('<hp:pic')).toBeLessThan(runXml.indexOf('뒤CCC'))
    expect(after).toContain('각주본문')
  })

  it('keeps the later run style when replacing the first character across a run boundary', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, bytes)
    const beforeDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const title = descendants(beforeDoc, 'p')[0]
    const runs = directRuns(title)
    const first = childElements(runs[1], 't').map((t) => t.textContent ?? '').join('')
    const second = childElements(runs[2], 't').map((t) => t.textContent ?? '').join('')
    expect(second.startsWith(' ')).toBe(true)
    await history.applyTurn([buildDirectEditOp('sec0:pord:0', `${first}X${second.slice(1)}`)])
    const afterDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const afterRuns = directRuns(descendants(afterDoc, 'p')[0])
    expect(attr(afterRuns[2], 'charPrIDRef')).toBe('0')
    expect(childElements(afterRuns[2], 't').map((t) => t.textContent ?? '').join('').startsWith('X')).toBe(true)
    expect(childElements(afterRuns[1], 't').map((t) => t.textContent ?? '').join('')).toBe(first)
  })

  it('applies disjoint direct-edit hunks without flattening the unchanged middle run text', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const history = new PatchHistory(pkg, bytes)
    const beforeDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const title = descendants(beforeDoc, 'p')[0]
    const runs = directRuns(title)
    const first = childElements(runs[1], 't').map((t) => t.textContent ?? '').join('')
    const second = childElements(runs[2], 't').map((t) => t.textContent ?? '').join('')
    const next = `${first.replace('샘플', '예시')}${second.replace('서식', '양식')}`
    await history.applyTurn([buildDirectEditOp('sec0:pord:0', next)])
    const afterDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const afterRuns = directRuns(descendants(afterDoc, 'p')[0])
    expect(childElements(afterRuns[1], 't').map((t) => t.textContent ?? '').join('')).toContain('예시 EMS 구축 과제')
    expect(childElements(afterRuns[2], 't').map((t) => t.textContent ?? '').join('')).toContain('양식')
    expect(attr(afterRuns[1], 'charPrIDRef')).toBe('1')
    expect(attr(afterRuns[2], 'charPrIDRef')).toBe('0')
  })

  it('refuses paragraphs that have no editable run', async () => {
    const bytes = readFileSync(fixturePath)
    const pkg = await loadHwpxPackage(bytes)
    const xml = pkg.getText('Contents/section0.xml')
    const doc = parseXml(xml)
    const para = descendants(doc, 'p')[3]
    for (const run of [...para.childNodes].filter((n) => n.nodeName.endsWith('run'))) {
      para.removeChild(run)
    }
    const broken = serializeXml(doc)
    expect(inspectParagraphEditability(broken, 'Contents/section0.xml', 'sec0:pord:3').ok).toBe(false)
  })
})

describe('PR12 empty xlsx cells', () => {
  it('skips style-only empty cells and empty rows while keeping numeric zero', async () => {
    const xlsx = await zipBytes({
      '[Content_Types].xml':
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
      '_rels/.rels':
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': `<?xml version="1.0"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="값" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
      'xl/worksheets/sheet1.xml': `<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" s="1"/>
      <c r="B1"><v>0</v></c>
      <c r="C1" s="2"/>
    </row>
    <row r="2">
      <c r="A2" s="1"/>
      <c r="B2" s="1"/>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>끝</t></is></c>
    </row>
  </sheetData>
</worksheet>`
    })
    const text = await extractXlsxText(xlsx)
    expect(text).toContain('0')
    expect(text).toContain('끝')
    expect(text).not.toMatch(/^\t+$/m)
    const lines = text.split('\n').filter((line) => line && !line.startsWith('##'))
    expect(lines).toEqual(['\t0', '끝'])
  })
})

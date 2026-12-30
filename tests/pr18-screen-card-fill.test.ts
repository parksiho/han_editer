import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import {
  ancestor,
  attr,
  cellDirectParagraphs,
  descendants,
  paragraphDirectText,
  parseXml,
  serializeXml
} from '../src/shared/hwpx/xml'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { buildSystemPrompt } from '../src/shared/ai/prompt'
import { prepareProposalOps } from '../src/shared/ai/proposal-prepare'
import { isWireframeText, replaceWireframeArt, WIREFRAME_PLACEHOLDER } from '../src/shared/ai/wireframe'
import { expandFillText, splitFillLines } from '../src/shared/hwpx/cell-fill'
import { diffText } from '../src/shared/diff/text-diff'
import type { PatchOp } from '../src/shared/types'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

function paraXml(id: string, text: string, paraPr = '0', charPr = '0'): string {
  return `<hp:p id="${id}" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr}"><hp:t>${text}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray></hp:p>`
}

function cellXml(opts: {
  col: number
  row: number
  text?: string
  paragraphs?: string[]
  header?: string
  width: number
  height: number
  paraId: string
}): string {
  const paragraphs = opts.paragraphs ?? [opts.text ?? '']
  const body = paragraphs.map((text, i) => paraXml(String(Number(opts.paraId) + i), text, '0', opts.header === '1' ? '1' : '0')).join('')
  return `<hp:tc name="" header="${opts.header ?? '0'}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList><hp:cellAddr colAddr="${opts.col}" rowAddr="${opts.row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${opts.width}" height="${opts.height}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
}

function screenCardTableXml(): string {
  const rows = [
    `<hp:tr>${cellXml({ col: 0, row: 0, text: '화면 ID', header: '1', width: 8000, height: 1800, paraId: '4101' })}${cellXml({
      col: 1,
      row: 0,
      text: '',
      width: 34520,
      height: 1800,
      paraId: '4102'
    })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 1, text: '화면 구성', header: '1', width: 8000, height: 3600, paraId: '4103' })}${cellXml({
      col: 1,
      row: 1,
      paragraphs: ['&lt;기존화면&gt;', '&lt;변경화면&gt;'],
      width: 34520,
      height: 3600,
      paraId: '4104'
    })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 2, text: '주요 항목 설명', header: '1', width: 8000, height: 2400, paraId: '4106' })}${cellXml({
      col: 1,
      row: 2,
      text: '※ 작성 방법: 항목을 기재하십시오',
      width: 34520,
      height: 2400,
      paraId: '4107'
    })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 3, text: '주요 체크 사항', header: '1', width: 8000, height: 2400, paraId: '4108' })}${cellXml({
      col: 1,
      row: 3,
      text: '※ 작성 방법: 체크 항목을 기재하십시오',
      width: 34520,
      height: 2400,
      paraId: '4109'
    })}</hp:tr>`
  ]
  return `<hp:tbl id="9101" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="4" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="10800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

async function loadScreenCardFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  const xml = pkg.getText('Contents/section0.xml')
  const tablePara = `<hp:p id="4000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${screenCardTableXml()}<hp:t/></hp:run></hp:p>`
  pkg.setData('Contents/section0.xml', xml.replace('</hs:sec>', `${tablePara}</hs:sec>`))
  return { bytes, pkg, history: new PatchHistory(pkg, bytes) }
}

function cellByAddr(history: PatchHistory, tableOrd: number, row: number, col: number) {
  const cell = history.index().cells.find((item) => item.nodeId === `sec0:tblord:${tableOrd}:r${row}c${col}`)
  if (!cell) throw new Error(`missing cell r${row}c${col}`)
  return cell
}

function cellElement(history: PatchHistory, row: number, col: number, tableIndex = 1) {
  const doc = parseXml(history.current.getText('Contents/section0.xml'))
  const tables = descendants(doc, 'tbl')
  const table = tables[tableIndex]
  const cell = descendants(table, 'tc').find((tc) => {
    const addr = descendants(tc, 'cellAddr')[0]
    return addr && attr(addr, 'rowAddr') === String(row) && attr(addr, 'colAddr') === String(col)
  })
  if (!cell) throw new Error('cell element missing')
  return cell
}

describe('PR18 screen design card fill quality', () => {
  it('writes newline lists as separate cell paragraphs and clones first-paragraph styles', async () => {
    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 2, 1)
    const beforeAddr = { row: target.rowAddr, col: target.colAddr, span: `${target.rowSpan}x${target.colSpan}`, border: target.borderFillIDRef }
    const newText = '- 조회 조건을 입력함.\n- 검색 결과를 표시함.'
    const preview = history.preview([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    expect(preview[0]?.after).toBe(newText)
    expect(diffText(preview[0]!.before, preview[0]!.after).some((part) => part.text.includes('\n') || part.type === 'insert')).toBe(true)

    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    const after = cellByAddr(history, 1, 2, 1)
    expect(after.text).toBe(newText)
    expect(after.rowAddr).toBe(beforeAddr.row)
    expect(after.colAddr).toBe(beforeAddr.col)
    expect(`${after.rowSpan}x${after.colSpan}`).toBe(beforeAddr.span)
    expect(after.borderFillIDRef).toBe(beforeAddr.border)

    const cell = cellElement(history, 2, 1)
    const paras = cellDirectParagraphs(cell)
    expect(paras.map((para) => paragraphDirectText(para))).toEqual(['- 조회 조건을 입력함.', '- 검색 결과를 표시함.'])
    expect(paras.every((para) => descendants(para, 'linesegarray').length === 0)).toBe(true)
    const ids = paras.map((para) => attr(para, 'id'))
    expect(new Set(ids).size).toBe(ids.length)
    expect(attr(paras[0], 'paraPrIDRef')).toBe(attr(paras[1], 'paraPrIDRef'))
    expect(attr(descendants(paras[0], 'run')[0], 'charPrIDRef')).toBe(attr(descendants(paras[1], 'run')[0], 'charPrIDRef'))
    expect(history.current.getText('Contents/section0.xml')).not.toContain('※ 작성 방법: 항목을 기재하십시오')

    await history.undo()
    expect(cellByAddr(history, 1, 2, 1).text).toContain('※ 작성 방법: 항목을 기재하십시오')
  })

  it('keeps existing <기존화면>/<변경화면> marker paragraphs when filling the layout cell', async () => {
    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 1, 1)
    expect(target.text).toBe('<기존화면>\n<변경화면>')
    const newText = '- 목록 조회 화면임.\n- 상세 팝업을 추가함.'
    const preview = history.preview([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    expect(preview[0]?.after).toBe('<기존화면>\n- 목록 조회 화면임.\n- 상세 팝업을 추가함.\n<변경화면>')

    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    const cell = cellElement(history, 1, 1)
    expect(cellDirectParagraphs(cell).map((para) => paragraphDirectText(para))).toEqual([
      '<기존화면>',
      '- 목록 조회 화면임.',
      '- 상세 팝업을 추가함.',
      '<변경화면>'
    ])
    expect(cellByAddr(history, 1, 1, 1).borderFillIDRef).toBe(target.borderFillIDRef)
  })

  it('keeps marker lines when newText already includes them', async () => {
    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 1, 1)
    const newText = '<기존화면>\n- 기존 목록임.\n<변경화면>\n- 필터를 추가함.'
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    expect(cellDirectParagraphs(cellElement(history, 1, 1)).map((para) => paragraphDirectText(para))).toEqual([
      '<기존화면>',
      '- 기존 목록임.',
      '<변경화면>',
      '- 필터를 추가함.'
    ])
  })

  it('still clears leftover non-marker paragraphs on a single-line fill', async () => {
    const { pkg, bytes } = await loadScreenCardFixture()
    const doc = parseXml(pkg.getText('Contents/section0.xml'))
    const table = descendants(doc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
    const cell = descendants(table!, 'tc').find((tc) => {
      const addr = descendants(tc, 'cellAddr')[0]
      return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === '0' && attr(addr, 'colAddr') === '1'
    })
    const extra = parseXml(
      `<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">${paraXml('4199', '잔여 텍스트')}</root>`
    )
    descendants(cell!, 'subList')[0].appendChild(descendants(extra, 'p')[0])
    pkg.setData('Contents/section0.xml', serializeXml(doc))
    const history = new PatchHistory(pkg, bytes)
    const target = cellByAddr(history, 1, 0, 1)
    expect(target.text).toContain('잔여 텍스트')
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText: 'SCR-SAMP-001' }])
    expect(cellByAddr(history, 1, 0, 1).text).toBe('SCR-SAMP-001')
    expect(history.current.getText('Contents/section0.xml')).not.toContain('잔여 텍스트')
  })

  it('replaces box-drawing wireframes and leaves ordinary sentences or table separators alone', () => {
    const art = ['┌──────────┐', '│ 조회 화면 │', '└──────────┘'].join('\n')
    expect(isWireframeText(art)).toBe(true)
    expect(replaceWireframeArt(`화면 구성은 다음과 같음.\n${art}\n버튼은 우측.`)).toBe(
      `화면 구성은 다음과 같음.\n${WIREFRAME_PLACEHOLDER}\n버튼은 우측.`
    )
    expect(isWireframeText('구간 A─B 사이 값')).toBe(false)
    expect(replaceWireframeArt('구간 A─B 사이 값')).toBe('구간 A─B 사이 값')
    expect(isWireframeText('이름 | 값\n---|---\n샘플 | 1')).toBe(false)
    expect(replaceWireframeArt('이름 | 값\n---|---\n샘플 | 1')).toBe('이름 | 값\n---|---\n샘플 | 1')
    expect(isWireframeText('────────')).toBe(false)
    expect(replaceWireframeArt('────────')).toBe('────────')
    expect(isWireframeText('이름 | 값\n샘플 | 1\n다른 | 2')).toBe(false)
    expect(replaceWireframeArt('이름 | 값\n샘플 | 1\n다른 | 2')).toBe('이름 | 값\n샘플 | 1\n다른 | 2')
  })

  it('sanitizes wireframe proposals before preview and apply', async () => {
    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 1, 1)
    const op: PatchOp = {
      type: 'fill_table_cell',
      nodeId: target.nodeId,
      newText: '┌────┐\n│화면│\n└────┘'
    }
    const preview = history.preview([op])
    expect(preview[0]?.after).toContain(WIREFRAME_PLACEHOLDER)
    expect(preview[0]?.after).not.toContain('┌')
    await history.applyTurn([op])
    expect(cellByAddr(history, 1, 1, 1).text).toContain(WIREFRAME_PLACEHOLDER)
    expect(cellByAddr(history, 1, 1, 1).text).not.toContain('┌')
    expect(cellByAddr(history, 1, 1, 1).text).toContain('<기존화면>')
  })

  it('lists guide targets in the prompt and auto-adds drop_guides to form-fill proposals', async () => {
    const { history } = await loadScreenCardFixture()
    const index = indexHwpxPackage(history.current)
    const prompt = buildSystemPrompt(index, index.formSlots)
    expect(prompt).toContain('drop_guides')
    expect(prompt).toContain('안내문 대상:')
    expect(prompt).toContain('※ 작성 방법: 항목을 기재하십시오')
    expect(prompt).toContain('<기존화면>')
    expect(prompt).toContain('상자 선 문자')
    expect(prompt).toContain('[확인 필요: 와이어프레임]')

    const fill: PatchOp = { type: 'fill_table_cell', nodeId: cellByAddr(history, 1, 2, 1).nodeId, newText: '- 항목을 설명함.' }
    const prepared = prepareProposalOps([fill], index)
    expect(prepared.map((op) => op.type)).toEqual(['fill_table_cell', 'drop_guides'])
    expect(prepared[1]).toEqual({ type: 'drop_guides', mode: 'auto' })
    expect(prepareProposalOps([fill, { type: 'drop_guides', mode: 'auto' }], index)).toHaveLength(2)

    await history.applyTurn(prepared)
    expect(cellByAddr(history, 1, 2, 1).text).toBe('- 항목을 설명함.')
    expect(cellByAddr(history, 1, 3, 1).text).toBe('')
    expect(history.current.getText('Contents/section0.xml')).not.toContain('※ 작성 방법')
    expect(cellByAddr(history, 1, 1, 1).text).toContain('<기존화면>')
  })

  it('splits glued markers and list items so preview matches applied paragraphs', async () => {
    const { history } = await loadScreenCardFixture()
    const layout = cellByAddr(history, 1, 1, 1)
    const items = cellByAddr(history, 1, 2, 1)
    const layoutText = '<기존화면>[확인 필요: 기존 화면 구성]<변경화면>\n- 사용자 ID 입력란\n- 비밀번호 입력란'
    const itemText = '- 로그인 여부를 확인함\n- 비밀번호 규칙을 적용함'
    const layoutPreview = history.preview([{ type: 'fill_table_cell', nodeId: layout.nodeId, newText: layoutText }])
    const itemPreview = history.preview([{ type: 'fill_table_cell', nodeId: items.nodeId, newText: itemText }])
    expect(layoutPreview[0]?.after).toBe('<기존화면>\n[확인 필요: 기존 화면 구성]\n<변경화면>\n- 사용자 ID 입력란\n- 비밀번호 입력란')
    expect(itemPreview[0]?.after).toBe('- 로그인 여부를 확인함\n- 비밀번호 규칙을 적용함')

    await history.applyTurn([
      { type: 'fill_table_cell', nodeId: layout.nodeId, newText: layoutText },
      { type: 'fill_table_cell', nodeId: items.nodeId, newText: itemText }
    ])
    expect(cellDirectParagraphs(cellElement(history, 1, 1)).map((para) => paragraphDirectText(para))).toEqual([
      '<기존화면>',
      '[확인 필요: 기존 화면 구성]',
      '<변경화면>',
      '- 사용자 ID 입력란',
      '- 비밀번호 입력란'
    ])
    expect(cellDirectParagraphs(cellElement(history, 2, 1)).map((para) => paragraphDirectText(para))).toEqual([
      '- 로그인 여부를 확인함',
      '- 비밀번호 규칙을 적용함'
    ])
    expect(cellByAddr(history, 1, 1, 1).text).toBe(layoutPreview[0]?.after)
    expect(cellByAddr(history, 1, 2, 1).text).toBe(itemPreview[0]?.after)
  })

  it('replaces red guide character style with black body style on filled paragraphs', async () => {
    const { pkg, bytes } = await loadScreenCardFixture()
    pkg.setData(
      'Contents/header.xml',
      pkg.getText('Contents/header.xml').replace(
        '</hh:charProperties>',
        '<hh:charPr id="8" height="1000" textColor="#FF0000" shadeColor="none"><hh:fontRef hangul="1" latin="1" hanja="1" japanese="1" other="1" symbol="1" user="1"/></hh:charPr></hh:charProperties>'
      )
    )
    const doc = parseXml(pkg.getText('Contents/section0.xml'))
    const table = descendants(doc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
    const cell = descendants(table!, 'tc').find((tc) => {
      const addr = descendants(tc, 'cellAddr')[0]
      return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === '2' && attr(addr, 'colAddr') === '1'
    })
    descendants(cell!, 'run')[0].setAttribute('charPrIDRef', '8')
    pkg.setData('Contents/section0.xml', serializeXml(doc))
    const history = new PatchHistory(pkg, bytes)
    const target = cellByAddr(history, 1, 2, 1)
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText: '- 조회 조건을 입력함\n- 검색 결과를 표시함' }])
    const paras = cellDirectParagraphs(cellElement(history, 2, 1))
    expect(paras.map((para) => paragraphDirectText(para))).toEqual(['- 조회 조건을 입력함', '- 검색 결과를 표시함'])
    expect(paras.every((para) => attr(descendants(para, 'run')[0], 'charPrIDRef') === '0')).toBe(true)
  })

  it('keeps vertical-table cell address and border when filling a long overflow-prone cell', async () => {
    const { pkg, bytes } = await loadScreenCardFixture()
    const history = new PatchHistory(pkg, bytes)
    const target = cellByAddr(history, 1, 3, 1)
    const before = { row: target.rowAddr, col: target.colAddr, span: `${target.rowSpan}x${target.colSpan}`, border: target.borderFillIDRef }
    const longText = Array.from({ length: 24 }, (_, i) => `- 긴 점검 항목 ${i + 1} 사업장 상태를 확인함`).join('\n')
    const preview = history.preview([{ type: 'fill_table_cell', nodeId: target.nodeId, newText: longText }])
    expect(preview[0]?.after.split('\n')).toHaveLength(24)
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText: longText }])
    const after = cellByAddr(history, 1, 3, 1)
    expect(after.rowAddr).toBe(before.row)
    expect(after.colAddr).toBe(before.col)
    expect(`${after.rowSpan}x${after.colSpan}`).toBe(before.span)
    expect(after.borderFillIDRef).toBe(before.border)
    const paras = cellDirectParagraphs(cellElement(history, 3, 1))
    expect(paras).toHaveLength(24)
    expect(paras.every((para) => descendants(para, 'linesegarray').length === 0)).toBe(true)
    expect(after.text).toBe(preview[0]?.after)
  })

  it('assigns unique paragraph ids when filling 3 or more lines, including 6 lines', async () => {
    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 2, 1)
    const newText = ['- 첫째 항목임', '- 둘째 항목임', '- 셋째 항목임', '- 넷째 항목임', '- 다섯째 항목임', '- 여섯째 항목임'].join('\n')
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText }])
    const filledIds = cellDirectParagraphs(cellElement(history, 2, 1)).map((para) => attr(para, 'id'))
    expect(filledIds).toHaveLength(6)
    expect(new Set(filledIds).size).toBe(6)
    const doc = parseXml(history.current.getText('Contents/section0.xml'))
    const allIds = descendants(doc, 'p').map((para) => attr(para, 'id')).filter(Boolean)
    expect(new Set(allIds).size).toBe(allIds.length)
  })

  it('keeps intentional emphasis and mixed colors unless the whole cell was guide text', async () => {
    const { pkg, bytes } = await loadScreenCardFixture()
    pkg.setData(
      'Contents/header.xml',
      pkg
        .getText('Contents/header.xml')
        .replace(
          '</hh:charProperties>',
          '<hh:charPr id="8" height="1000" textColor="#FF0000" shadeColor="none"><hh:bold/><hh:fontRef hangul="1" latin="1" hanja="1" japanese="1" other="1" symbol="1" user="1"/></hh:charPr><hh:charPr id="9" height="1000" textColor="#0000FF" shadeColor="none"><hh:fontRef hangul="1" latin="1" hanja="1" japanese="1" other="1" symbol="1" user="1"/></hh:charPr></hh:charProperties>'
        )
    )
    const doc = parseXml(pkg.getText('Contents/section0.xml'))
    const table = descendants(doc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
    const mixed = descendants(table!, 'tc').find((tc) => {
      const addr = descendants(tc, 'cellAddr')[0]
      return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === '0' && attr(addr, 'colAddr') === '1'
    })
    descendants(mixed!, 't')[0].textContent = '기존 파란 값'
    descendants(mixed!, 'run')[0].setAttribute('charPrIDRef', '9')
    pkg.setData('Contents/section0.xml', serializeXml(doc))
    const history = new PatchHistory(pkg, bytes)
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: cellByAddr(history, 1, 0, 1).nodeId, newText: '수정한 파란 값' }])
    expect(attr(descendants(cellElement(history, 0, 1), 'run')[0], 'charPrIDRef')).toBe('9')

    const guideDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const guideTable = descendants(guideDoc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
    const guideCell = descendants(guideTable!, 'tc').find((tc) => {
      const addr = descendants(tc, 'cellAddr')[0]
      return ancestor(tc, 'tbl') === guideTable && addr && attr(addr, 'rowAddr') === '2' && attr(addr, 'colAddr') === '1'
    })
    descendants(guideCell!, 'run')[0].setAttribute('charPrIDRef', '8')
    history.current.setData('Contents/section0.xml', serializeXml(guideDoc))
    const refreshed = new PatchHistory(history.current, bytes)
    await refreshed.applyTurn([{ type: 'fill_table_cell', nodeId: cellByAddr(refreshed, 1, 2, 1).nodeId, newText: '강조 유지 본문' }])
    expect(attr(descendants(cellElement(refreshed, 2, 1), 'run')[0], 'charPrIDRef')).toBe('8')
  })

  it('splits only leading list markers and designated layout markers', () => {
    expect(splitFillLines('2026-12-30 - 2027-01-05')).toEqual(['2026-12-30 - 2027-01-05'])
    expect(splitFillLines('10 - 20')).toEqual(['10 - 20'])
    expect(splitFillLines('a < b > c')).toEqual(['a < b > c'])
    expect(splitFillLines('  - 앞 공백 항목\n  둘째 줄')).toEqual(['- 앞 공백 항목', '둘째 줄'])
    expect(expandFillText('<기존화면>내용<변경화면>')).toBe('<기존화면>\n내용\n<변경화면>')
    expect(splitFillLines('- 첫째\n- 둘째\n- 셋째')).toEqual(['- 첫째', '- 둘째', '- 셋째'])
  })
})

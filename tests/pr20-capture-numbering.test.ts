import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMarkerJson } from '../src/shared/capture/marker-schema'
import { matchMarkersToDescription, parseNumberedDescriptionLines } from '../src/shared/capture/description-check'
import { layoutStepLabels, planCaptureCellLayout } from '../src/shared/capture/cell-layout'
import { createSolidPng, decodePng, renderNumberedPng } from '../src/shared/capture/png-markers'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { ancestor, attr, cellDirectParagraphs, descendants, paragraphDirectText, parseXml } from '../src/shared/hwpx/xml'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function paraXml(id: string, text: string): string {
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`
}

function cellXml(opts: { col: number; row: number; text?: string; paragraphs?: string[]; header?: string; width: number; height: number; paraId: string }): string {
  const paragraphs = opts.paragraphs ?? [opts.text ?? '']
  const body = paragraphs.map((text, i) => paraXml(String(Number(opts.paraId) + i), text)).join('')
  return `<hp:tc name="" header="${opts.header ?? '0'}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList><hp:cellAddr colAddr="${opts.col}" rowAddr="${opts.row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${opts.width}" height="${opts.height}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
}

function screenCardTableXml(): string {
  const rows = [
    `<hp:tr>${cellXml({ col: 0, row: 0, text: '화면 ID', header: '1', width: 8000, height: 1800, paraId: '4101' })}${cellXml({ col: 1, row: 0, text: '', width: 34520, height: 1800, paraId: '4102' })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 1, text: '화면 구성', header: '1', width: 8000, height: 3600, paraId: '4103' })}${cellXml({ col: 1, row: 1, paragraphs: ['&lt;기존화면&gt;', '&lt;변경화면&gt;'], width: 34520, height: 3600, paraId: '4104' })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 2, text: '주요 항목 설명', header: '1', width: 8000, height: 2400, paraId: '4106' })}${cellXml({ col: 1, row: 2, text: '', width: 34520, height: 2400, paraId: '4107' })}</hp:tr>`
  ]
  return `<hp:tbl id="9101" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="3" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="10800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

async function loadScreenCardFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  const xml = pkg.getText('Contents/section0.xml')
  const tablePara = `<hp:p id="4000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${screenCardTableXml()}<hp:t/></hp:run></hp:p>`
  pkg.setData('Contents/section0.xml', xml.replace('</hs:sec>', `${tablePara}</hs:sec>`))
  return { history: new PatchHistory(pkg, bytes) }
}

function cellByAddr(history: PatchHistory, tableOrd: number, row: number, col: number) {
  const cell = history.index().cells.find((item) => item.nodeId === `sec0:tblord:${tableOrd}:r${row}c${col}`)
  if (!cell) throw new Error(`missing cell r${row}c${col}`)
  return cell
}

function cellElement(history: PatchHistory, row: number, col: number, tableIndex = 1) {
  const doc = parseXml(history.current.getText('Contents/section0.xml'))
  const table = descendants(doc, 'tbl')[tableIndex]
  const cell = descendants(table, 'tc').find((tc) => {
    const addr = descendants(tc, 'cellAddr')[0]
    return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === String(row) && attr(addr, 'colAddr') === String(col)
  })
  if (!cell) throw new Error('cell element missing')
  return cell
}

describe('capture numbering markers and layout', () => {
  it('accepts schema-valid marker JSON and rejects HTML, bad coordinates, and gaps', () => {
    const ok = parseMarkerJson('{"markers":[{"number":1,"x":0.2,"y":0.3,"name":"아이디"},{"number":2,"x":0.4,"y":0.5,"name":"로그인"}]}')
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.markers.map((marker) => marker.n)).toEqual([1, 2])

    expect(parseMarkerJson('<script>alert(1)</script>{"markers":[]}').ok).toBe(false)
    expect(parseMarkerJson('{"markers":[{"number":1,"x":1.2,"y":0.3,"name":"아이디"}]}').ok).toBe(false)
    expect(parseMarkerJson('{"markers":[{"number":1,"x":0.2,"y":-0.1,"name":"아이디"}]}').ok).toBe(false)
    expect(parseMarkerJson('{"markers":[{"number":1,"x":0.2,"y":0.3,"name":"아이디"},{"number":3,"x":0.4,"y":0.5,"name":"로그인"}]}').ok).toBe(false)
    expect(parseMarkerJson('{"markers":[{"number":1,"x":0.2,"y":0.3,"name":"<b>아이디</b>"}]}').ok).toBe(false)
    expect(parseMarkerJson('not-json').ok).toBe(false)
  })

  it('draws numbered markers onto a new PNG and leaves the original bytes unchanged', () => {
    const original = createSolidPng(80, 60, [12, 34, 56, 255])
    const before = Buffer.from(original)
    const numbered = renderNumberedPng(original, [
      { n: 1, x: 0.25, y: 0.4, name: '아이디' },
      { n: 2, x: 0.7, y: 0.6, name: '로그인' }
    ])
    expect(sha256(original)).toBe(sha256(before))
    expect(original.equals(before)).toBe(true)
    expect(numbered.equals(original)).toBe(false)
    const decoded = decodePng(numbered)
    expect(decoded.width).toBe(80)
    expect(decoded.height).toBe(60)
    const cx = Math.round(0.25 * 79)
    const cy = Math.round(0.4 * 59)
    const i = (cy * decoded.width + cx) * 4
    expect(decoded.data[i]).toBeGreaterThan(180)
    expect(decoded.data[i + 1]).toBeLessThan(80)
  })

  it('checks numbered description lines against marker count and order', () => {
    const markers = [
      { n: 1, x: 0.2, y: 0.2, name: '아이디' },
      { n: 2, x: 0.3, y: 0.3, name: '비밀번호' }
    ]
    const matched = matchMarkersToDescription(markers, '① 아이디(필수 입력): 등록된 사용자 ID를 입력함\n② 비밀번호(필수 입력): 최소 8자 이상')
    expect(matched.ok).toBe(true)
    expect(parseNumberedDescriptionLines('① 아이디\n② 비밀번호').map((line) => line.n)).toEqual([1, 2])

    const countMismatch = matchMarkersToDescription(markers, '① 아이디(필수 입력): 등록된 사용자 ID를 입력함')
    expect(countMismatch.ok).toBe(false)
    expect(countMismatch.issues.some((issue) => issue.includes('개수') || issue.includes('다릅니다'))).toBe(true)

    const orderMismatch = matchMarkersToDescription(markers, '② 비밀번호\n① 아이디')
    expect(orderMismatch.ok).toBe(false)
    expect(orderMismatch.issues.some((issue) => issue.includes('순서'))).toBe(true)
  })

  it('plans <기존화면>, capture image, then <변경화면> and inserts that order into the layout cell', async () => {
    expect(layoutStepLabels(planCaptureCellLayout(['<기존화면>', '<변경화면>']))).toEqual(['<기존화면>', '[이미지]', '<변경화면>'])
    expect(layoutStepLabels(planCaptureCellLayout(['<기존화면>', '- 기존 목록임.', '<변경화면>', '- 필터를 추가함.']))).toEqual([
      '<기존화면>',
      '[이미지]',
      '- 기존 목록임.',
      '<변경화면>',
      '- 필터를 추가함.'
    ])

    const { history } = await loadScreenCardFixture()
    const target = cellByAddr(history, 1, 1, 1)
    const png = createSolidPng(64, 40)
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target.nodeId,
        imageDataBase64: png.toString('base64'),
        mimeType: 'image/png',
        widthMm: 40,
        heightMm: 24
      }
    ])
    const paras = cellDirectParagraphs(cellElement(history, 1, 1))
    const texts = paras.map((para) => paragraphDirectText(para))
    const pics = paras.map((para) => descendants(para, 'pic').length > 0)
    expect(texts[0]).toBe('<기존화면>')
    expect(pics[1]).toBe(true)
    expect(texts[2]).toBe('<변경화면>')
    const ids = paras.map((para) => attr(para, 'id'))
    expect(new Set(ids).size).toBe(ids.length)

    await history.applyTurn([
      {
        type: 'fill_table_cell',
        nodeId: target.nodeId,
        newText: '<기존화면>\n- 기존 목록임.\n<변경화면>\n- 필터를 추가함.'
      }
    ])
    const filled = cellDirectParagraphs(cellElement(history, 1, 1))
    expect(paragraphDirectText(filled[0])).toBe('<기존화면>')
    expect(descendants(filled[1], 'pic').length).toBeGreaterThan(0)
    expect(filled.map((para) => paragraphDirectText(para)).filter(Boolean)).toEqual([
      '<기존화면>',
      '- 기존 목록임.',
      '<변경화면>',
      '- 필터를 추가함.'
    ])
  })
})

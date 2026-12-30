import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWireframeJson, validateWireframeDocument, wireframeDescriptionMarkers } from '../src/shared/wireframe/schema'
import { sampleWireframeDocument, SAMPLE_WIREFRAME_DESCRIPTION } from '../src/shared/wireframe/sample'
import { renderWireframeSvg } from '../src/shared/wireframe/svg'
import { matchMarkersToDescription } from '../src/shared/capture/description-check'
import { createSolidPng } from '../src/shared/capture/png-markers'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { ancestor, attr, cellDirectParagraphs, descendants, paragraphDirectText, parseXml } from '../src/shared/hwpx/xml'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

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
    `<hp:tr>${cellXml({ col: 0, row: 2, text: '주요 항목 설명', header: '1', width: 8000, height: 2400, paraId: '4106' })}${cellXml({ col: 1, row: 2, paragraphs: SAMPLE_WIREFRAME_DESCRIPTION.split('\n').map((line) => line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')), width: 34520, height: 2400, paraId: '4107' })}</hp:tr>`
  ]
  return `<hp:tbl id="9101" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="3" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="10800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

async function loadScreenCardFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  const xml = pkg.getText('Contents/section0.xml')
  pkg.setData('Contents/section0.xml', xml.replace('</hs:sec>', `<hp:p id="4000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${screenCardTableXml()}<hp:t/></hp:run></hp:p></hs:sec>`))
  return new PatchHistory(pkg, bytes)
}

function layoutCell(history: PatchHistory) {
  const doc = parseXml(history.current.getText('Contents/section0.xml'))
  const table = descendants(doc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
  const cell = descendants(table!, 'tc').find((tc) => {
    const addr = descendants(tc, 'cellAddr')[0]
    return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '1'
  })
  if (!cell) throw new Error('layout cell missing')
  return cell
}

function layoutTarget(history: PatchHistory): string {
  const cell = history.index().cells.find((item) => item.rowAddr === 1 && item.colAddr === 1 && item.text.includes('기존화면'))
  if (!cell) throw new Error('missing layout cell id')
  return cell.nodeId
}

function wireframeOp(history: PatchHistory, png: Buffer, role: 'existing' | 'changed') {
  return {
    type: 'insert_image' as const,
    targetNodeId: layoutTarget(history),
    imageDataBase64: png.toString('base64'),
    mimeType: 'image/png',
    widthMm: 80,
    heightMm: 50,
    wireframe: role
  }
}

function layoutOrder(history: PatchHistory): string[] {
  return cellDirectParagraphs(layoutCell(history)).map((para) => {
    const pics = descendants(para, 'pic').filter((pic) => ancestor(pic, 'p') === para)
    if (pics.length === 0) return paragraphDirectText(para)
    const comment = pics.map((pic) => descendants(pic, 'shapeComment')[0]?.textContent ?? '').join(' ')
    if (comment.includes('wireframe-existing')) return '[기존그림]'
    if (comment.includes('wireframe-changed')) return '[변경그림]'
    return '[그림]'
  })
}

describe('wireframe schema, svg, and insert', () => {
  it('accepts a valid dashboard layout and rejects unknown parts, HTML labels, and out-of-range grids', () => {
    const sample = sampleWireframeDocument()
    expect(validateWireframeDocument(sample).ok).toBe(true)

    const unknown = structuredClone(sample)
    ;(unknown.changed.cards[0] as { type: string }).type = 'pie'
    expect(validateWireframeDocument(unknown).ok).toBe(false)

    const html = structuredClone(sample)
    html.changed.cards[0].title = '<script>alert(1)</script>'
    expect(validateWireframeDocument(html).ok).toBe(false)
    expect(parseWireframeJson('{"existing":{},"changed":{},"html":"<b>x</b>"}').ok).toBe(false)
    expect(parseWireframeJson('<svg onload="alert(1)"></svg>{"existing":{}}').ok).toBe(false)

    const overflow = structuredClone(sample)
    overflow.changed.cards[0].col = 6
    expect(validateWireframeDocument(overflow).ok).toBe(false)

    const spanOverflow = structuredClone(sample)
    spanOverflow.existing.cards[0].colSpan = 4
    expect(validateWireframeDocument(spanOverflow).ok).toBe(false)
  })

  it('renders grayscale SVG without scripts and keeps numeric values as dashes', () => {
    const sample = sampleWireframeDocument()
    const svg = renderWireframeSvg(sample.changed)
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).not.toMatch(/<\s*script\b/i)
    expect(svg).not.toMatch(/\son[a-z]+\s*=/i)
    expect(svg).toContain('>-</text>')
    expect(svg).toContain('현재 총부하')
    expect(svg).toContain('>1</text>')
    expect(svg).toContain('#111')
    expect(svg).not.toMatch(/fill="#(?!([0-9a-fA-F]{3}|[0-9a-fA-F]{6}))/)
    const fills = [...svg.matchAll(/fill="#([0-9a-fA-F]{3,6})"/g)].map((match) => match[1].toLowerCase())
    for (const fill of fills) {
      const hex = fill.length === 3 ? fill.split('').map((ch) => ch + ch).join('') : fill
      expect(hex.slice(0, 2)).toBe(hex.slice(2, 4))
      expect(hex.slice(2, 4)).toBe(hex.slice(4, 6))
    }
  })

  it('places existing and changed wireframes in order and replaces them on reinsert', async () => {
    const history = await loadScreenCardFixture()
    const firstExisting = createSolidPng(32, 20, [30, 30, 30, 255])
    const firstChanged = createSolidPng(32, 20, [80, 80, 80, 255])
    const secondExisting = createSolidPng(32, 20, [10, 10, 10, 255])
    const secondChanged = createSolidPng(32, 20, [200, 200, 200, 255])

    await history.applyTurn([wireframeOp(history, firstExisting, 'existing'), wireframeOp(history, firstChanged, 'changed')])
    expect(layoutOrder(history)).toEqual(['<기존화면>', '[기존그림]', '<변경화면>', '[변경그림]'])
    expect(history.current.getText('Contents/section0.xml')).toContain('han-editer:wireframe-existing')
    expect(history.current.getText('Contents/section0.xml')).toContain('han-editer:wireframe-changed')

    const beforeNames = history.current.listNames()
    await history.applyTurn([wireframeOp(history, secondExisting, 'existing'), wireframeOp(history, secondChanged, 'changed')])
    expect(layoutOrder(history)).toEqual(['<기존화면>', '[기존그림]', '<변경화면>', '[변경그림]'])
    expect(descendants(layoutCell(history), 'pic')).toHaveLength(2)
    const added = history.current.listNames().filter((name) => /^BinData\/image\d+\./i.test(name) && !beforeNames.includes(name))
    expect(added.length).toBeGreaterThan(0)
    expect(history.current.getText('Contents/section0.xml').match(/han-editer:wireframe-existing/g)).toHaveLength(1)
    expect(history.current.getText('Contents/section0.xml').match(/han-editer:wireframe-changed/g)).toHaveLength(1)
  })

  it('does not delete wireframe pictures when a normal image is inserted', async () => {
    const history = await loadScreenCardFixture()
    await history.applyTurn([
      wireframeOp(history, createSolidPng(24, 16, [40, 40, 40, 255]), 'existing'),
      wireframeOp(history, createSolidPng(24, 16, [90, 90, 90, 255]), 'changed')
    ])
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: layoutTarget(history),
        imageDataBase64: createSolidPng(24, 16, [120, 120, 120, 255]).toString('base64'),
        mimeType: 'image/png',
        caption: 'plain.png'
      }
    ])
    expect(descendants(layoutCell(history), 'pic')).toHaveLength(3)
    expect(history.current.getText('Contents/section0.xml')).toContain('han-editer:wireframe-existing')
    expect(history.current.getText('Contents/section0.xml')).toContain('han-editer:wireframe-changed')
  })

  it('reuses the numbered-description check for wireframe numbers', () => {
    const markers = wireframeDescriptionMarkers(sampleWireframeDocument())
    expect(markers.map((marker) => marker.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(matchMarkersToDescription(markers, SAMPLE_WIREFRAME_DESCRIPTION).ok).toBe(true)
    const mismatch = matchMarkersToDescription(markers, '① 요약 지표\n② 동별 현황')
    expect(mismatch.ok).toBe(false)
    expect(mismatch.issues.some((issue) => issue.includes('다릅니다') || issue.includes('개수'))).toBe(true)
  })

  it('preserves shapeComment line breaks when replacing a numbered capture', async () => {
    const history = await loadScreenCardFixture()
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: layoutTarget(history),
        imageDataBase64: createSolidPng(20, 12, [1, 2, 3, 255]).toString('base64'),
        mimeType: 'image/png',
        numberedCapture: true
      }
    ])
    const xml = history.current.getText('Contents/section0.xml')
    history.current.setData(
      'Contents/section0.xml',
      xml.replace(
        '<hp:shapeComment>han-editer:numbered</hp:shapeComment>',
        '<hp:shapeComment>로그인 화면\n둘째 줄 설명 han-editer:numbered</hp:shapeComment>'
      )
    )
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: layoutTarget(history),
        imageDataBase64: createSolidPng(20, 12, [4, 5, 6, 255]).toString('base64'),
        mimeType: 'image/png',
        numberedCapture: true
      }
    ])
    const after = history.current.getText('Contents/section0.xml')
    expect(after).toContain('로그인 화면\n둘째 줄 설명 han-editer:numbered')
    expect(after).not.toContain('로그인 화면 둘째 줄 설명 han-editer:numbered')
  })
})

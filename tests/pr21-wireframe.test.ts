import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWireframeJson, validateWireframeDocument, wireframeDescriptionMarkers } from '../src/shared/wireframe/schema'
import { completeWireframeJson, sanitizeWireframeValidationFeedback, WIREFRAME_MAX_ATTEMPTS, WIREFRAME_VALIDATION_FEEDBACK_MAX } from '../src/shared/wireframe/complete'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import { afterEach, vi } from 'vitest'
import { sampleLoginWireframeDocument, sampleWireframeDocument, SAMPLE_WIREFRAME_DESCRIPTION } from '../src/shared/wireframe/sample'
import { layoutWireframeCards, renderWireframeSvg, WIREFRAME_INPUT_HEIGHT } from '../src/shared/wireframe/svg'
import type { WireframeScreen } from '../src/shared/wireframe/schema'
import { numberedWireframeCards } from '../src/shared/wireframe/schema'
import { matchMarkersToDescription } from '../src/shared/capture/description-check'
import { createSolidPng } from '../src/shared/capture/png-markers'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { ancestor, attr, cellDirectParagraphs, descendants, insertAfter, paragraphDirectText, parseXml } from '../src/shared/hwpx/xml'
import { serializeXml } from '../src/shared/hwpx/xml'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

function paraXml(id: string, text: string): string {
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`
}

function cellXml(opts: { col: number; row: number; text?: string; paragraphs?: string[]; header?: string; width: number; height: number; paraId: string }): string {
  const paragraphs = opts.paragraphs ?? [opts.text ?? '']
  const body = paragraphs.map((text, i) => paraXml(String(Number(opts.paraId) + i), text)).join('')
  return `<hp:tc name="" header="${opts.header ?? '0'}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList><hp:cellAddr colAddr="${opts.col}" rowAddr="${opts.row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${opts.width}" height="${opts.height}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
}

function screenCardTableXml(layoutParagraphs = ['&lt;기존화면&gt;', '&lt;변경화면&gt;']): string {
  const rows = [
    `<hp:tr>${cellXml({ col: 0, row: 0, text: '화면 ID', header: '1', width: 8000, height: 1800, paraId: '4101' })}${cellXml({ col: 1, row: 0, text: '', width: 34520, height: 1800, paraId: '4102' })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 1, text: '화면 구성', header: '1', width: 8000, height: 3600, paraId: '4103' })}${cellXml({ col: 1, row: 1, paragraphs: layoutParagraphs, width: 34520, height: 3600, paraId: '4104' })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 2, text: '주요 항목 설명', header: '1', width: 8000, height: 2400, paraId: '4106' })}${cellXml({ col: 1, row: 2, paragraphs: SAMPLE_WIREFRAME_DESCRIPTION.split('\n').map((line) => line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')), width: 34520, height: 2400, paraId: '4107' })}</hp:tr>`
  ]
  return `<hp:tbl id="9101" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="3" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="10800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

async function loadScreenCardFixture(layoutParagraphs?: string[]) {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  const xml = pkg.getText('Contents/section0.xml')
  pkg.setData('Contents/section0.xml', xml.replace('</hs:sec>', `<hp:p id="4000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${screenCardTableXml(layoutParagraphs)}<hp:t/></hp:run></hp:p></hs:sec>`))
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

function movePictureAfterNote(history: PatchHistory, note: string): void {
  const doc = parseXml(history.current.getText('Contents/section0.xml'))
  const table = descendants(doc, 'tbl').find((tbl) => attr(tbl, 'id') === '9101')
  const cell = descendants(table!, 'tc').find((tc) => {
    const addr = descendants(tc, 'cellAddr')[0]
    return ancestor(tc, 'tbl') === table && addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '1'
  })
  const paras = cellDirectParagraphs(cell!)
  const pic = paras.find((para) => descendants(para, 'pic').length > 0)
  const notePara = paras.find((para) => paragraphDirectText(para) === note)
  if (!pic || !notePara) throw new Error('picture or note missing')
  pic.parentNode?.removeChild(pic)
  insertAfter(notePara, pic)
  history.current.setData('Contents/section0.xml', serializeXml(doc))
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

  it('puts wireframe pictures immediately after layout markers even when notes follow', async () => {
    const history = await loadScreenCardFixture([
      '&lt;기존화면&gt;',
      '기존 목록임.',
      '&lt;변경화면&gt;',
      '변경 내용: 필터를 추가함.'
    ])
    await history.applyTurn([
      wireframeOp(history, createSolidPng(24, 16, [20, 20, 20, 255]), 'existing'),
      wireframeOp(history, createSolidPng(24, 16, [70, 70, 70, 255]), 'changed')
    ])
    expect(layoutOrder(history)).toEqual(['<기존화면>', '[기존그림]', '기존 목록임.', '<변경화면>', '[변경그림]', '변경 내용: 필터를 추가함.'])

    await history.applyTurn([
      wireframeOp(history, createSolidPng(24, 16, [5, 5, 5, 255]), 'existing'),
      wireframeOp(history, createSolidPng(24, 16, [9, 9, 9, 255]), 'changed')
    ])
    expect(layoutOrder(history)).toEqual(['<기존화면>', '[기존그림]', '기존 목록임.', '<변경화면>', '[변경그림]', '변경 내용: 필터를 추가함.'])
    expect(descendants(layoutCell(history), 'pic')).toHaveLength(2)
  })

  it('normalizes progress items given as objects and still rejects HTML labels', () => {
    const sample = sampleWireframeDocument()
    const progress = sample.changed.cards.find((card) => card.type === 'progress')
    if (!progress) throw new Error('missing progress card')
    ;(progress as { items: unknown }).items = [{ label: '1호기' }, { label: '2호기' }, { name: '3호기' }]
    const parsed = validateWireframeDocument(sample)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.document.changed.cards.find((card) => card.type === 'progress')?.items).toEqual(['1호기', '2호기', '3호기'])
    }

    const html = sampleWireframeDocument()
    const bad = html.changed.cards.find((card) => card.type === 'progress')
    if (!bad) throw new Error('missing progress card')
    ;(bad as { items: unknown }).items = [{ label: '<script>alert(1)</script>' }]
    expect(validateWireframeDocument(html).ok).toBe(false)
  })

  it('accepts form parts, rejects unknown or HTML form labels, and escapes login SVG text', () => {
    const login = sampleLoginWireframeDocument()
    expect(validateWireframeDocument(login).ok).toBe(true)

    const query = structuredClone(login)
    query.changed.cards = [
      { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간', '설비'] },
      { type: 'select', title: '상태', col: 0, row: 1, colSpan: 1, rowSpan: 1, items: ['전체', '사용'] },
      { type: 'button', title: '조회', col: 0, row: 2, colSpan: 1, rowSpan: 1 }
    ]
    query.changed.grid = { cols: 1, rows: 3 }
    expect(validateWireframeDocument(query).ok).toBe(true)

    const unknown = structuredClone(login)
    ;(unknown.changed.cards[0] as { type: string }).type = 'radio'
    expect(validateWireframeDocument(unknown).ok).toBe(false)

    const html = structuredClone(login)
    html.changed.cards[0].fields![0].label = '<img src=x onerror=alert(1)>'
    expect(validateWireframeDocument(html).ok).toBe(false)

    const svg = renderWireframeSvg(login.changed)
    expect(svg).toContain('로그인')
    expect(svg).toContain('아이디')
    expect(svg).toContain('비밀번호')
    expect(svg).toContain('>-</text>')
    expect(svg).not.toContain('현재 총부하')
    expect(svg).not.toMatch(/<\s*script\b/i)
    expect(svg).toContain('Apple SD Gothic Neo')
    expect(svg).not.toContain('사용자명')
    expect(numberedWireframeCards(login.changed).map((item) => item.n)).toEqual([1, 2, 3])

    const inputHeights = [...svg.matchAll(/<rect [^>]*height="([0-9.]+)"[^>]*fill="#f7f7f7"/g)].map((match) => Number(match[1]))
    expect(inputHeights.length).toBeGreaterThanOrEqual(2)
    expect(inputHeights.every((height) => height <= 40 && height >= 32)).toBe(true)
    expect(WIREFRAME_INPUT_HEIGHT).toBeLessThanOrEqual(40)
    expect(svg).toContain('아이디 저장')
    expect((svg.match(/<rect /g) ?? []).length).toBeLessThan(12)

    const escaped = structuredClone(login)
    escaped.changed.cards[0].fields![0].label = '아이디 & 계정'
    const escapedParsed = validateWireframeDocument(escaped)
    expect(escapedParsed.ok).toBe(true)
    if (escapedParsed.ok) {
      const rendered = renderWireframeSvg(escapedParsed.document.changed)
      expect(rendered).toContain('아이디 &amp; 계정')
      expect(rendered).not.toContain('아이디 & 계정')
    }
  })

  it('stacks multiple fields inside one form panel without stretching inputs', () => {
    const login = sampleLoginWireframeDocument()
    const parsed = validateWireframeDocument(login)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.document.changed.cards).toHaveLength(1)
    expect(parsed.document.changed.cards[0].fields?.map((field) => field.label)).toEqual(['아이디', '비밀번호', '아이디 저장', '로그인', '비밀번호 찾기'])
    const svg = renderWireframeSvg(parsed.document.changed)
    expect(svg).toContain('아이디')
    expect(svg).toContain('비밀번호')
    expect(svg).toContain('로그인')
    const tallInputs = [...svg.matchAll(/height="([0-9.]+)"/g)].map((match) => Number(match[1])).filter((height) => height > 40 && height < 120)
    expect(tallInputs).toEqual([])
  })

  it('keeps the existing picture paragraph position when replacing a numbered capture or wireframe', async () => {
    const history = await loadScreenCardFixture([
      '&lt;기존화면&gt;',
      '기존 목록임.',
      '&lt;변경화면&gt;',
      '변경 내용: 필터를 추가함.'
    ])
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: layoutTarget(history),
        imageDataBase64: createSolidPng(20, 12, [1, 1, 1, 255]).toString('base64'),
        mimeType: 'image/png',
        numberedCapture: true
      }
    ])
    movePictureAfterNote(history, '기존 목록임.')
    expect(layoutOrder(history).slice(0, 3)).toEqual(['<기존화면>', '기존 목록임.', '[그림]'])
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: layoutTarget(history),
        imageDataBase64: createSolidPng(20, 12, [2, 2, 2, 255]).toString('base64'),
        mimeType: 'image/png',
        numberedCapture: true
      }
    ])
    expect(layoutOrder(history).slice(0, 3)).toEqual(['<기존화면>', '기존 목록임.', '[그림]'])

    const wire = await loadScreenCardFixture([
      '&lt;기존화면&gt;',
      '기존 목록임.',
      '&lt;변경화면&gt;',
      '변경 내용: 필터를 추가함.'
    ])
    await wire.applyTurn([wireframeOp(wire, createSolidPng(20, 12, [3, 3, 3, 255]), 'existing')])
    movePictureAfterNote(wire, '기존 목록임.')
    expect(layoutOrder(wire).slice(0, 3)).toEqual(['<기존화면>', '기존 목록임.', '[기존그림]'])
    await wire.applyTurn([wireframeOp(wire, createSolidPng(20, 12, [4, 4, 4, 255]), 'existing')])
    expect(layoutOrder(wire).slice(0, 3)).toEqual(['<기존화면>', '기존 목록임.', '[기존그림]'])
  })

  it('keeps query fields and the search button inside the card, wrapping when fields shrink below the minimum width', () => {
    const screen: WireframeScreen = {
      title: '조회',
      sidebar: { logo: '로고', userName: '사용자명', items: ['대시보드'], selected: 0 },
      topBar: { temperature: true, humidity: true, time: true, alarm: '알람 0' },
      grid: { cols: 6, rows: 4 },
      cards: [
        { type: 'query', n: 1, title: '조회조건', col: 0, row: 0, colSpan: 2, rowSpan: 1, items: ['기간', '설비명', '상태', '담당자', '지역', '유형'] },
        { type: 'table', n: 2, title: '결과', col: 0, row: 1, colSpan: 6, rowSpan: 3, headers: ['항목', '상태'], rows: [['값', '정상']] }
      ]
    }
    const svg = renderWireframeSvg(screen)
    const boxes = layoutWireframeCards(screen)
    const queryBox = boxes[0]
    expect(svg).toContain('조회')
    const rects = [...svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)].map((match) => ({
      x: Number(match[1]),
      y: Number(match[2]),
      w: Number(match[3]),
      h: Number(match[4])
    }))
    const insideQuery = rects.filter((item) => item.x >= queryBox.x - 0.5 && item.y >= queryBox.y - 0.5 && item.x < queryBox.x + queryBox.w && item.y < queryBox.y + queryBox.h)
    expect(insideQuery.length).toBeGreaterThan(3)
    for (const item of insideQuery) {
      expect(item.x).toBeGreaterThanOrEqual(queryBox.x - 0.5)
      expect(item.y).toBeGreaterThanOrEqual(queryBox.y - 0.5)
      expect(item.x + item.w).toBeLessThanOrEqual(queryBox.x + queryBox.w + 0.5)
      expect(item.y + item.h).toBeLessThanOrEqual(queryBox.y + queryBox.h + 0.5)
    }
    const inputYs = insideQuery.filter((item) => item.h <= 20 && item.h >= 12).map((item) => item.y)
    expect(new Set(inputYs).size).toBeGreaterThan(1)
    const texts = [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*>([^<]*)<\/text>/g)].map((match) => ({
      x: Number(match[1]),
      y: Number(match[2]),
      text: match[3]
    }))
    const queryTexts = texts.filter((item) => item.x >= queryBox.x - 0.5 && item.y >= queryBox.y - 0.5 && item.x <= queryBox.x + queryBox.w + 0.5 && item.y <= queryBox.y + queryBox.h + 0.5)
    expect(queryTexts.some((item) => item.text === '조회')).toBe(true)
    for (const item of queryTexts) {
      expect(item.x).toBeGreaterThanOrEqual(queryBox.x - 0.5)
      expect(item.x).toBeLessThanOrEqual(queryBox.x + queryBox.w + 0.5)
      expect(item.y).toBeGreaterThanOrEqual(queryBox.y - 0.5)
      expect(item.y).toBeLessThanOrEqual(queryBox.y + queryBox.h + 0.5)
    }
  })

  it('keeps form fields and labels inside the card bounds', () => {
    const login = sampleLoginWireframeDocument().changed
    const loginSvg = renderWireframeSvg(login)
    const loginBox = layoutWireframeCards(login)[0]
    const loginRects = [...loginSvg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)].map((match) => ({
      x: Number(match[1]),
      y: Number(match[2]),
      w: Number(match[3]),
      h: Number(match[4])
    }))
    for (const item of loginRects.filter((rect) => rect.w < 900 && rect.h < 600)) {
      if (item.y + item.h < loginBox.y - 1) continue
      expect(item.x).toBeGreaterThanOrEqual(loginBox.x - 0.5)
      expect(item.y).toBeGreaterThanOrEqual(loginBox.y - 0.5)
      expect(item.x + item.w).toBeLessThanOrEqual(loginBox.x + loginBox.w + 0.5)
      expect(item.y + item.h).toBeLessThanOrEqual(loginBox.y + loginBox.h + 0.5)
    }

    const formScreen: WireframeScreen = {
      title: '입력',
      sidebar: { logo: '로고', userName: '사용자명', items: ['메뉴'], selected: 0 },
      grid: { cols: 3, rows: 2 },
      cards: [
        {
          type: 'form',
          title: '아주 긴 폼 패널 제목입니다',
          col: 0,
          row: 0,
          colSpan: 1,
          rowSpan: 2,
          fields: [
            { type: 'input', n: 1, label: '아주아주 긴 입력 라벨입니다' },
            { type: 'select', n: 2, label: '상태 선택', items: ['전체'] },
            { type: 'checkbox', label: '저장', items: ['아주 긴 체크박스 항목 이름'] },
            { type: 'button', n: 3, label: '저장하기버튼' }
          ]
        },
        { type: 'input', title: '검색어입력칸라벨', col: 1, row: 0, colSpan: 1, rowSpan: 1 }
      ]
    }
    const formSvg = renderWireframeSvg(formScreen)
    const formBoxes = layoutWireframeCards(formScreen)
    const formRects = [...formSvg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)].map((match) => ({
      x: Number(match[1]),
      y: Number(match[2]),
      w: Number(match[3]),
      h: Number(match[4])
    }))
    for (const box of formBoxes) {
      const owned = formRects.filter((item) => item.x >= box.x - 0.5 && item.y >= box.y - 0.5 && item.x < box.x + box.w && item.y < box.y + box.h)
      expect(owned.length).toBeGreaterThan(1)
      for (const item of owned) {
        expect(item.x + item.w).toBeLessThanOrEqual(box.x + box.w + 0.5)
        expect(item.y + item.h).toBeLessThanOrEqual(box.y + box.h + 0.5)
      }
    }
  })
})

describe('wireframe completion retry', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  function ollamaSettings() {
    return { ...DEFAULT_AI_SETTINGS, provider: 'ollama' as const, ollamaBaseUrl: 'http://localhost:11434', ollamaModel: 'sample-model' }
  }

  it('sends think:false and num_predict, retries once on truncation or empty response, then reports the cause', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let calls = 0
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/chat')) {
        calls += 1
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        if (calls === 1) {
          return new Response(JSON.stringify({ message: { content: '{"existing":' }, done: true, done_reason: 'length' }), { status: 200 })
        }
        return new Response(JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop' }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(calls).toBe(2)
    expect(bodies[0]?.think).toBe(false)
    expect((bodies[0]?.options as { num_predict?: number } | undefined)?.num_predict).toBeGreaterThanOrEqual(4096)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe('empty')
      expect(result.error).toContain('비어')
      expect(result.attempts).toBe(2)
    }
  })

  it('retries a truncated OpenAI response once and reports truncation if it stays cut off', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls += 1
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"existing":' }, finish_reason: 'length' }]
      }), { status: 200 })
    }) as typeof fetch
    const result = await completeWireframeJson(
      { ...DEFAULT_AI_SETTINGS, provider: 'openai', openaiModel: 'gpt-4o-mini' },
      { openai: 'test-key' },
      '대시보드'
    )
    expect(calls).toBe(2)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe('truncated')
      expect(result.error).toContain('잘렸')
    }
  })

  it('retries once after validation failure with a short sanitized error and does not echo the model response', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const invalidRaw = '{"existing":{"title":"UNIQUE_RAW_MARKER_XYZ"},"changed":{}}'
    let calls = 0
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (!url.endsWith('/api/chat')) return new Response('{}', { status: 404 })
      calls += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (calls === 1) {
        return new Response(JSON.stringify({ message: { content: invalidRaw }, done: true, done_reason: 'stop' }), { status: 200 })
      }
      return new Response(JSON.stringify({ message: { content: JSON.stringify(sampleWireframeDocument()) }, done: true, done_reason: 'stop' }), { status: 200 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(calls).toBe(2)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.validationRetry).toBe(true)
      expect(result.attempts).toBe(2)
    }
    const retryMessages = bodies[1]?.messages as Array<{ role: string; content: string }>
    const retryUser = retryMessages.find((message) => message.role === 'user')?.content ?? ''
    expect(retryUser).toContain('검증 오류:')
    expect(retryUser).not.toContain('UNIQUE_RAW_MARKER_XYZ')
    expect(retryUser.length).toBeLessThan(invalidRaw.length + 800)
  })

  it('retries validation at most once and never exceeds the total attempt cap', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async (input) => {
      if (!String(input).endsWith('/api/chat')) return new Response('{}', { status: 404 })
      calls += 1
      if (calls === 1) {
        return new Response(JSON.stringify({ message: { content: '{"existing":' }, done: true, done_reason: 'length' }), { status: 200 })
      }
      return new Response(JSON.stringify({ message: { content: '{"existing":{"title":"깨진값"},"changed":{}}' }, done: true, done_reason: 'stop' }), { status: 200 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(calls).toBe(3)
    expect(calls).toBeLessThanOrEqual(WIREFRAME_MAX_ATTEMPTS)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe('invalid')
      expect(result.attempts).toBe(3)
    }
  })

  it('limits validation feedback length and strips markup', () => {
    const long = `기존화면 카드 1 제목이 너무 깁니다. ${'가'.repeat(200)} <script>alert(1)</script>`
    const sanitized = sanitizeWireframeValidationFeedback(long)
    expect(sanitized.length).toBeLessThanOrEqual(WIREFRAME_VALIDATION_FEEDBACK_MAX)
    expect(sanitized).not.toContain('<script>')
    expect(sanitized).toContain('기존화면 카드 1 제목')
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage, saveHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { ancestor, attr, cellDirectParagraphs, childElements, descendants, localName, paragraphDirectText, parseXml } from '../src/shared/hwpx/xml'
import { createSolidPng } from '../src/shared/capture/png-markers'
import { captureDisplaySizeMm } from '../src/shared/capture/display-size'
import { captureVisionGuide } from '../src/shared/capture/vision-guide'
import { installRhwpRuntimePolyfill } from '../src/shared/rhwp/polyfill'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

function paraXml(id: string, text: string): string {
  return `<hp:p id="${id}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`
}

function cellXml(opts: { col: number; row: number; text?: string; paragraphs?: string[]; header?: string; width: number; height: number; paraId: string }): string {
  const paragraphs = opts.paragraphs ?? [opts.text ?? '']
  const body = paragraphs.map((text, i) => paraXml(String(Number(opts.paraId) + i), text)).join('')
  return `<hp:tc name="" header="${opts.header ?? '0'}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList><hp:cellAddr colAddr="${opts.col}" rowAddr="${opts.row}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${opts.width}" height="${opts.height}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
}

function screenCardTableXml(layoutParagraphs: string[]): string {
  const rows = [
    `<hp:tr>${cellXml({ col: 0, row: 0, text: '화면 ID', header: '1', width: 8000, height: 1800, paraId: '4101' })}${cellXml({ col: 1, row: 0, text: '', width: 34520, height: 1800, paraId: '4102' })}</hp:tr>`,
    `<hp:tr>${cellXml({ col: 0, row: 1, text: '화면 구성', header: '1', width: 8000, height: 3600, paraId: '4103' })}${cellXml({ col: 1, row: 1, paragraphs: layoutParagraphs, width: 34520, height: 3600, paraId: '4104' })}</hp:tr>`
  ]
  return `<hp:tbl id="9101" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="2" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="7200" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

async function loadFixture(layoutParagraphs = ['&lt;기존화면&gt;', '&lt;변경화면&gt;']) {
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
    return addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '1'
  })
  if (!cell) throw new Error('layout cell missing')
  return cell
}

function imageOp(history: PatchHistory, png: Buffer, opts?: { numberedCapture?: boolean; caption?: string }) {
  const cell = history.index().cells.find((item) => item.rowAddr === 1 && item.colAddr === 1 && item.text.includes('기존화면') || item.rowAddr === 1 && item.colAddr === 1 && item.text.includes('화면 설명'))
  if (!cell) throw new Error('missing layout cell id')
  return {
    type: 'insert_image' as const,
    targetNodeId: cell.nodeId,
    imageDataBase64: png.toString('base64'),
    mimeType: 'image/png',
    widthMm: 40,
    heightMm: 24,
    numberedCapture: opts?.numberedCapture,
    caption: opts?.caption
  }
}

function numberedOp(history: PatchHistory, png: Buffer) {
  return imageOp(history, png, { numberedCapture: true })
}

function pictureCount(history: PatchHistory): number {
  return descendants(layoutCell(history), 'pic').length
}

function addedBinData(history: PatchHistory, before: string[]): string[] {
  return history.current.listNames().filter((name) => /^BinData\/image\d+\./i.test(name) && !before.includes(name))
}

function manifestImageIds(history: PatchHistory): string[] {
  return [...history.current.getText('Contents/content.hpf').matchAll(/id="(image\d+)"/g)].map((match) => match[1])
}

describe('PR20 QA fixes', () => {
  it('replaces the existing capture image and restores it on undo', async () => {
    const history = await loadFixture()
    const beforeNames = history.current.listNames()
    const beforeManifest = manifestImageIds(history)
    const originalSection = history.current.getText('Contents/section0.xml')
    const first = createSolidPng(32, 20, [10, 20, 30, 255])
    const second = createSolidPng(32, 20, [200, 10, 10, 255])

    await history.applyTurn([numberedOp(history, first)])
    const afterFirstNames = history.current.listNames()
    const afterFirstSection = history.current.getText('Contents/section0.xml')
    expect(pictureCount(history)).toBe(1)
    expect(addedBinData(history, beforeNames)).toHaveLength(1)
    expect(history.current.getText('Contents/section0.xml')).toContain('<hp:shapeComment>han-editer:numbered</hp:shapeComment>')
    expect(history.current.getText('Contents/section0.xml')).not.toContain('hanEditerCapture=')

    await history.applyTurn([numberedOp(history, second)])
    expect(pictureCount(history)).toBe(1)
    expect(addedBinData(history, beforeNames)).toHaveLength(1)
    expect(manifestImageIds(history).filter((id) => !beforeManifest.includes(id))).toHaveLength(1)
    const replaced = history.current.get(addedBinData(history, beforeNames)[0]!)
    expect(replaced?.data.equals(second)).toBe(true)

    await history.undo()
    expect(pictureCount(history)).toBe(1)
    expect(history.current.getText('Contents/section0.xml')).toBe(afterFirstSection)
    expect(history.current.listNames().sort()).toEqual(afterFirstNames.sort())

    await history.undo()
    expect(pictureCount(history)).toBe(0)
    expect(history.current.getText('Contents/section0.xml')).toBe(originalSection)
    expect(addedBinData(history, beforeNames)).toHaveLength(0)
  })

  it('keeps BinData that another picture still references', async () => {
    const history = await loadFixture()
    const beforeNames = history.current.listNames()
    await history.applyTurn([numberedOp(history, createSolidPng(24, 16))])
    const sharedName = addedBinData(history, beforeNames)[0]!
    const sharedId = sharedName.replace(/^BinData\//, '').replace(/\.[^.]+$/, '')
    const xml = history.current.getText('Contents/section0.xml')
    history.current.setData(
      'Contents/section0.xml',
      xml.replace('</hs:sec>', `<hp:p id="4999" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:pic id="9001" instid="9001"><hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="${sharedId}"/></hp:pic><hp:t/></hp:run></hp:p></hs:sec>`)
    )
    await history.applyTurn([numberedOp(history, createSolidPng(24, 16, [1, 2, 3, 255]))])
    expect(history.current.get(sharedName)).toBeTruthy()
    expect(history.current.getText('Contents/content.hpf')).toContain(`id="${sharedId}"`)
    expect(pictureCount(history)).toBe(1)
  })

  it('puts a cell image in its own paragraph when <기존화면> is missing', async () => {
    const history = await loadFixture(['화면 설명 문단'])
    await history.applyTurn([imageOp(history, createSolidPng(20, 12))])
    const paras = cellDirectParagraphs(layoutCell(history))
    expect(paras.map((para) => paragraphDirectText(para))).toEqual(['화면 설명 문단', ''])
    expect(descendants(paras[0], 'pic')).toHaveLength(0)
    expect(descendants(paras[1], 'pic').length).toBeGreaterThan(0)
    const ids = paras.map((para) => attr(para, 'id'))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('omits the non-vision sentence when vision support was not confirmed', () => {
    expect(captureVisionGuide(false, false)).toBeNull()
    expect(captureVisionGuide(false, true)).toContain('비전 기능이 없는 모델입니다')
    expect(captureVisionGuide(true, true)).toContain('비전 모델이 제안한 번호입니다')
  })

  it('keeps the numbered capture when a normal image is inserted afterwards', async () => {
    const history = await loadFixture()
    const numbered = createSolidPng(32, 20, [10, 20, 30, 255])
    const original = createSolidPng(32, 20, [40, 50, 60, 255])
    await history.applyTurn([numberedOp(history, numbered)])
    await history.applyTurn([imageOp(history, original, { caption: 'original.png' })])
    expect(pictureCount(history)).toBe(2)
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('han-editer:numbered')
    const paras = cellDirectParagraphs(layoutCell(history))
    expect(paras.filter((para) => descendants(para, 'pic').length > 0)).toHaveLength(2)
    expect(paras.map((para) => paragraphDirectText(para))).toContain('original.png')
  })

  it('keeps both normal images and does not concatenate captions', async () => {
    const history = await loadFixture()
    await history.applyTurn([imageOp(history, createSolidPng(24, 16, [1, 1, 1, 255]), { caption: 'a.png' })])
    await history.applyTurn([imageOp(history, createSolidPng(24, 16, [2, 2, 2, 255]), { caption: 'b.png' })])
    expect(pictureCount(history)).toBe(2)
    const texts = cellDirectParagraphs(layoutCell(history)).map((para) => paragraphDirectText(para))
    expect(texts).toContain('a.png')
    expect(texts).toContain('b.png')
    expect(texts.some((text) => text.includes('a.pngb.png'))).toBe(false)
  })

  it('still replaces a previous numbered capture on reinsert', async () => {
    const history = await loadFixture()
    const beforeNames = history.current.listNames()
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [9, 9, 9, 255]))])
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [8, 8, 8, 255]))])
    expect(pictureCount(history)).toBe(1)
    expect(addedBinData(history, beforeNames)).toHaveLength(1)
    expect(history.current.getText('Contents/section0.xml').match(/han-editer:numbered/g)).toHaveLength(1)
    expect(history.current.getText('Contents/section0.xml')).not.toContain('hanEditerCapture=')
  })

  it('keeps BinData referenced from header.xml or a masterpage after numbered replacement', async () => {
    const history = await loadFixture()
    const beforeNames = history.current.listNames()
    await history.applyTurn([numberedOp(history, createSolidPng(24, 16))])
    const sharedName = addedBinData(history, beforeNames)[0]!
    const sharedId = sharedName.replace(/^BinData\//, '').replace(/\.[^.]+$/, '')
    const header = history.current.getText('Contents/header.xml')
    history.current.setData(
      'Contents/header.xml',
      header.replace('</hh:head>', `<hc:img xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" binaryItemIDRef="${sharedId}"/></hh:head>`)
    )
    history.current.setData(
      'Contents/masterpage0.xml',
      `<?xml version="1.0" encoding="UTF-8"?><hm:masterPage xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"><hc:img binaryItemIDRef="${sharedId}"/></hm:masterPage>`
    )
    await history.applyTurn([numberedOp(history, createSolidPng(24, 16, [4, 5, 6, 255]))])
    expect(history.current.get(sharedName)).toBeTruthy()
    expect(history.current.getText('Contents/content.hpf')).toContain(`id="${sharedId}"`)
    expect(history.current.getText('Contents/header.xml')).toContain(`binaryItemIDRef="${sharedId}"`)
    expect(history.current.getText('Contents/masterpage0.xml')).toContain(`binaryItemIDRef="${sharedId}"`)
    expect(pictureCount(history)).toBe(1)
  })

  it('does not duplicate secPr when inserting into a body paragraph', async () => {
    const history = await loadFixture()
    const target = history.index().paragraphs.find((para) => !para.cellNodeId && !para.inHeaderFooter && para.text.includes('샘플 EMS'))
    if (!target) throw new Error('missing body paragraph')
    const before = history.current.getText('Contents/section0.xml')
    expect(before.match(/<hp:secPr\b/g)).toHaveLength(1)
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target.nodeId,
        imageDataBase64: createSolidPng(20, 12).toString('base64'),
        mimeType: 'image/png',
        caption: 'body.png'
      }
    ])
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml.match(/<hp:secPr\b/g)).toHaveLength(1)
    const doc = parseXml(xml)
    const imagePara = descendants(doc, 'p').find((para) => descendants(para, 'pic').length > 0 && paragraphDirectText(para) === 'body.png')
    expect(imagePara).toBeTruthy()
    expect(descendants(imagePara!, 'secPr')).toHaveLength(0)
    expect(descendants(imagePara!, 'tbl')).toHaveLength(0)
    expect(descendants(imagePara!, 'ctrl')).toHaveLength(0)
  })

  it('does not duplicate table ids when inserting into a paragraph that already has a table', async () => {
    const history = await loadFixture()
    const xml = history.current.getText('Contents/section0.xml')
    history.current.setData(
      'Contents/section0.xml',
      xml.replace(
        '</hs:sec>',
        `<hp:p id="4800" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>표가 있는 문단</hp:t><hp:tbl id="9200" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="8000" widthRelTo="ABSOLUTE" height="1800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/><hp:tr>${cellXml({ col: 0, row: 0, text: '칸', width: 8000, height: 1800, paraId: '4801' })}</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>`
      )
    )
    const target = history.index().paragraphs.find((para) => para.text.includes('표가 있는 문단'))
    if (!target) throw new Error('missing table paragraph')
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target.nodeId,
        imageDataBase64: createSolidPng(16, 10).toString('base64'),
        mimeType: 'image/png'
      }
    ])
    const after = parseXml(history.current.getText('Contents/section0.xml'))
    const tableIds = descendants(after, 'tbl').map((tbl) => attr(tbl, 'id'))
    expect(tableIds.filter((id) => id === '9200')).toHaveLength(1)
    expect(new Set(tableIds).size).toBe(tableIds.length)
  })

  it('replaces a numbered capture by shapeComment and keeps the existing description', async () => {
    const history = await loadFixture()
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [1, 2, 3, 255]))])
    const xml = history.current.getText('Contents/section0.xml')
    history.current.setData(
      'Contents/section0.xml',
      xml.replace('<hp:shapeComment>han-editer:numbered</hp:shapeComment>', '<hp:shapeComment>로그인 화면 han-editer:numbered</hp:shapeComment>')
    )
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [4, 5, 6, 255]))])
    const after = history.current.getText('Contents/section0.xml')
    expect(pictureCount(history)).toBe(1)
    expect(after).toContain('<hp:shapeComment>로그인 화면 han-editer:numbered</hp:shapeComment>')
    expect(after).not.toContain('hanEditerCapture=')
    const pic = descendants(layoutCell(history), 'pic')[0]
    expect(pic).toBeTruthy()
    const names = childElements(pic!).map((node) => localName(node))
    expect(names.at(-1)).toBe('shapeComment')
    expect(names.indexOf('shapeComment')).toBeGreaterThan(names.indexOf('outMargin'))
  })

  it('still replaces a numbered capture after @rhwp/core resaves the file', async () => {
    const history = await loadFixture()
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [7, 7, 7, 255]))])
    const saved = await saveHwpxPackage(history.current)
    installRhwpRuntimePolyfill()
    const init = (await import('@rhwp/core')).default
    const { HwpDocument } = await import('@rhwp/core')
    const wasm = readFileSync(join(process.cwd(), 'node_modules/@rhwp/core/rhwp_bg.wasm'))
    await init({ module_or_path: wasm })
    const doc = new HwpDocument(new Uint8Array(saved))
    let exported: Uint8Array
    try {
      exported = doc.exportHwpx()
    } finally {
      doc.free()
    }
    const resaved = Buffer.from(exported)
    const reloaded = new PatchHistory(await loadHwpxPackage(resaved), resaved)
    expect(reloaded.current.getText('Contents/section0.xml')).toContain('han-editer:numbered')
    const beforeNames = reloaded.current.listNames()
    await reloaded.applyTurn([numberedOp(reloaded, createSolidPng(20, 12, [3, 3, 3, 255]))])
    expect(pictureCount(reloaded)).toBe(1)
    expect(addedBinData(reloaded, beforeNames)).toHaveLength(1)
  })

  it('still replaces a numbered capture marked with the old hanEditerCapture attribute', async () => {
    const history = await loadFixture()
    const beforeNames = history.current.listNames()
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [2, 2, 2, 255]))])
    const xml = history.current.getText('Contents/section0.xml')
    history.current.setData(
      'Contents/section0.xml',
      xml.replace(
        /<hp:pic\b([^>]*)>((?:(?!<hp:pic\b)[\s\S])*?)<hp:shapeComment>han-editer:numbered<\/hp:shapeComment><\/hp:pic>/,
        '<hp:pic hanEditerCapture="numbered"$1>$2</hp:pic>'
      )
    )
    expect(history.current.getText('Contents/section0.xml')).toContain('hanEditerCapture="numbered"')
    await history.applyTurn([numberedOp(history, createSolidPng(20, 12, [8, 8, 8, 255]))])
    expect(pictureCount(history)).toBe(1)
    expect(addedBinData(history, beforeNames)).toHaveLength(1)
    expect(history.current.getText('Contents/section0.xml')).toContain('han-editer:numbered')
    expect(history.current.getText('Contents/section0.xml')).not.toContain('hanEditerCapture=')
  })

  it('keeps aspect ratio when a tiny image is scaled up to the minimum display size', () => {
    const tiny = captureDisplaySizeMm(8, 4)
    expect(tiny.widthMm / tiny.heightMm).toBeCloseTo(2)
    expect(tiny.widthMm).toBeGreaterThanOrEqual(20)
    expect(tiny.heightMm).toBeGreaterThanOrEqual(12)
    const wide = captureDisplaySizeMm(800, 200)
    expect(wide.widthMm / wide.heightMm).toBeCloseTo(4)
  })
})

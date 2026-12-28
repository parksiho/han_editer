import type { DocumentChange, PatchOp, PatchPreview } from '../types'
import type { HwpxPackage } from './package'
import { indexHwpxPackage } from './indexer'
import {
  ancestor,
  attr,
  childElements,
  descendants,
  escapeXml,
  isElement,
  localName,
  parseXml,
  serializeXml,
  textOf
} from './xml'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'

export class PatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PatchError'
  }
}

function sectionIndexFromNodeId(nodeId: string): number {
  const m = /^sec(\d+)/.exec(nodeId)
  return m ? Number(m[1]) : 0
}

function sectionPathFromNodeId(pkg: HwpxPackage, nodeId: string): string {
  const idx = sectionIndexFromNodeId(nodeId)
  const path = `Contents/section${idx}.xml`
  if (!pkg.get(path)) throw new PatchError(`구역 XML이 없습니다: ${path}`)
  return path
}

function paragraphIdFromNodeId(nodeId: string): string | null {
  const m = /^sec\d+:p:(.+)$/.exec(nodeId)
  return m ? m[1] : null
}

function findParagraph(doc: XmlDocument, nodeId: string): XmlElement {
  const paraId = paragraphIdFromNodeId(nodeId)
  const paras = descendants(doc, 'p')
  if (paraId) {
    const found = paras.find((p) => attr(p, 'id') === paraId)
    if (found) return found
  }
  const ord = /^sec\d+:pord:(\d+)$/.exec(nodeId)
  if (ord) {
    const para = paras[Number(ord[1])]
    if (para) return para
  }
  throw new PatchError(`문단을 찾을 수 없습니다: ${nodeId}`)
}

function findCell(doc: XmlDocument, nodeId: string): XmlElement {
  const m = /^sec(\d+):tbl:([^:]+):r(\d+)c(\d+)$/.exec(nodeId)
  if (!m) throw new PatchError(`셀 nodeId 형식이 올바르지 않습니다: ${nodeId}`)
  const tableKey = m[2]
  const row = m[3]
  const col = m[4]
  const tables = descendants(doc, 'tbl')
  const table =
    tables.find((t) => attr(t, 'id') === tableKey) ??
    tables[Number(tableKey)]
  if (!table) throw new PatchError(`표를 찾을 수 없습니다: ${nodeId}`)
  const cells = descendants(table, 'tc').filter((tc) => ancestor(tc, 'tbl') === table)
  for (const cell of cells) {
    const addr = descendants(cell, 'cellAddr')[0]
    if (addr && attr(addr, 'rowAddr') === row && attr(addr, 'colAddr') === col) return cell
  }
  throw new PatchError(`셀을 찾을 수 없습니다: ${nodeId}`)
}

function stripLineseg(para: XmlElement): void {
  for (const child of childElements(para, 'linesegarray')) {
    para.removeChild(child)
  }
}

function ownRuns(para: XmlElement): XmlElement[] {
  return descendants(para, 'run').filter((r) => ancestor(r, 'p') === para)
}

function setParagraphText(para: XmlElement, newText: string): void {
  const runs = ownRuns(para)
  const textRuns = runs.filter((r) => descendants(r, 't').some((t) => ancestor(t, 'p') === para))
  const firstTextRun = textRuns[0] ?? runs[0]
  if (!firstTextRun) {
    throw new PatchError('문단에 hp:run이 없습니다.')
  }
  const ownTexts = descendants(firstTextRun, 't').filter((t) => ancestor(t, 'p') === para)
  if (ownTexts.length === 0) {
    const t = para.ownerDocument!.createElement('hp:t')
    t.appendChild(para.ownerDocument!.createTextNode(newText))
    firstTextRun.appendChild(t)
  } else {
    ownTexts[0].textContent = newText
    for (let i = 1; i < ownTexts.length; i++) ownTexts[i].textContent = ''
  }
  for (const run of runs) {
    if (run === firstTextRun) continue
    for (const t of descendants(run, 't').filter((node) => ancestor(node, 'p') === para)) {
      t.textContent = ''
    }
  }
  stripLineseg(para)
}

function replaceTextInNode(root: XmlElement, oldText: string, newText: string): void {
  const texts = descendants(root, 't')
  const joined = texts.map((t) => t.textContent ?? '').join('')
  if (!joined.includes(oldText)) {
    throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${oldText}`)
  }
  if (texts.length === 1) {
    texts[0].textContent = (texts[0].textContent ?? '').replace(oldText, newText)
    return
  }
  let remaining = oldText
  let replaced = false
  for (const t of texts) {
    const cur = t.textContent ?? ''
    if (!replaced && cur.includes(remaining)) {
      t.textContent = cur.replace(remaining, newText)
      replaced = true
      break
    }
  }
  if (!replaced) {
    const first = texts[0]
    first.textContent = joined.replace(oldText, newText)
    for (let i = 1; i < texts.length; i++) texts[i].textContent = ''
  }
}

function mimeToExt(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('bmp')) return 'bmp'
  if (mime.includes('webp')) return 'webp'
  return 'png'
}

function nextImageName(pkg: HwpxPackage, ext: string): { fileName: string; itemId: string } {
  let n = 1
  const names = new Set(pkg.listNames())
  while (names.has(`BinData/image${n}.${ext}`) || names.has(`BinData/image${n}.png`) || names.has(`BinData/image${n}.jpg`)) {
    n += 1
  }
  return { fileName: `BinData/image${n}.${ext}`, itemId: `image${n}` }
}

function mmToHwp(mm: number): number {
  return Math.round(mm * 7200 / 25.4)
}

function buildPicXml(itemId: string, width: number, height: number, instId: string): string {
  return `<hp:pic id="${instId}" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${instId}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${width}" height="${height}"/><hp:curSz width="${width}" height="${height}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(width / 2)}" centerY="${Math.round(height / 2)}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${width}" y="0"/><hc:pt2 x="${width}" y="${height}"/><hc:pt3 x="0" y="${height}"/></hp:imgRect><hp:imgClip left="0" right="${width}" top="0" bottom="${height}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${width}" dimheight="${height}"/><hc:img binaryItemIDRef="${itemId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
}

function registerManifestItem(hpf: string, itemId: string, href: string, mime: string): string {
  if (hpf.includes(`id="${itemId}"`)) return hpf
  const item = `<opf:item id="${itemId}" href="${href}" media-type="${mime}" isEmbeded="1"/>`
  if (hpf.includes('</opf:manifest>')) return hpf.replace('</opf:manifest>', `${item}</opf:manifest>`)
  throw new PatchError('Contents/content.hpf 에 opf:manifest 가 없습니다.')
}

function previewOp(pkg: HwpxPackage, op: PatchOp): PatchPreview {
  const index = indexHwpxPackage(pkg)
  if (op.type === 'fill_table_cell') {
    const cell = index.cells.find((c) => c.nodeId === op.nodeId)
    if (!cell) throw new PatchError(`셀을 찾을 수 없습니다: ${op.nodeId}`)
    return { op, nodeId: op.nodeId, before: cell.text, after: op.newText }
  }
  if (op.type === 'replace_text' || op.type === 'update_paragraph' || op.type === 'delete_paragraph') {
    const para = index.paragraphs.find((p) => p.nodeId === op.nodeId)
    const cell = index.cells.find((c) => c.nodeId === op.nodeId)
    const before = para?.text ?? cell?.text
    if (before === undefined) throw new PatchError(`대상 노드를 찾을 수 없습니다: ${op.nodeId}`)
    if (op.type === 'replace_text') {
      if (!before.includes(op.oldText)) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${op.oldText}`)
      return { op, nodeId: op.nodeId, before, after: before.replace(op.oldText, op.newText) }
    }
    if (op.type === 'update_paragraph') return { op, nodeId: op.nodeId, before, after: op.newText }
    return { op, nodeId: op.nodeId, before, after: '' }
  }
  if (op.type === 'insert_paragraph') {
    const para = index.paragraphs.find((p) => p.nodeId === op.afterNodeId)
    if (!para) throw new PatchError(`기준 문단을 찾을 수 없습니다: ${op.afterNodeId}`)
    return { op, nodeId: op.afterNodeId, before: para.text, after: op.text }
  }
  if (op.type === 'insert_image') {
    return { op, nodeId: op.targetNodeId, before: '', after: op.caption ?? '[이미지]' }
  }
  throw new PatchError('지원하지 않는 패치입니다.')
}

export function dryRunOps(pkg: HwpxPackage, ops: PatchOp[]): PatchPreview[] {
  const clone = pkg.clone()
  const previews: PatchPreview[] = []
  for (const op of ops) {
    previews.push(previewOp(clone, op))
    applyOp(clone, op)
  }
  return previews
}

export function applyOp(pkg: HwpxPackage, op: PatchOp): DocumentChange {
  if (op.type === 'insert_image') return applyInsertImage(pkg, op)

  const nodeId = op.type === 'insert_paragraph' ? op.afterNodeId : op.nodeId
  const sectionPath = sectionPathFromNodeId(pkg, nodeId)
  const xml = pkg.getText(sectionPath)
  const doc = parseXml(xml)
  const beforeIndex = indexHwpxPackage(pkg)

  if (op.type === 'replace_text') {
    const target = paragraphIdFromNodeId(op.nodeId)
      ? findParagraph(doc, op.nodeId)
      : findCell(doc, op.nodeId)
    const before = textOf(target)
    replaceTextInNode(target, op.oldText, op.newText)
    const para = localName(target) === 'p' ? target : descendants(target, 'p')[0]
    if (para) stripLineseg(para)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: textOf(target) }
  }

  if (op.type === 'update_paragraph') {
    const para = findParagraph(doc, op.nodeId)
    const before = textOf(para)
    setParagraphText(para, op.newText)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: op.newText }
  }

  if (op.type === 'fill_table_cell') {
    const cell = findCell(doc, op.nodeId)
    const before = textOf(cell)
    const addr = descendants(cell, 'cellAddr')[0]
    const span = descendants(cell, 'cellSpan')[0]
    const sz = descendants(cell, 'cellSz')[0]
    const border = attr(cell, 'borderFillIDRef')
    const para = descendants(cell, 'p')[0]
    if (!para) throw new PatchError(`셀에 문단이 없습니다: ${op.nodeId}`)
    setParagraphText(para, op.newText)
    if (!addr || !span || !sz) throw new PatchError('셀 주소/병합/크기 정보가 없습니다.')
    if (attr(cell, 'borderFillIDRef') !== border) throw new PatchError('borderFillIDRef 가 변경되었습니다.')
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: op.newText }
  }

  if (op.type === 'insert_paragraph') {
    const para = findParagraph(doc, op.afterNodeId)
    const parent = para.parentNode
    if (!parent) throw new PatchError('문단 부모를 찾을 수 없습니다.')
    const newId = String(Date.now() % 1000000000)
    const charPr = descendants(para, 'run')[0] ? attr(descendants(para, 'run')[0], 'charPrIDRef', '0') : '0'
    const paraPr = attr(para, 'paraPrIDRef', '0')
    const xmlPara = `<hp:p id="${newId}" paraPrIDRef="${paraPr}" styleIDRef="${attr(para, 'styleIDRef', '0')}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr}"><hp:t>${escapeXml(op.text)}</hp:t></hp:run></hp:p>`
    const holder = parseXml(`<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">${xmlPara}</root>`)
    const newPara = holder.documentElement?.firstChild
    if (!isElement(newPara)) throw new PatchError('문단 삽입 XML 생성에 실패했습니다.')
    if (para.nextSibling) parent.insertBefore(newPara, para.nextSibling)
    else parent.appendChild(newPara)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: `sec${sectionIndexFromNodeId(op.afterNodeId)}:p:${newId}`, kind: 'added', before: '', after: op.text }
  }

  if (op.type === 'delete_paragraph') {
    const para = findParagraph(doc, op.nodeId)
    if (ancestor(para, 'tc') || ancestor(para, 'header') || ancestor(para, 'footer')) {
      throw new PatchError('표 셀/머리말/꼬리말 문단은 삭제할 수 없습니다.')
    }
    const before = textOf(para)
    para.parentNode?.removeChild(para)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'deleted', before, after: '' }
  }

  void beforeIndex
  throw new PatchError(`지원하지 않는 패치입니다: ${(op as PatchOp).type}`)
}

function applyInsertImage(pkg: HwpxPackage, op: Extract<PatchOp, { type: 'insert_image' }>): DocumentChange {
  const sectionPath = sectionPathFromNodeId(pkg, op.targetNodeId)
  const xml = pkg.getText(sectionPath)
  const doc = parseXml(xml)
  const para = paragraphIdFromNodeId(op.targetNodeId)
    ? findParagraph(doc, op.targetNodeId)
    : descendants(findCell(doc, op.targetNodeId), 'p')[0]
  if (!para) throw new PatchError('이미지 대상 문단을 찾을 수 없습니다.')

  const ext = mimeToExt(op.mimeType)
  const { fileName, itemId } = nextImageName(pkg, ext)
  const binary = Buffer.from(op.imageDataBase64, 'base64')
  if (binary.length === 0) throw new PatchError('이미지 데이터가 비어 있습니다.')
  pkg.setData(fileName, binary, 'DEFLATE')

  const hpf = pkg.getText('Contents/content.hpf')
  pkg.setData('Contents/content.hpf', registerManifestItem(hpf, itemId, fileName, op.mimeType || 'image/png'))

  const width = mmToHwp(op.widthMm ?? 40)
  const height = mmToHwp(op.heightMm ?? 20)
  const instId = String(8000 + pkg.listNames().filter((n) => n.startsWith('BinData/image')).length)
  const picHolder = parseXml(
    `<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">${buildPicXml(itemId, width, height, instId)}</root>`
  )
  const pic = picHolder.documentElement?.firstChild
  if (!isElement(pic)) throw new PatchError('hp:pic 생성에 실패했습니다.')
  const run = descendants(para, 'run')[0]
  if (!run) throw new PatchError('이미지 대상 문단에 hp:run이 없습니다.')
  run.appendChild(pic)
  if (op.caption) {
    const t = descendants(run, 't')[0]
    if (t) t.textContent = `${t.textContent ?? ''}${op.caption}`
  }
  stripLineseg(para)
  pkg.setData(sectionPath, serializeXml(doc))
  return { nodeId: op.targetNodeId, kind: 'modified', before: '', after: op.caption ?? fileName }
}

export function applyOps(pkg: HwpxPackage, ops: PatchOp[]): DocumentChange[] {
  dryRunOps(pkg, ops)
  return ops.map((op) => applyOp(pkg, op))
}

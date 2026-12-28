import type { DocumentChange, PatchOp, PatchPreview } from '../types'
import type { HwpxPackage } from './package'
import { indexHwpxPackage } from './indexer'
import {
  ancestor,
  attr,
  cellDirectParagraphs,
  cellDirectText,
  childElements,
  descendants,
  directRuns,
  directTextNodes,
  escapeXml,
  isElement,
  localName,
  paragraphDirectText,
  parseXml,
  sanitizeXmlText,
  serializeXml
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

function findParagraph(doc: XmlDocument, nodeId: string): XmlElement {
  const ord = /^sec\d+:pord:(\d+)$/.exec(nodeId)
  if (!ord) throw new PatchError(`문단 nodeId 형식이 올바르지 않습니다: ${nodeId}`)
  const para = descendants(doc, 'p')[Number(ord[1])]
  if (!para) throw new PatchError(`문단을 찾을 수 없습니다: ${nodeId}`)
  return para
}

function findCell(doc: XmlDocument, nodeId: string): XmlElement {
  const m = /^sec(\d+):tblord:(\d+):r(\d+)c(\d+)$/.exec(nodeId)
  if (!m) throw new PatchError(`셀 nodeId 형식이 올바르지 않습니다: ${nodeId}`)
  const table = descendants(doc, 'tbl')[Number(m[2])]
  if (!table) throw new PatchError(`표를 찾을 수 없습니다: ${nodeId}`)
  const cells = descendants(table, 'tc').filter((tc) => ancestor(tc, 'tbl') === table)
  for (const cell of cells) {
    const addr = descendants(cell, 'cellAddr')[0]
    if (addr && attr(addr, 'rowAddr') === m[3] && attr(addr, 'colAddr') === m[4]) return cell
  }
  throw new PatchError(`셀을 찾을 수 없습니다: ${nodeId}`)
}

function isCellNodeId(nodeId: string): boolean {
  return /^sec\d+:tblord:\d+:r\d+c\d+$/.test(nodeId)
}

function stripLineseg(para: XmlElement): void {
  for (const child of childElements(para, 'linesegarray')) {
    para.removeChild(child)
  }
}

function writeDirectText(para: XmlElement, newText: string): void {
  const clean = sanitizeXmlText(newText)
  const runs = directRuns(para)
  const firstTextRun = runs.find((r) => directTextNodes(para).some((t) => ancestor(t, 'run') === r)) ?? runs[0]
  if (!firstTextRun) throw new PatchError('문단에 hp:run이 없습니다.')

  const lines = clean.split('\n')
  const doc = para.ownerDocument!
  let t = childElements(firstTextRun, 't')[0]
  if (!t) {
    t = doc.createElement('hp:t')
    firstTextRun.appendChild(t)
  }
  t.textContent = lines[0] ?? ''
  for (const extra of childElements(firstTextRun, 't').slice(1)) extra.textContent = ''
  for (const br of childElements(firstTextRun, 'lineBreak')) firstTextRun.removeChild(br)
  for (let i = 1; i < lines.length; i++) {
    firstTextRun.appendChild(doc.createElement('hp:lineBreak'))
    const next = doc.createElement('hp:t')
    next.textContent = lines[i]
    firstTextRun.appendChild(next)
  }
  for (const run of runs) {
    if (run === firstTextRun) continue
    for (const node of childElements(run, 't')) node.textContent = ''
  }
  stripLineseg(para)
}

function replaceDirectText(para: XmlElement, oldText: string, newText: string): void {
  const needle = sanitizeXmlText(oldText)
  const replacement = sanitizeXmlText(newText)
  const texts = directTextNodes(para)
  const joined = texts.map((t) => t.textContent ?? '').join('')
  const start = joined.indexOf(needle)
  if (start < 0) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${oldText}`)
  const end = start + needle.length

  let cursor = 0
  let inserted = false
  for (const t of texts) {
    const cur = t.textContent ?? ''
    const nodeStart = cursor
    const nodeEnd = cursor + cur.length
    cursor = nodeEnd
    if (nodeEnd <= start || nodeStart >= end) continue
    const localStart = Math.max(0, start - nodeStart)
    const localEnd = Math.min(cur.length, end - nodeStart)
    if (!inserted) {
      t.textContent = cur.slice(0, localStart) + replacement.replaceAll('\n', '') + cur.slice(localEnd)
      inserted = true
    } else {
      t.textContent = cur.slice(0, localStart) + cur.slice(localEnd)
    }
  }
  if (replacement.includes('\n')) {
    writeDirectText(para, paragraphDirectText(para).replace(needle.replaceAll('\n', ''), replacement))
  }
  stripLineseg(para)
}

function clearParagraphText(para: XmlElement): void {
  for (const t of directTextNodes(para)) t.textContent = ''
  stripLineseg(para)
}

function mimeToExt(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('bmp')) return 'bmp'
  if (mime.includes('webp')) return 'webp'
  return 'png'
}

function nextImageIdentity(pkg: HwpxPackage, ext: string): { fileName: string; itemId: string; instId: string } {
  const usedNums = new Set<number>()
  const usedIds = new Set<string>()
  const usedInst = new Set<number>()

  for (const name of pkg.listNames()) {
    const m = /^BinData\/image(\d+)\./i.exec(name)
    if (m) usedNums.add(Number(m[1]))
  }
  const hpf = pkg.get('Contents/content.hpf')?.data.toString('utf8') ?? ''
  for (const m of hpf.matchAll(/\bid="([^"]+)"/g)) {
    usedIds.add(m[1])
    const n = /^image(\d+)$/.exec(m[1])
    if (n) usedNums.add(Number(n[1]))
  }
  for (const section of pkg.sectionPaths()) {
    const xml = pkg.getText(section)
    for (const m of xml.matchAll(/\b(?:instid|id)="(\d+)"/g)) usedInst.add(Number(m[1]))
    for (const m of xml.matchAll(/binaryItemIDRef="image(\d+)"/g)) usedNums.add(Number(m[1]))
  }

  let n = 1
  while (usedNums.has(n) || usedIds.has(`image${n}`) || pkg.get(`BinData/image${n}.${ext}`)) n += 1
  let inst = 1
  while (usedInst.has(inst)) inst += 1
  return { fileName: `BinData/image${n}.${ext}`, itemId: `image${n}`, instId: String(inst) }
}

function mmToHwp(mm: number): number {
  return Math.round((mm * 7200) / 25.4)
}

function cellAvailableWidth(cell: XmlElement): number | null {
  const sz = descendants(cell, 'cellSz')[0]
  if (!sz) return null
  const width = Number(attr(sz, 'width', '0'))
  const margin = descendants(cell, 'cellMargin')[0]
  const left = Number(margin ? attr(margin, 'left', '140') : '140')
  const right = Number(margin ? attr(margin, 'right', '140') : '140')
  return Math.max(1, width - left - right)
}

function clampSize(width: number, height: number, maxWidth: number | null): { width: number; height: number } {
  if (!maxWidth || width <= maxWidth) return { width, height }
  const scale = maxWidth / width
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function buildPicXml(itemId: string, width: number, height: number, instId: string): string {
  return `<hp:pic id="${instId}" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${instId}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${width}" height="${height}"/><hp:curSz width="${width}" height="${height}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(width / 2)}" centerY="${Math.round(height / 2)}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${width}" y="0"/><hc:pt2 x="${width}" y="${height}"/><hc:pt3 x="0" y="${height}"/></hp:imgRect><hp:imgClip left="0" right="${width}" top="0" bottom="${height}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${width}" dimheight="${height}"/><hc:img binaryItemIDRef="${itemId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
}

function registerManifestItem(hpf: string, itemId: string, href: string, mime: string): string {
  if (hpf.includes(`id="${itemId}"`)) throw new PatchError(`content.hpf 에 이미 ${itemId} 가 있습니다.`)
  const item = `<opf:item id="${itemId}" href="${href}" media-type="${mime}" isEmbeded="1"/>`
  if (hpf.includes('</opf:manifest>')) return hpf.replace('</opf:manifest>', `${item}</opf:manifest>`)
  throw new PatchError('Contents/content.hpf 에 opf:manifest 가 없습니다.')
}

function previewOp(pkg: HwpxPackage, op: PatchOp): PatchPreview {
  const index = indexHwpxPackage(pkg)
  if (op.type === 'fill_table_cell') {
    const cell = index.cells.find((c) => c.nodeId === op.nodeId)
    if (!cell) throw new PatchError(`셀을 찾을 수 없습니다: ${op.nodeId}`)
    return { op, nodeId: op.nodeId, before: cell.text, after: sanitizeXmlText(op.newText) }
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
    if (op.type === 'update_paragraph') return { op, nodeId: op.nodeId, before, after: sanitizeXmlText(op.newText) }
    return { op, nodeId: op.nodeId, before, after: '' }
  }
  if (op.type === 'insert_paragraph') {
    const para = index.paragraphs.find((p) => p.nodeId === op.afterNodeId)
    if (!para) throw new PatchError(`기준 문단을 찾을 수 없습니다: ${op.afterNodeId}`)
    return { op, nodeId: op.afterNodeId, before: para.text, after: sanitizeXmlText(op.text) }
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

  if (op.type === 'replace_text') {
    if (isCellNodeId(op.nodeId)) {
      const cell = findCell(doc, op.nodeId)
      const before = cellDirectText(cell)
      const paras = cellDirectParagraphs(cell)
      const target = paras.find((p) => paragraphDirectText(p).includes(op.oldText))
      if (!target) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${op.oldText}`)
      replaceDirectText(target, op.oldText, op.newText)
      pkg.setData(sectionPath, serializeXml(doc))
      return { nodeId: op.nodeId, kind: 'modified', before, after: cellDirectText(cell) }
    }
    const para = findParagraph(doc, op.nodeId)
    const before = paragraphDirectText(para)
    replaceDirectText(para, op.oldText, op.newText)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: paragraphDirectText(para) }
  }

  if (op.type === 'update_paragraph') {
    const para = findParagraph(doc, op.nodeId)
    const before = paragraphDirectText(para)
    writeDirectText(para, op.newText)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: paragraphDirectText(para) }
  }

  if (op.type === 'fill_table_cell') {
    const cell = findCell(doc, op.nodeId)
    const before = cellDirectText(cell)
    const addr = descendants(cell, 'cellAddr')[0]
    const span = descendants(cell, 'cellSpan')[0]
    const sz = descendants(cell, 'cellSz')[0]
    const border = attr(cell, 'borderFillIDRef')
    const paras = cellDirectParagraphs(cell)
    if (paras.length === 0) throw new PatchError(`셀에 문단이 없습니다: ${op.nodeId}`)
    writeDirectText(paras[0], op.newText)
    for (const extra of paras.slice(1)) {
      clearParagraphText(extra)
      extra.parentNode?.removeChild(extra)
    }
    if (!addr || !span || !sz) throw new PatchError('셀 주소/병합/크기 정보가 없습니다.')
    if (attr(cell, 'borderFillIDRef') !== border) throw new PatchError('borderFillIDRef 가 변경되었습니다.')
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'modified', before, after: cellDirectText(cell) }
  }

  if (op.type === 'insert_paragraph') {
    const para = findParagraph(doc, op.afterNodeId)
    const parent = para.parentNode
    if (!parent) throw new PatchError('문단 부모를 찾을 수 없습니다.')
    const newId = String(Date.now() % 1000000000)
    const charPr = directRuns(para)[0] ? attr(directRuns(para)[0], 'charPrIDRef', '0') : '0'
    const paraPr = attr(para, 'paraPrIDRef', '0')
    const clean = sanitizeXmlText(op.text)
    const xmlPara = `<hp:p id="${newId}" paraPrIDRef="${paraPr}" styleIDRef="${attr(para, 'styleIDRef', '0')}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr}"><hp:t>${escapeXml(clean.replaceAll('\n', ' '))}</hp:t></hp:run></hp:p>`
    const holder = parseXml(`<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">${xmlPara}</root>`)
    const newPara = holder.documentElement?.firstChild
    if (!isElement(newPara)) throw new PatchError('문단 삽입 XML 생성에 실패했습니다.')
    if (para.nextSibling) parent.insertBefore(newPara, para.nextSibling)
    else parent.appendChild(newPara)
    pkg.setData(sectionPath, serializeXml(doc))
    const afterDoc = parseXml(pkg.getText(sectionPath))
    const ordinal = descendants(afterDoc, 'p').findIndex((p) => attr(p, 'id') === newId)
    return {
      nodeId: `sec${sectionIndexFromNodeId(op.afterNodeId)}:pord:${Math.max(0, ordinal)}`,
      kind: 'added',
      before: '',
      after: clean
    }
  }

  if (op.type === 'delete_paragraph') {
    const para = findParagraph(doc, op.nodeId)
    if (ancestor(para, 'tc') || ancestor(para, 'header') || ancestor(para, 'footer')) {
      throw new PatchError('표 셀/머리말/꼬리말 문단은 삭제할 수 없습니다.')
    }
    const before = paragraphDirectText(para)
    para.parentNode?.removeChild(para)
    pkg.setData(sectionPath, serializeXml(doc))
    return { nodeId: op.nodeId, kind: 'deleted', before, after: '' }
  }

  throw new PatchError(`지원하지 않는 패치입니다: ${(op as PatchOp).type}`)
}

function applyInsertImage(pkg: HwpxPackage, op: Extract<PatchOp, { type: 'insert_image' }>): DocumentChange {
  const sectionPath = sectionPathFromNodeId(pkg, op.targetNodeId)
  const xml = pkg.getText(sectionPath)
  const doc = parseXml(xml)
  const cell = isCellNodeId(op.targetNodeId) ? findCell(doc, op.targetNodeId) : null
  const para = cell ? cellDirectParagraphs(cell)[0] : findParagraph(doc, op.targetNodeId)
  if (!para) throw new PatchError('이미지 대상 문단을 찾을 수 없습니다.')

  const ext = mimeToExt(op.mimeType)
  const { fileName, itemId, instId } = nextImageIdentity(pkg, ext)
  const binary = Buffer.from(op.imageDataBase64, 'base64')
  if (binary.length === 0) throw new PatchError('이미지 데이터가 비어 있습니다.')
  pkg.setData(fileName, binary, 'DEFLATE')

  const hpf = pkg.getText('Contents/content.hpf')
  pkg.setData('Contents/content.hpf', registerManifestItem(hpf, itemId, fileName, op.mimeType || 'image/png'))

  const requested = {
    width: mmToHwp(op.widthMm ?? 40),
    height: mmToHwp(op.heightMm ?? 20)
  }
  const size = clampSize(requested.width, requested.height, cell ? cellAvailableWidth(cell) : null)
  const picHolder = parseXml(
    `<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">${buildPicXml(itemId, size.width, size.height, instId)}</root>`
  )
  const pic = picHolder.documentElement?.firstChild
  if (!isElement(pic)) throw new PatchError('hp:pic 생성에 실패했습니다.')
  const run = directRuns(para)[0]
  if (!run) throw new PatchError('이미지 대상 문단에 hp:run이 없습니다.')
  run.appendChild(pic)
  if (op.caption) {
    const t = childElements(run, 't')[0]
    if (t) t.textContent = `${t.textContent ?? ''}${sanitizeXmlText(op.caption).replaceAll('\n', ' ')}`
  }
  stripLineseg(para)
  pkg.setData(sectionPath, serializeXml(doc))
  return { nodeId: op.targetNodeId, kind: 'modified', before: '', after: op.caption ?? fileName }
}

export function applyOps(pkg: HwpxPackage, ops: PatchOp[]): DocumentChange[] {
  dryRunOps(pkg, ops)
  return ops.map((op) => applyOp(pkg, op))
}

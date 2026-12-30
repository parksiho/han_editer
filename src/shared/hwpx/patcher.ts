import type {
  Alignment,
  CreateTableOp,
  DocumentChange,
  PageNumberPos,
  PatchOp,
  PatchPreview,
  SetAlignmentOp,
  SetPageMarginsOp,
  SetPageNumberOp,
  SetTextStyleOp
} from '../types'
import type { HwpxPackage } from './package'
import {
  indexHwpxPackage,
  isCellNodeId,
  isParagraphNodeId,
  isPicNodeId,
  isTableNodeId,
  resolveCellInDoc,
  resolveFormSlotTarget,
  resolveParagraphInDoc,
  resolvePicInDoc,
  resolveTableInDoc,
  SlotResolveError
} from './indexer'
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
  insertAfter,
  isAttached,
  isElement,
  paragraphDirectText,
  parseXml,
  sanitizeXmlText,
  serializeXml
} from './xml'
import { readDirectEditParagraph, writeDirectEditParagraph } from './direct-edit-text'
import {
  applyBodyCharPrToGuideRuns,
  applyCharPrToParagraph,
  applyParaPrToParagraph,
  findBodyCharPrId,
  isEmphasisCharPr,
  isFillGuideCharPr,
  isGuideCell,
  isGuideCharPr,
  isGuideParagraph,
  isGuideText,
  paragraphCharPrId,
  paragraphHasExplicitStyle,
  paragraphIsEmptyRun,
  parseCharProperties
} from './guides'
import {
  CharStyleError,
  ensureStyledCharPr,
  headerIdSet,
  parseHeaderXml,
  pickExistingId,
  readCharStyle,
  serializeHeaderXml,
  summarizeCharStyle,
  syncHeaderCounts,
  validateTextStylePatch
} from './char-style'
import { ensureAlignedParaPr, ParaStyleError, readParaAlign, validateAlignment } from './para-style'
import { isCellLayoutMarker, normalizeLayoutMarker, planFilledCellLines, plannedFilledCellText } from './cell-fill'
import { sanitizePatchOpWireframes } from '../ai/wireframe'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'

export class PatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PatchError'
  }
}

interface SectionSession {
  path: string
  doc: XmlDocument
  dirty: boolean
}

interface ResolvedTarget {
  nodeId: string
  sectionPath: string
  para?: XmlElement
  cell?: XmlElement
  table?: XmlElement
  pic?: XmlElement
}

interface PatchBatch {
  pkg: HwpxPackage
  sessions: Map<string, SectionSession>
  targets: ResolvedTarget[]
  headerDoc?: XmlDocument
  headerDirty: boolean
}

const MAX_TABLE_ROWS = 50
const MAX_TABLE_COLS = 20
const DEFAULT_BODY_WIDTH = 42520
const DEFAULT_ROW_HEIGHT = 1800
const PAGE_NUMBER_POSITIONS: readonly PageNumberPos[] = [
  'BOTTOM_CENTER',
  'BOTTOM_RIGHT',
  'BOTTOM_LEFT',
  'TOP_CENTER',
  'TOP_RIGHT',
  'TOP_LEFT'
]
const PAGE_NUMBER_FORMAT_RE = /^[A-Z][A-Z0-9_]*$/
const MARGIN_MM_MIN = 0
const MARGIN_MM_MAX = 100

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

function normalizeSectionIndex(value: unknown): number {
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new PatchError(`sectionIndex 는 0 이상의 정수여야 합니다: ${String(value)}`)
  }
  return value
}

function sectionPathFromIndex(pkg: HwpxPackage, sectionIndex: unknown): string {
  const idx = normalizeSectionIndex(sectionIndex)
  const path = `Contents/section${idx}.xml`
  if (!pkg.get(path)) throw new PatchError(`구역 XML이 없습니다: ${path}`)
  return path
}

function isSectionScopedOp(op: PatchOp): op is SetPageNumberOp | SetPageMarginsOp {
  return op.type === 'set_page_number' || op.type === 'set_page_margins'
}

function sectionTargetNodeId(sectionPath: string): string {
  const idx = Number(/section(\d+)\.xml$/i.exec(sectionPath)?.[1] ?? '0')
  return `sec${idx}:section`
}

export function normalizePatchOp(raw: PatchOp | Record<string, unknown>): PatchOp {
  const rec = raw as Record<string, unknown>
  const type = (typeof rec.type === 'string' ? rec.type : typeof rec.op === 'string' ? rec.op : '') as PatchOp['type']
  const next = { ...(rec as object), type } as PatchOp
  if (next.type === 'create_table') {
    if (!next.targetNodeId && next.anchorNodeId) next.targetNodeId = next.anchorNodeId
    if (!next.position) next.position = 'after'
  }
  return sanitizePatchOpWireframes(next)
}

function targetNodeId(op: PatchOp): string | null {
  if (op.type === 'insert_paragraph') return op.afterNodeId
  if (op.type === 'insert_image') return op.targetNodeId
  if (op.type === 'create_table') return op.targetNodeId || op.anchorNodeId || null
  if (op.type === 'append_table_row') return op.tableId
  if (op.type === 'drop_guides') return op.nodeIds?.[0] ?? null
  if (op.type === 'fill_table_cell') return op.nodeId ?? null
  if (op.type === 'set_page_number' || op.type === 'set_page_margins') return null
  return 'nodeId' in op ? op.nodeId : null
}

function firstSectionPath(pkg: HwpxPackage): string {
  const path = pkg.sectionPaths()[0]
  if (!path) throw new PatchError('구역 XML이 없습니다.')
  return path
}

function wrapResolve<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    throw error instanceof PatchError ? error : new PatchError(error instanceof Error ? error.message : String(error))
  }
}

function sessionFor(batch: PatchBatch, sectionPath: string): SectionSession {
  const existing = batch.sessions.get(sectionPath)
  if (existing) return existing
  const session: SectionSession = {
    path: sectionPath,
    doc: parseXml(batch.pkg.getText(sectionPath)),
    dirty: false
  }
  batch.sessions.set(sectionPath, session)
  return session
}

function resolveFillNodeId(batch: PatchBatch, op: Extract<PatchOp, { type: 'fill_table_cell' }>): string {
  const index = indexHwpxPackage(batch.pkg)
  try {
    return resolveFormSlotTarget(index, { nodeId: op.nodeId, label: op.label })
  } catch (error) {
    if (error instanceof SlotResolveError) throw new PatchError(error.message)
    throw error
  }
}

function paragraphContainingTable(table: XmlElement): XmlElement {
  const para = ancestor(table, 'p')
  if (!para) throw new PatchError('표를 포함한 문단을 찾을 수 없습니다.')
  return para
}

function resolveTarget(batch: PatchBatch, nodeId: string): ResolvedTarget {
  const sectionPath = sectionPathFromNodeId(batch.pkg, nodeId)
  const session = sessionFor(batch, sectionPath)
  if (isCellNodeId(nodeId)) {
    return { nodeId, sectionPath, cell: wrapResolve(() => resolveCellInDoc(session.doc, nodeId)) }
  }
  if (isTableNodeId(nodeId)) {
    return { nodeId, sectionPath, table: wrapResolve(() => resolveTableInDoc(session.doc, nodeId)) }
  }
  if (isPicNodeId(nodeId)) {
    return { nodeId, sectionPath, pic: wrapResolve(() => resolvePicInDoc(session.doc, nodeId)) }
  }
  if (!isParagraphNodeId(nodeId)) {
    throw new PatchError(`요청한 nodeId가 문서에 없거나 형식이 올바르지 않습니다: ${nodeId}`)
  }
  return { nodeId, sectionPath, para: wrapResolve(() => resolveParagraphInDoc(session.doc, sectionPath, nodeId)) }
}

function resolveCreateTableAnchor(batch: PatchBatch, nodeId: string): ResolvedTarget {
  const target = resolveTarget(batch, nodeId)
  if (target.para) return target
  if (target.table) {
    return { ...target, para: paragraphContainingTable(target.table) }
  }
  if (target.cell) {
    const table = ancestor(target.cell, 'tbl')
    if (!table) throw new PatchError(`셀의 표를 찾을 수 없습니다: ${nodeId}`)
    return { ...target, para: paragraphContainingTable(table), table }
  }
  throw new PatchError(`표 삽입 기준 문단을 찾을 수 없습니다: ${nodeId}`)
}

function resolveOpTarget(batch: PatchBatch, op: PatchOp): ResolvedTarget {
  if (op.type === 'fill_table_cell') {
    const nodeId = resolveFillNodeId(batch, op)
    op.nodeId = nodeId
    return resolveTarget(batch, nodeId)
  }
  if (op.type === 'drop_guides') {
    const nodeId = op.nodeIds?.[0]
    if (!nodeId) {
      const sectionPath = firstSectionPath(batch.pkg)
      sessionFor(batch, sectionPath)
      return { nodeId: 'drop_guides', sectionPath }
    }
    return resolveTarget(batch, nodeId)
  }
  if (isSectionScopedOp(op)) {
    const sectionPath = sectionPathFromIndex(batch.pkg, op.sectionIndex)
    sessionFor(batch, sectionPath)
    return { nodeId: sectionTargetNodeId(sectionPath), sectionPath }
  }
  const nodeId = targetNodeId(op)
  if (!nodeId) throw new PatchError('패치 대상 nodeId가 없습니다.')
  if (op.type === 'create_table') return resolveCreateTableAnchor(batch, nodeId)
  return resolveTarget(batch, nodeId)
}

function openBatch(pkg: HwpxPackage, ops: PatchOp[]): PatchBatch {
  const batch: PatchBatch = { pkg, sessions: new Map(), targets: [], headerDirty: false }
  for (const op of ops) {
    if (isSectionScopedOp(op)) {
      sessionFor(batch, sectionPathFromIndex(pkg, op.sectionIndex))
      continue
    }
    const nodeId = targetNodeId(op)
    if (nodeId && /^sec\d+/.test(nodeId)) sessionFor(batch, sectionPathFromNodeId(pkg, nodeId))
    else sessionFor(batch, firstSectionPath(pkg))
  }
  batch.targets = ops.map((op) => resolveOpTarget(batch, op))
  return batch
}

function headerDocFor(batch: PatchBatch): XmlDocument {
  if (batch.headerDoc) return batch.headerDoc
  const header = batch.pkg.get('Contents/header.xml')
  if (!header) throw new PatchError('Contents/header.xml 이 없습니다.')
  try {
    batch.headerDoc = parseHeaderXml(header.data.toString('utf8'))
  } catch (error) {
    throw error instanceof PatchError ? error : new PatchError(error instanceof Error ? error.message : String(error))
  }
  return batch.headerDoc
}

function liveHeaderXml(batch: PatchBatch): string {
  if (batch.headerDoc) return serializeHeaderXml(batch.headerDoc)
  const header = batch.pkg.get('Contents/header.xml')
  return header ? header.data.toString('utf8') : ''
}

function flushBatch(batch: PatchBatch): void {
  for (const session of batch.sessions.values()) {
    if (!session.dirty) continue
    batch.pkg.setData(session.path, serializeXml(session.doc))
    session.dirty = false
  }
  if (batch.headerDirty && batch.headerDoc) {
    syncHeaderCounts(batch.headerDoc)
    batch.pkg.setData('Contents/header.xml', serializeHeaderXml(batch.headerDoc))
    batch.headerDirty = false
  }
}

function liveSectionXml(batch: PatchBatch, sectionPath: string): string {
  const session = batch.sessions.get(sectionPath)
  return session ? serializeXml(session.doc) : batch.pkg.getText(sectionPath)
}

function requireAttached(target: ResolvedTarget, doc: XmlDocument): void {
  if (target.nodeId === 'drop_guides' || target.nodeId.endsWith(':section')) return
  const el = target.para ?? target.cell ?? target.table ?? target.pic
  if (!el || !isAttached(el, doc)) {
    throw new PatchError(`대상 노드가 이미 삭제되었습니다: ${target.nodeId}`)
  }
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

function writeReplacementIntoTextNode(t: XmlElement, prefix: string, replacement: string, suffix: string): void {
  const doc = t.ownerDocument
  if (!doc) throw new PatchError('텍스트 노드의 문서를 확인할 수 없습니다.')
  const lines = replacement.split('\n')
  t.textContent = prefix + (lines[0] ?? '')
  let anchor: XmlElement = t
  for (let i = 1; i < lines.length; i++) {
    const br = doc.createElement('hp:lineBreak')
    insertAfter(anchor, br)
    const next = doc.createElement('hp:t')
    next.textContent = lines[i] ?? ''
    insertAfter(br, next)
    anchor = next
  }
  if (suffix) anchor.textContent = `${anchor.textContent ?? ''}${suffix}`
}

function replaceDirectText(para: XmlElement, oldText: string, newText: string): void {
  const needle = sanitizeXmlText(oldText)
  const replacement = sanitizeXmlText(newText)
  const texts = directTextNodes(para)
  const joined = texts.map((t) => t.textContent ?? '').join('')
  const start = joined.indexOf(needle)
  if (start < 0) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${oldText}`)
  const end = start + needle.length

  const overlaps: Array<{ t: XmlElement; cur: string; nodeStart: number }> = []
  let cursor = 0
  for (const t of texts) {
    const cur = t.textContent ?? ''
    const nodeStart = cursor
    const nodeEnd = cursor + cur.length
    cursor = nodeEnd
    if (nodeEnd <= start || nodeStart >= end) continue
    overlaps.push({ t, cur, nodeStart })
  }
  if (overlaps.length === 0) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${oldText}`)

  const first = overlaps[0]
  const last = overlaps[overlaps.length - 1]
  const firstLocalStart = Math.max(0, start - first.nodeStart)
  const firstLocalEnd = Math.min(first.cur.length, end - first.nodeStart)
  const prefix = first.cur.slice(0, firstLocalStart)
  const suffix = overlaps.length === 1 ? first.cur.slice(firstLocalEnd) : ''
  writeReplacementIntoTextNode(first.t, prefix, replacement, suffix)

  for (let i = 1; i < overlaps.length; i++) {
    const item = overlaps[i]
    if (item.t === last.t) {
      const localEnd = Math.min(item.cur.length, end - item.nodeStart)
      item.t.textContent = item.cur.slice(localEnd)
    } else {
      item.t.textContent = ''
    }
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

function nextImageIdentity(pkg: HwpxPackage, ext: string, batch?: PatchBatch): { fileName: string; itemId: string; instId: string } {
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
    const xml = batch ? liveSectionXml(batch, section) : pkg.getText(section)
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

const NUMBERED_CAPTURE_MARK = 'numbered'
const NUMBERED_CAPTURE_COMMENT = 'han-editer:numbered'
const WIREFRAME_EXISTING_COMMENT = 'han-editer:wireframe-existing'
const WIREFRAME_CHANGED_COMMENT = 'han-editer:wireframe-changed'

type ImageMark = 'numbered' | 'wireframe-existing' | 'wireframe-changed'

function imageMarkComment(mark: ImageMark): string {
  if (mark === 'wireframe-existing') return WIREFRAME_EXISTING_COMMENT
  if (mark === 'wireframe-changed') return WIREFRAME_CHANGED_COMMENT
  return NUMBERED_CAPTURE_COMMENT
}

function preservedShapeCommentBody(existing: string, mark: string): string {
  return existing
    .replaceAll(mark, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/g, '')
    .replace(/^\n+|\n+$/g, '')
}

function markedShapeComment(existing: string, mark: ImageMark): string {
  const token = imageMarkComment(mark)
  const kept = preservedShapeCommentBody(existing, token)
  return kept ? `${kept} ${token}` : token
}

function insertImageMark(op: Extract<PatchOp, { type: 'insert_image' }>): ImageMark | null {
  if (op.wireframe === 'existing') return 'wireframe-existing'
  if (op.wireframe === 'changed') return 'wireframe-changed'
  if (op.numberedCapture) return 'numbered'
  return null
}

function buildPicXml(itemId: string, width: number, height: number, instId: string, mark: ImageMark | null = null, shapeComment = ''): string {
  const comment = mark ? `<hp:shapeComment>${escapeXml(markedShapeComment(shapeComment, mark))}</hp:shapeComment>` : ''
  return `<hp:pic id="${instId}" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${instId}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${width}" height="${height}"/><hp:curSz width="${width}" height="${height}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${Math.round(width / 2)}" centerY="${Math.round(height / 2)}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${width}" y="0"/><hc:pt2 x="${width}" y="${height}"/><hc:pt3 x="0" y="${height}"/></hp:imgRect><hp:imgClip left="0" right="${width}" top="0" bottom="${height}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${width}" dimheight="${height}"/><hc:img binaryItemIDRef="${itemId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${comment}</hp:pic>`
}

function registerManifestItem(hpf: string, itemId: string, href: string, mime: string): string {
  if (hpf.includes(`id="${itemId}"`)) throw new PatchError(`content.hpf 에 이미 ${itemId} 가 있습니다.`)
  const item = `<opf:item id="${itemId}" href="${href}" media-type="${mime}" isEmbeded="1"/>`
  if (hpf.includes('</opf:manifest>')) return hpf.replace('</opf:manifest>', `${item}</opf:manifest>`)
  throw new PatchError('Contents/content.hpf 에 opf:manifest 가 없습니다.')
}

function currentTargetText(target: ResolvedTarget): string {
  if (target.cell) return cellDirectText(target.cell)
  if (target.para) return paragraphDirectText(target.para)
  if (target.table) return `table:${target.nodeId}`
  if (target.pic) return `pic:${target.nodeId}`
  if (target.nodeId === 'drop_guides' || target.nodeId.endsWith(':section')) return ''
  throw new PatchError(`대상 노드를 찾을 수 없습니다: ${target.nodeId}`)
}

function headerStyles(pkg: HwpxPackage, batch?: PatchBatch) {
  if (batch) return parseCharProperties(liveHeaderXml(batch))
  const header = pkg.get('Contents/header.xml')
  return parseCharProperties(header ? header.data.toString('utf8') : '')
}

function tableDirectRows(tbl: XmlElement): XmlElement[] {
  return childElements(tbl, 'tr')
}

function rowDirectCells(tr: XmlElement): XmlElement[] {
  return childElements(tr, 'tc')
}

function cellAddrOf(cell: XmlElement): { row: number; col: number } {
  const addr = descendants(cell, 'cellAddr')[0]
  return {
    row: Number(addr ? attr(addr, 'rowAddr', '0') : '0'),
    col: Number(addr ? attr(addr, 'colAddr', '0') : '0')
  }
}

function cellSpanOf(cell: XmlElement): { rowSpan: number; colSpan: number } {
  const span = descendants(cell, 'cellSpan')[0]
  return {
    rowSpan: Number(span ? attr(span, 'rowSpan', '1') : '1'),
    colSpan: Number(span ? attr(span, 'colSpan', '1') : '1')
  }
}

function neighborStyleSource(table: XmlElement, cell: XmlElement): XmlElement | null {
  const { row, col } = cellAddrOf(cell)
  const cells = descendants(table, 'tc').filter((tc) => ancestor(tc, 'tbl') === table && tc !== cell)
  const sameCol = cells
    .filter((tc) => cellAddrOf(tc).col === col && cellDirectText(tc).trim() && !isGuideText(cellDirectText(tc)))
    .sort((a, b) => Math.abs(cellAddrOf(a).row - row) - Math.abs(cellAddrOf(b).row - row))
  if (sameCol[0]) return sameCol[0]
  const sameRow = cells
    .filter((tc) => cellAddrOf(tc).row === row && cellDirectText(tc).trim() && !isGuideText(cellDirectText(tc)))
    .sort((a, b) => Math.abs(cellAddrOf(a).col - col) - Math.abs(cellAddrOf(b).col - col))
  return sameRow[0] ?? null
}

function inheritEmptyCellStyles(cell: XmlElement): void {
  const paras = cellDirectParagraphs(cell)
  if (paras.length === 0) return
  const empty = cellDirectText(cell).trim() === ''
  if (!empty) return
  const needsInherit = paras.some((para) => !paragraphHasExplicitStyle(para) || paragraphIsEmptyRun(para))
  if (!needsInherit) return
  const table = ancestor(cell, 'tbl')
  if (!table) return
  const neighbor = neighborStyleSource(table, cell)
  if (!neighbor) return
  const sourcePara = cellDirectParagraphs(neighbor)[0]
  if (!sourcePara) return
  const charPr = paragraphCharPrId(sourcePara) || '0'
  const paraPr = attr(sourcePara, 'paraPrIDRef', '0')
  for (const para of paras) {
    applyCharPrToParagraph(para, charPr)
    applyParaPrToParagraph(para, paraPr)
  }
}

function normalizeGuideStyles(batch: PatchBatch, para: XmlElement, previousText: string): void {
  const styles = headerStyles(batch.pkg, batch)
  const previousWasGuide = isGuideText(previousText)
  const hasGuideRun = directRuns(para).some((run) => {
    const style = styles.get(attr(run, 'charPrIDRef'))
    return Boolean(style && (style.italic || style.textColor !== '#000000') && !style.bold && !style.underline)
  })
  if (!previousWasGuide && !hasGuideRun) return
  const bodyId = findBodyCharPrId(styles)
  if (!bodyId) return
  applyBodyCharPrToGuideRuns(para, styles, bodyId, previousWasGuide)
}

function previewResolvedOp(batch: PatchBatch, op: PatchOp, target: ResolvedTarget): PatchPreview {
  const session = sessionFor(batch, target.sectionPath)
  requireAttached(target, session.doc)

  if (op.type === 'fill_table_cell') {
    if (!target.cell) throw new PatchError(`셀을 찾을 수 없습니다: ${op.nodeId ?? op.label ?? ''}`)
    return {
      op,
      nodeId: target.nodeId,
      before: cellDirectText(target.cell),
      after: plannedFilledCellText(cellDirectParagraphs(target.cell), sanitizeXmlText(op.newText))
    }
  }
  if (op.type === 'append_table_row') {
    if (!target.table) throw new PatchError(`표를 찾을 수 없습니다: ${op.tableId}`)
    return { op, nodeId: op.tableId, before: `rows=${attr(target.table, 'rowCnt', '0')}`, after: op.cells.join(' | ') }
  }
  if (op.type === 'drop_guides') {
    return { op, nodeId: target.nodeId, before: currentTargetText(target), after: '' }
  }
  if (op.type === 'replace_text' || op.type === 'update_paragraph' || op.type === 'delete_paragraph') {
    const before = currentTargetText(target)
    if (op.type === 'replace_text') {
      if (!before.includes(op.oldText)) {
        throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${op.oldText}`)
      }
      return { op, nodeId: op.nodeId, before, after: before.replace(op.oldText, op.newText) }
    }
    if (op.type === 'update_paragraph') return { op, nodeId: op.nodeId, before, after: sanitizeXmlText(op.newText) }
    return { op, nodeId: op.nodeId, before, after: '' }
  }
  if (op.type === 'insert_paragraph') {
    if (!target.para) throw new PatchError(`기준 문단을 찾을 수 없습니다: ${op.afterNodeId}`)
    return { op, nodeId: op.afterNodeId, before: paragraphDirectText(target.para), after: sanitizeXmlText(op.text) }
  }
  if (op.type === 'insert_image') {
    return { op, nodeId: op.targetNodeId, before: '', after: op.caption ?? '[이미지]' }
  }
  if (op.type === 'set_text_style') {
    return previewSetTextStyle(batch, target, op)
  }
  if (op.type === 'create_table') {
    return previewCreateTable(target, op)
  }
  if (op.type === 'set_page_number') {
    return previewSetPageNumber(batch, target, op)
  }
  if (op.type === 'set_alignment') {
    return previewSetAlignment(batch, target, op)
  }
  if (op.type === 'set_page_margins') {
    return previewSetPageMargins(batch, target, op)
  }
  throw new PatchError('지원하지 않는 패치입니다.')
}

function wrapParaStyleError<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof ParaStyleError) throw new PatchError(error.message)
    throw error
  }
}

function mmToPageHwp(mm: number): number {
  return Math.round(mm * 283.465)
}

function requireMarginMm(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PatchError(`${label} 는 유한한 숫자여야 합니다: ${String(value)}`)
  }
  if (value < MARGIN_MM_MIN || value > MARGIN_MM_MAX) {
    throw new PatchError(`${label} 는 ${MARGIN_MM_MIN}~${MARGIN_MM_MAX}mm 범위여야 합니다: ${value}`)
  }
  return value
}

function summarizePageNumber(pageNum: XmlElement | null): string {
  if (!pageNum) return '(페이지 번호 없음)'
  return `pos=${attr(pageNum, 'pos', 'BOTTOM_CENTER')}; formatType=${attr(pageNum, 'formatType', 'DIGIT')}; sideChar=${attr(pageNum, 'sideChar', '')}`
}

function findSectionPageNum(doc: XmlDocument): XmlElement | null {
  return descendants(doc, 'pageNum')[0] ?? null
}

function validatePageNumberOp(op: SetPageNumberOp): {
  enabled: boolean
  pos?: PageNumberPos
  formatType?: string
  sideChar?: string
} {
  if (op.enabled !== undefined && typeof op.enabled !== 'boolean') {
    throw new PatchError(`enabled 는 boolean 이어야 합니다: ${String(op.enabled)}`)
  }
  const enabled = op.enabled !== false
  if (!enabled) return { enabled: false }
  if (op.pos !== undefined && !(PAGE_NUMBER_POSITIONS as readonly string[]).includes(op.pos)) {
    throw new PatchError(`pos 가 올바르지 않습니다: ${String(op.pos)}`)
  }
  if (op.formatType !== undefined) {
    if (typeof op.formatType !== 'string' || !PAGE_NUMBER_FORMAT_RE.test(op.formatType)) {
      throw new PatchError(`formatType 이 올바르지 않습니다: ${String(op.formatType)}`)
    }
  }
  if (op.sideChar !== undefined && typeof op.sideChar !== 'string') {
    throw new PatchError(`sideChar 는 문자열이어야 합니다: ${String(op.sideChar)}`)
  }
  return {
    enabled: true,
    pos: op.pos,
    formatType: op.formatType,
    sideChar: op.sideChar
  }
}

function applyPageNumAttrs(pageNum: XmlElement, patch: { pos?: PageNumberPos; formatType?: string; sideChar?: string }, inserting: boolean): void {
  pageNum.setAttribute('pos', patch.pos ?? (inserting ? 'BOTTOM_CENTER' : attr(pageNum, 'pos', 'BOTTOM_CENTER')))
  pageNum.setAttribute('formatType', patch.formatType ?? (inserting ? 'DIGIT' : attr(pageNum, 'formatType', 'DIGIT')))
  pageNum.setAttribute('sideChar', patch.sideChar ?? (inserting ? '' : attr(pageNum, 'sideChar', '')))
}

function firstSectionRun(doc: XmlDocument): XmlElement {
  const para = descendants(doc, 'p').find((p) => !ancestor(p, 'header') && !ancestor(p, 'footer') && !ancestor(p, 'tc'))
  if (!para) throw new PatchError('구역에 본문 문단이 없습니다.')
  const run = directRuns(para)[0]
  if (!run) throw new PatchError('구역 첫 문단에 hp:run이 없습니다.')
  return run
}

function insertPageNumber(doc: XmlDocument, patch: { pos?: PageNumberPos; formatType?: string; sideChar?: string }): XmlElement {
  const run = firstSectionRun(doc)
  const ctrl = doc.createElement('hp:ctrl')
  const pageNum = doc.createElement('hp:pageNum')
  applyPageNumAttrs(pageNum, patch, true)
  ctrl.appendChild(pageNum)
  const ctrls = childElements(run, 'ctrl')
  const lastCtrl = ctrls[ctrls.length - 1]
  const secPr = childElements(run, 'secPr')[0]
  if (lastCtrl) insertAfter(lastCtrl, ctrl)
  else if (secPr) insertAfter(secPr, ctrl)
  else if (run.firstChild) run.insertBefore(ctrl, run.firstChild)
  else run.appendChild(ctrl)
  return pageNum
}

function removePageNumbers(doc: XmlDocument): void {
  for (const pageNum of descendants(doc, 'pageNum')) {
    const ctrl = ancestor(pageNum, 'ctrl')
    pageNum.parentNode?.removeChild(pageNum)
    if (ctrl && childElements(ctrl).length === 0 && !(ctrl.textContent ?? '').trim()) {
      ctrl.parentNode?.removeChild(ctrl)
    }
  }
}

function previewSetPageNumber(batch: PatchBatch, target: ResolvedTarget, op: SetPageNumberOp): PatchPreview {
  const patch = validatePageNumberOp(op)
  const session = sessionFor(batch, target.sectionPath)
  const before = summarizePageNumber(findSectionPageNum(session.doc))
  if (!patch.enabled) return { op, nodeId: target.nodeId, before, after: '(페이지 번호 없음)' }
  const current = findSectionPageNum(session.doc)
  const after = [
    `pos=${patch.pos ?? (current ? attr(current, 'pos', 'BOTTOM_CENTER') : 'BOTTOM_CENTER')}`,
    `formatType=${patch.formatType ?? (current ? attr(current, 'formatType', 'DIGIT') : 'DIGIT')}`,
    `sideChar=${patch.sideChar ?? (current ? attr(current, 'sideChar', '') : '')}`
  ].join('; ')
  return { op, nodeId: target.nodeId, before, after }
}

function applySetPageNumber(batch: PatchBatch, target: ResolvedTarget, op: SetPageNumberOp): DocumentChange {
  const patch = validatePageNumberOp(op)
  const session = sessionFor(batch, target.sectionPath)
  const before = summarizePageNumber(findSectionPageNum(session.doc))
  if (!patch.enabled) {
    removePageNumbers(session.doc)
    return { nodeId: target.nodeId, kind: 'deleted', before, after: '(페이지 번호 없음)' }
  }
  const existing = descendants(session.doc, 'pageNum')
  if (existing.length > 0) {
    for (const pageNum of existing) applyPageNumAttrs(pageNum, patch, false)
  } else {
    insertPageNumber(session.doc, patch)
  }
  return { nodeId: target.nodeId, kind: existing.length > 0 ? 'modified' : 'added', before, after: summarizePageNumber(findSectionPageNum(session.doc)) }
}

function alignmentTargetParagraphs(target: ResolvedTarget): XmlElement[] {
  if (target.cell) {
    const paras = cellDirectParagraphs(target.cell)
    if (paras.length === 0) throw new PatchError(`셀에 문단이 없습니다: ${target.nodeId}`)
    return paras
  }
  if (target.para) return [target.para]
  throw new PatchError(`정렬 대상 문단/셀을 찾을 수 없습니다: ${target.nodeId}`)
}

function objectPos(el: XmlElement): XmlElement {
  const existing = childElements(el, 'pos')[0]
  if (existing) return existing
  const doc = el.ownerDocument
  if (!doc) throw new PatchError('개체의 문서를 확인할 수 없습니다.')
  const pos = doc.createElement('hp:pos')
  pos.setAttribute('treatAsChar', '0')
  pos.setAttribute('affectLSpacing', '0')
  pos.setAttribute('flowWithText', '1')
  pos.setAttribute('allowOverlap', '0')
  pos.setAttribute('holdAnchorAndSO', '0')
  pos.setAttribute('vertRelTo', 'PARA')
  pos.setAttribute('horzRelTo', 'PARA')
  pos.setAttribute('vertAlign', 'TOP')
  pos.setAttribute('horzAlign', 'LEFT')
  pos.setAttribute('vertOffset', '0')
  pos.setAttribute('horzOffset', '0')
  el.appendChild(pos)
  return pos
}

function wrappingParagraph(el: XmlElement): XmlElement {
  const para = ancestor(el, 'p')
  if (!para) throw new PatchError('개체를 포함한 문단을 찾을 수 없습니다.')
  return para
}

function applyParaAlignment(batch: PatchBatch, paras: XmlElement[], alignment: Alignment): void {
  const header = headerDocFor(batch)
  const headerBefore = serializeHeaderXml(header)
  const cache = new Map<string, string>()
  for (const para of paras) {
    const sourceId = attr(para, 'paraPrIDRef', '0')
    let nextId = cache.get(sourceId)
    if (!nextId) {
      nextId = wrapParaStyleError(() => ensureAlignedParaPr(header, sourceId, alignment)).id
      cache.set(sourceId, nextId)
    }
    para.setAttribute('paraPrIDRef', nextId)
    stripLineseg(para)
  }
  if (serializeHeaderXml(header) !== headerBefore) batch.headerDirty = true
}

function previewSetAlignment(batch: PatchBatch, target: ResolvedTarget, op: SetAlignmentOp): PatchPreview {
  const alignment = wrapParaStyleError(() => validateAlignment(op.alignment))
  if (target.table || target.pic) {
    const el = target.table ?? target.pic!
    const pos = childElements(el, 'pos')[0]
    const before = pos ? attr(pos, 'horzAlign', 'LEFT') : 'LEFT'
    return { op, nodeId: op.nodeId, before: `horzAlign=${before}`, after: `horzAlign=${alignment}` }
  }
  const header = headerDocFor(batch)
  const paras = alignmentTargetParagraphs(target)
  const before = wrapParaStyleError(() => readParaAlign(header, attr(paras[0], 'paraPrIDRef', '0')))
  return { op, nodeId: op.nodeId, before: `align=${before || '?'}`, after: `align=${alignment}` }
}

function applySetAlignment(batch: PatchBatch, target: ResolvedTarget, op: SetAlignmentOp): DocumentChange {
  const alignment = wrapParaStyleError(() => validateAlignment(op.alignment))
  if (target.table || target.pic) {
    const el = target.table ?? target.pic!
    const pos = objectPos(el)
    const before = attr(pos, 'horzAlign', 'LEFT')
    pos.setAttribute('horzAlign', alignment)
    if (attr(pos, 'treatAsChar') === '1') {
      applyParaAlignment(batch, [wrappingParagraph(el)], alignment)
    }
    return { nodeId: op.nodeId, kind: 'modified', before: `horzAlign=${before}`, after: `horzAlign=${alignment}` }
  }
  const header = headerDocFor(batch)
  const paras = alignmentTargetParagraphs(target)
  const before = wrapParaStyleError(() => readParaAlign(header, attr(paras[0], 'paraPrIDRef', '0')))
  applyParaAlignment(batch, paras, alignment)
  return { nodeId: op.nodeId, kind: 'modified', before: `align=${before || '?'}`, after: `align=${alignment}` }
}

function sectionMarginEl(doc: XmlDocument): XmlElement {
  const pagePr = descendants(doc, 'pagePr')[0]
  const margin = pagePr ? childElements(pagePr, 'margin')[0] : descendants(doc, 'margin')[0]
  if (!margin) throw new PatchError('구역에 hp:margin 이 없습니다.')
  return margin
}

function summarizeMargins(margin: XmlElement): string {
  return ['top', 'bottom', 'left', 'right', 'header', 'footer']
    .map((key) => `${key}=${attr(margin, key, '0')}`)
    .join('; ')
}

function validatePageMarginsOp(op: SetPageMarginsOp): Partial<Record<'top' | 'bottom' | 'left' | 'right' | 'header' | 'footer', number>> {
  const next: Partial<Record<'top' | 'bottom' | 'left' | 'right' | 'header' | 'footer', number>> = {}
  if (op.topMm !== undefined) next.top = mmToPageHwp(requireMarginMm(op.topMm, 'topMm'))
  if (op.bottomMm !== undefined) next.bottom = mmToPageHwp(requireMarginMm(op.bottomMm, 'bottomMm'))
  if (op.leftMm !== undefined) next.left = mmToPageHwp(requireMarginMm(op.leftMm, 'leftMm'))
  if (op.rightMm !== undefined) next.right = mmToPageHwp(requireMarginMm(op.rightMm, 'rightMm'))
  if (op.headerMm !== undefined) next.header = mmToPageHwp(requireMarginMm(op.headerMm, 'headerMm'))
  if (op.footerMm !== undefined) next.footer = mmToPageHwp(requireMarginMm(op.footerMm, 'footerMm'))
  if (Object.keys(next).length === 0) throw new PatchError('set_page_margins 에는 변경할 여백이 하나 이상 필요합니다.')
  return next
}

function previewSetPageMargins(batch: PatchBatch, target: ResolvedTarget, op: SetPageMarginsOp): PatchPreview {
  const patch = validatePageMarginsOp(op)
  const session = sessionFor(batch, target.sectionPath)
  const margin = sectionMarginEl(session.doc)
  const after = { ...Object.fromEntries(['top', 'bottom', 'left', 'right', 'header', 'footer'].map((key) => [key, attr(margin, key, '0')])), ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, String(v)])) }
  return {
    op,
    nodeId: target.nodeId,
    before: summarizeMargins(margin),
    after: ['top', 'bottom', 'left', 'right', 'header', 'footer'].map((key) => `${key}=${after[key]}`).join('; ')
  }
}

function applySetPageMargins(batch: PatchBatch, target: ResolvedTarget, op: SetPageMarginsOp): DocumentChange {
  const patch = validatePageMarginsOp(op)
  const session = sessionFor(batch, target.sectionPath)
  const margin = sectionMarginEl(session.doc)
  const before = summarizeMargins(margin)
  for (const [key, value] of Object.entries(patch)) {
    margin.setAttribute(key, String(value))
  }
  return { nodeId: target.nodeId, kind: 'modified', before, after: summarizeMargins(margin) }
}

function wrapStyleError<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof CharStyleError) throw new PatchError(error.message)
    throw error
  }
}

function styleTargetParagraphs(target: ResolvedTarget): XmlElement[] {
  if (target.cell) {
    const paras = cellDirectParagraphs(target.cell)
    if (paras.length === 0) throw new PatchError(`셀에 문단이 없습니다: ${target.nodeId}`)
    return paras
  }
  if (target.para) return [target.para]
  throw new PatchError(`서식 대상 문단/셀을 찾을 수 없습니다: ${target.nodeId}`)
}

function firstRunCharPrId(paras: XmlElement[]): string {
  for (const para of paras) {
    const run = directRuns(para)[0]
    if (run) return attr(run, 'charPrIDRef', '0')
  }
  return '0'
}

function previewSetTextStyle(batch: PatchBatch, target: ResolvedTarget, op: SetTextStyleOp): PatchPreview {
  const patch = wrapStyleError(() => validateTextStylePatch(op))
  const header = headerDocFor(batch)
  const paras = styleTargetParagraphs(target)
  const beforeStyle = wrapStyleError(() => readCharStyle(header, firstRunCharPrId(paras)))
  const afterStyle = {
    ...beforeStyle,
    fontName: patch.fontName ?? beforeStyle.fontName,
    fontSizePt: patch.fontSizePt ?? beforeStyle.fontSizePt,
    bold: patch.bold ?? beforeStyle.bold,
    italic: patch.italic ?? beforeStyle.italic,
    underline: patch.underline ?? beforeStyle.underline,
    textColor: patch.textColor ?? beforeStyle.textColor
  }
  return {
    op,
    nodeId: op.nodeId,
    before: summarizeCharStyle(beforeStyle),
    after: summarizeCharStyle(afterStyle)
  }
}

function applySetTextStyle(batch: PatchBatch, target: ResolvedTarget, op: SetTextStyleOp): DocumentChange {
  const patch = wrapStyleError(() => validateTextStylePatch(op))
  const header = headerDocFor(batch)
  const headerBefore = serializeHeaderXml(header)
  const paras = styleTargetParagraphs(target)
  const before = wrapStyleError(() => summarizeCharStyle(readCharStyle(header, firstRunCharPrId(paras))))
  const cache = new Map<string, string>()

  for (const para of paras) {
    const runs = directRuns(para)
    if (runs.length === 0) throw new PatchError(`문단에 hp:run이 없습니다: ${target.nodeId}`)
    for (const run of runs) {
      const sourceId = attr(run, 'charPrIDRef', '0')
      let nextId = cache.get(sourceId)
      if (!nextId) {
        const ensured = wrapStyleError(() => ensureStyledCharPr(header, sourceId, patch))
        nextId = ensured.id
        cache.set(sourceId, nextId)
      }
      run.setAttribute('charPrIDRef', nextId)
    }
    stripLineseg(para)
  }
  if (serializeHeaderXml(header) !== headerBefore) batch.headerDirty = true

  const after = wrapStyleError(() => summarizeCharStyle(readCharStyle(header, firstRunCharPrId(paras))))
  return { nodeId: op.nodeId, kind: 'modified', before, after }
}

function requirePositiveInt(value: unknown, label: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new PatchError(`${label} 는 1 이상의 정수여야 합니다: ${String(value)}`)
  }
  if (value > max) throw new PatchError(`${label} 는 ${max} 이하여야 합니다: ${value}`)
  return value
}

function validateCreateTableOp(op: CreateTableOp): { rows: number; cols: number; position: 'before' | 'after'; headers: string[]; cells: string[][] } {
  const rows = requirePositiveInt(op.rows, 'rows', MAX_TABLE_ROWS)
  const cols = requirePositiveInt(op.cols, 'cols', MAX_TABLE_COLS)
  if (rows * cols > 400) throw new PatchError(`표 셀 수가 너무 많습니다: ${rows}x${cols}`)
  const position = op.position ?? 'after'
  if (position !== 'before' && position !== 'after') {
    throw new PatchError(`position 은 before 또는 after 여야 합니다: ${String(op.position)}`)
  }
  const headers = op.headers ?? []
  if (op.headers) {
    if (!Array.isArray(op.headers) || op.headers.length !== cols) {
      throw new PatchError(`headers 길이는 cols(${cols})와 같아야 합니다.`)
    }
  }
  const cells = op.cells ?? []
  if (op.cells) {
    if (!Array.isArray(op.cells)) throw new PatchError('cells 는 2차원 배열이어야 합니다.')
    const maxDataRows = headers.length > 0 ? rows - 1 : rows
    if (cells.length > maxDataRows) {
      throw new PatchError(`cells 행 수가 표 크기를 초과합니다. 허용 ${maxDataRows}행, 입력 ${cells.length}행.`)
    }
    for (const [i, row] of cells.entries()) {
      if (!Array.isArray(row) || row.length !== cols) {
        throw new PatchError(`cells[${i}] 길이는 cols(${cols})와 같아야 합니다.`)
      }
    }
  }
  return { rows, cols, position, headers, cells }
}

function tablePreviewText(op: CreateTableOp): string {
  const { rows, cols, headers, cells } = validateCreateTableOp(op)
  const lines: string[] = [`표 ${rows}x${cols}`]
  if (headers.length) lines.push(headers.map((h) => sanitizeXmlText(h)).join(' | '))
  for (const row of cells) lines.push(row.map((c) => sanitizeXmlText(c)).join(' | '))
  return lines.join(' / ')
}

function previewCreateTable(target: ResolvedTarget, op: CreateTableOp): PatchPreview {
  if (!target.para) throw new PatchError(`표 삽입 기준 문단을 찾을 수 없습니다: ${op.targetNodeId}`)
  return {
    op,
    nodeId: op.targetNodeId,
    before: paragraphDirectText(target.para),
    after: tablePreviewText(op)
  }
}

function bodyAvailableWidth(doc: XmlDocument): number {
  const pagePr = descendants(doc, 'pagePr')[0]
  const margin = pagePr ? childElements(pagePr, 'margin')[0] : null
  if (pagePr && margin) {
    const width = Number(attr(pagePr, 'width', '0'))
    const left = Number(attr(margin, 'left', '0'))
    const right = Number(attr(margin, 'right', '0'))
    const available = width - left - right
    if (Number.isFinite(available) && available > 0) return available
  }
  for (const tbl of descendants(doc, 'tbl')) {
    const sz = childElements(tbl, 'sz')[0]
    const width = Number(sz ? attr(sz, 'width', '0') : '0')
    if (Number.isFinite(width) && width > 0) return width
  }
  return DEFAULT_BODY_WIDTH
}

function distributeWidths(total: number, cols: number): number[] {
  const base = Math.floor(total / cols)
  const widths = Array.from({ length: cols }, () => Math.max(1, base))
  let used = widths.reduce((sum, w) => sum + w, 0)
  let i = cols - 1
  while (used < total && i >= 0) {
    widths[i] += 1
    used += 1
    i -= 1
  }
  return widths
}

function nextTableIdentity(batch: PatchBatch): string {
  const used = new Set<number>()
  for (const section of batch.pkg.sectionPaths()) {
    const xml = liveSectionXml(batch, section)
    for (const m of xml.matchAll(/\bid="(\d+)"/g)) used.add(Number(m[1]))
  }
  let n = 1
  while (used.has(n)) n += 1
  return String(n)
}

function cellTextAt(row: number, col: number, headers: string[], cells: string[][]): string {
  if (headers.length > 0 && row === 0) return headers[col] ?? ''
  const dataRow = headers.length > 0 ? row - 1 : row
  return cells[dataRow]?.[col] ?? ''
}

function buildTableXml(opts: {
  tableId: string
  rows: number
  cols: number
  widths: number[]
  headers: string[]
  cells: string[][]
  borderFillIDRef: string
  charPrIDRef: string
  paraPrIDRef: string
  styleIDRef: string
  nextParaId: () => string
  nextSubListId: () => string
}): string {
  const totalWidth = opts.widths.reduce((sum, w) => sum + w, 0)
  const totalHeight = opts.rows * DEFAULT_ROW_HEIGHT
  const rowsXml: string[] = []
  for (let r = 0; r < opts.rows; r++) {
    const cellsXml: string[] = []
    for (let c = 0; c < opts.cols; c++) {
      const text = escapeXml(sanitizeXmlText(cellTextAt(r, c, opts.headers, opts.cells)).replaceAll('\n', ' '))
      const header = opts.headers.length > 0 && r === 0 ? '1' : '0'
      cellsXml.push(
        `<hp:tc name="" header="${header}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${opts.borderFillIDRef}"><hp:subList id="${opts.nextSubListId()}" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="${opts.nextParaId()}" paraPrIDRef="${opts.paraPrIDRef}" styleIDRef="${opts.styleIDRef}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${opts.charPrIDRef}"><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${opts.widths[c]}" height="${DEFAULT_ROW_HEIGHT}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
      )
    }
    rowsXml.push(`<hp:tr>${cellsXml.join('')}</hp:tr>`)
  }
  return `<hp:tbl id="${opts.tableId}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${opts.rows}" colCnt="${opts.cols}" cellSpacing="0" borderFillIDRef="${opts.borderFillIDRef}" noAdjust="0"><hp:sz width="${totalWidth}" widthRelTo="ABSOLUTE" height="${totalHeight}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rowsXml.join('')}</hp:tbl>`
}

function applyCreateTable(batch: PatchBatch, target: ResolvedTarget, op: CreateTableOp): DocumentChange {
  if (!target.para) throw new PatchError(`표 삽입 기준 문단을 찾을 수 없습니다: ${op.targetNodeId}`)
  const anchorPara = target.para
  const spec = validateCreateTableOp(op)
  const header = headerDocFor(batch)
  const session = sessionFor(batch, target.sectionPath)
  const borderIds = wrapStyleError(() => headerIdSet(header, 'borderFill'))
  const charIds = wrapStyleError(() => headerIdSet(header, 'charPr'))
  const paraIds = wrapStyleError(() => headerIdSet(header, 'paraPr'))
  const styleIds = wrapStyleError(() => headerIdSet(header, 'style'))
  const existingTable = descendants(session.doc, 'tbl')[0]
  const preferredBorder = existingTable ? attr(existingTable, 'borderFillIDRef') : attr(anchorPara, 'paraPrIDRef')
  const borderFillIDRef = wrapStyleError(() => pickExistingId(preferredBorder, borderIds, 'borderFill'))
  const firstRun = directRuns(anchorPara)[0]
  const charPrIDRef = wrapStyleError(() => pickExistingId(firstRun ? attr(firstRun, 'charPrIDRef') : '0', charIds, 'charPr'))
  const paraPrIDRef = wrapStyleError(() => pickExistingId(attr(anchorPara, 'paraPrIDRef', '0'), paraIds, 'paraPr'))
  const styleIDRef = wrapStyleError(() => pickExistingId(attr(anchorPara, 'styleIDRef', '0'), styleIds, 'style'))

  const widths = distributeWidths(bodyAvailableWidth(session.doc), spec.cols)
  let paraSeq = Number(nextParaId(session.doc))
  const usedSub = new Set<string>()
  for (const sub of descendants(session.doc, 'subList')) {
    const id = attr(sub, 'id')
    if (id) usedSub.add(id)
  }
  let subSeq = 1
  const tableXml = buildTableXml({
    tableId: nextTableIdentity(batch),
    rows: spec.rows,
    cols: spec.cols,
    widths,
    headers: spec.headers,
    cells: spec.cells,
    borderFillIDRef,
    charPrIDRef,
    paraPrIDRef,
    styleIDRef,
    nextParaId: () => String(paraSeq++),
    nextSubListId: () => {
      while (usedSub.has(String(subSeq))) subSeq += 1
      const id = String(subSeq)
      usedSub.add(id)
      subSeq += 1
      return id
    }
  })

  const paraId = String(paraSeq++)
  const xmlPara = `<hp:p id="${paraId}" paraPrIDRef="${paraPrIDRef}" styleIDRef="${styleIDRef}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPrIDRef}">${tableXml}<hp:t/></hp:run></hp:p>`
  const holder = parseXml(
    `<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">${xmlPara}</root>`
  )
  const newPara = holder.documentElement?.firstChild
  if (!isElement(newPara)) throw new PatchError('표 문단 XML 생성에 실패했습니다.')
  const parent = anchorPara.parentNode
  if (!parent) throw new PatchError('기준 문단 부모를 찾을 수 없습니다.')
  if (spec.position === 'before') parent.insertBefore(newPara, anchorPara)
  else if (anchorPara.nextSibling) parent.insertBefore(newPara, anchorPara.nextSibling)
  else parent.appendChild(newPara)

  const ordinal = descendants(session.doc, 'p').findIndex((p) => p === newPara)
  return {
    nodeId: `sec${sectionIndexFromNodeId(op.targetNodeId)}:pord:${Math.max(0, ordinal)}`,
    kind: 'added',
    before: '',
    after: tablePreviewText(op)
  }
}

function applyReplaceText(target: ResolvedTarget, op: Extract<PatchOp, { type: 'replace_text' }>): DocumentChange {
  if (target.cell) {
    const before = cellDirectText(target.cell)
    const paras = cellDirectParagraphs(target.cell)
    const para = paras.find((p) => paragraphDirectText(p).includes(op.oldText))
    if (!para) throw new PatchError(`기존 텍스트를 찾지 못했습니다: ${op.oldText}`)
    replaceDirectText(para, op.oldText, op.newText)
    return { nodeId: op.nodeId, kind: 'modified', before, after: cellDirectText(target.cell) }
  }
  if (!target.para) throw new PatchError(`문단을 찾을 수 없습니다: ${op.nodeId}`)
  const before = paragraphDirectText(target.para)
  replaceDirectText(target.para, op.oldText, op.newText)
  return { nodeId: op.nodeId, kind: 'modified', before, after: paragraphDirectText(target.para) }
}

function applyUpdateParagraph(batch: PatchBatch, target: ResolvedTarget, op: Extract<PatchOp, { type: 'update_paragraph' }>): DocumentChange {
  if (!target.para) throw new PatchError(`문단을 찾을 수 없습니다: ${op.nodeId}`)
  if (op.preserveRuns) {
    const readable = readDirectEditParagraph(target.para)
    if (!readable.ok) throw new PatchError(readable.reason)
    const before = readable.text
    if (before === sanitizeXmlText(op.newText)) {
      return { nodeId: op.nodeId, kind: 'modified', before, after: before }
    }
    try {
      writeDirectEditParagraph(target.para, op.newText)
    } catch (error) {
      throw new PatchError(error instanceof Error ? error.message : String(error))
    }
    normalizeGuideStyles(batch, target.para, before)
    const after = readDirectEditParagraph(target.para)
    return { nodeId: op.nodeId, kind: 'modified', before, after: after.ok ? after.text : sanitizeXmlText(op.newText) }
  }
  const before = paragraphDirectText(target.para)
  if (before === sanitizeXmlText(op.newText)) {
    return { nodeId: op.nodeId, kind: 'modified', before, after: before }
  }
  writeDirectText(target.para, op.newText)
  normalizeGuideStyles(batch, target.para, before)
  return { nodeId: op.nodeId, kind: 'modified', before, after: paragraphDirectText(target.para) }
}

function applyBodyStyleToFilledParagraph(batch: PatchBatch, para: XmlElement, previousText: string): void {
  if (!isGuideText(previousText)) return
  const styles = headerStyles(batch.pkg, batch)
  const bodyId = findBodyCharPrId(styles)
  if (!bodyId) return
  for (const run of directRuns(para)) {
    const style = styles.get(attr(run, 'charPrIDRef'))
    if (style && (style.bold || style.underline)) continue
    if (style && isEmphasisCharPr(style) && (style.bold || style.underline)) continue
    if (!style || isFillGuideCharPr(style) || isGuideCharPr(style)) {
      run.setAttribute('charPrIDRef', bodyId)
    }
  }
}

function cloneCellParagraph(batch: PatchBatch, source: XmlElement, doc: XmlDocument, previousText: string): XmlElement {
  const cloned = source.cloneNode(true)
  if (!isElement(cloned)) throw new PatchError('셀 문단 복제에 실패했습니다.')
  cloned.setAttribute('id', nextParaId(doc))
  stripLineseg(cloned)
  applyBodyStyleToFilledParagraph(batch, cloned, previousText)
  return cloned
}

function writeFilledCellParagraphs(
  batch: PatchBatch,
  cell: XmlElement,
  lines: string[],
  previousText: string
): void {
  const doc = cell.ownerDocument
  if (!doc) throw new PatchError('셀 문서를 확인할 수 없습니다.')
  const sub = cellSubList(cell)
  if (!sub) throw new PatchError('셀에 hp:subList가 없습니다.')
  let paras = cellDirectParagraphs(cell)
  if (paras.length === 0) paras = [ensureCellHasParagraph(cell, doc)]
  const template = paras[0]
  const unused = [...paras]
  const nextParas: XmlElement[] = []

  for (const line of lines) {
    const markerIndex = unused.findIndex(
      (para) => isCellLayoutMarker(line) && paragraphDirectText(para).trim() === line.trim()
    )
    if (markerIndex >= 0) {
      const marker = unused.splice(markerIndex, 1)[0]
      stripLineseg(marker)
      nextParas.push(marker)
      continue
    }
    const reuseIndex = unused.findIndex(
      (para) => !isCellLayoutMarker(paragraphDirectText(para)) && !paragraphHasPicture(para)
    )
    const para = reuseIndex >= 0 ? unused.splice(reuseIndex, 1)[0] : cloneCellParagraph(batch, template, doc, previousText)
    if (!para.parentNode) sub.appendChild(para)
    writeDirectText(para, line)
    normalizeGuideStyles(batch, para, previousText)
    applyBodyStyleToFilledParagraph(batch, para, previousText)
    nextParas.push(para)
  }

  const pictureParas = unused.filter((para) => paragraphHasPicture(para))
  for (const picPara of pictureParas) {
    const index = unused.indexOf(picPara)
    if (index >= 0) unused.splice(index, 1)
  }
  const existingPics = pictureParas.filter((para) => paragraphWireframeRole(para) !== 'changed')
  const changedPics = pictureParas.filter((para) => paragraphWireframeRole(para) === 'changed')
  const existingMarkerIndex = nextParas.findIndex(
    (para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<기존화면>'
  )
  if (existingPics.length > 0) {
    const insertAt = existingMarkerIndex >= 0 ? existingMarkerIndex + 1 : nextParas.length
    nextParas.splice(insertAt, 0, ...existingPics)
  }
  if (changedPics.length > 0) {
    const changedMarkerIndex = nextParas.findIndex(
      (para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<변경화면>'
    )
    const insertAt = changedMarkerIndex >= 0 ? changedMarkerIndex + 1 : nextParas.length
    nextParas.splice(insertAt, 0, ...changedPics)
  }

  for (const para of nextParas) sub.appendChild(para)
  for (const extra of unused) {
    clearParagraphText(extra)
    extra.parentNode?.removeChild(extra)
  }
  if (cellDirectParagraphs(cell).length === 0) ensureCellHasParagraph(cell, doc)
}

function paragraphHasPicture(para: XmlElement): boolean {
  return descendants(para, 'pic').some((pic) => ancestor(pic, 'p') === para)
}

function createEmptyCellParagraph(template: XmlElement, doc: XmlDocument): XmlElement {
  const para = doc.createElement('hp:p')
  para.setAttribute('id', nextParaId(doc))
  para.setAttribute('paraPrIDRef', attr(template, 'paraPrIDRef', '0'))
  para.setAttribute('styleIDRef', attr(template, 'styleIDRef', '0'))
  para.setAttribute('pageBreak', '0')
  para.setAttribute('columnBreak', '0')
  para.setAttribute('merged', '0')
  const run = doc.createElement('hp:run')
  const sourceRun = directRuns(template)[0]
  run.setAttribute('charPrIDRef', sourceRun ? attr(sourceRun, 'charPrIDRef', '0') : '0')
  run.appendChild(doc.createElement('hp:t'))
  para.appendChild(run)
  return para
}

function pictureShapeComment(pic: XmlElement): string {
  return childElements(pic, 'shapeComment')[0]?.textContent ?? ''
}

function isNumberedCapturePic(pic: XmlElement): boolean {
  if (attr(pic, 'hanEditerCapture') === NUMBERED_CAPTURE_MARK) return true
  return pictureShapeComment(pic).includes(NUMBERED_CAPTURE_COMMENT)
}

function pictureHasMark(pic: XmlElement, mark: ImageMark): boolean {
  if (mark === 'numbered') return isNumberedCapturePic(pic)
  return pictureShapeComment(pic).includes(imageMarkComment(mark))
}

function markedPics(para: XmlElement, mark: ImageMark): XmlElement[] {
  return descendants(para, 'pic').filter((pic) => ancestor(pic, 'p') === para && pictureHasMark(pic, mark))
}

function paragraphHasMark(para: XmlElement, mark: ImageMark): boolean {
  return markedPics(para, mark).length > 0
}

function paragraphWireframeRole(para: XmlElement): 'existing' | 'changed' | null {
  if (paragraphHasMark(para, 'wireframe-changed')) return 'changed'
  if (paragraphHasMark(para, 'wireframe-existing') || paragraphHasMark(para, 'numbered') || paragraphHasPicture(para)) {
    return 'existing'
  }
  return null
}

function paragraphIsFreeForImage(para: XmlElement): boolean {
  return paragraphDirectText(para).trim() === '' && !paragraphHasPicture(para)
}

function ensureCellLayoutMarker(batch: PatchBatch, sectionPath: string, cell: XmlElement, marker: '<기존화면>' | '<변경화면>'): XmlElement {
  const paras = cellDirectParagraphs(cell)
  const found = paras.find((para) => normalizeLayoutMarker(paragraphDirectText(para)) === marker)
  if (found) return found
  const doc = cell.ownerDocument
  if (!doc) throw new PatchError('셀 문서를 확인할 수 없습니다.')
  const template = paras[0] ?? ensureCellHasParagraph(cell, doc)
  const created = createEmptyCellParagraph(template, doc)
  writeDirectText(created, marker)
  if (marker === '<기존화면>') {
    const changed = cellDirectParagraphs(cell).find((para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<변경화면>')
    if (changed?.parentNode) changed.parentNode.insertBefore(created, changed)
    else insertAfter(cellDirectParagraphs(cell).at(-1) ?? template, created)
  } else {
    insertAfter(cellDirectParagraphs(cell).at(-1) ?? template, created)
  }
  sessionFor(batch, sectionPath).dirty = true
  return created
}

function resolveMarkedCellParagraph(
  batch: PatchBatch,
  sectionPath: string,
  cell: XmlElement,
  mark: ImageMark
): XmlElement {
  const doc = cell.ownerDocument
  if (!doc) throw new PatchError('셀 문서를 확인할 수 없습니다.')
  let paras = cellDirectParagraphs(cell)
  if (paras.length === 0) paras = [ensureCellHasParagraph(cell, doc)]
  const marked = paras.find((para) => paragraphHasMark(para, mark))
  if (marked) {
    const markerText = mark === 'wireframe-changed' ? '<변경화면>' : '<기존화면>'
    const marker = paras.find((para) => normalizeLayoutMarker(paragraphDirectText(para)) === markerText)
    if (marker) {
      moveParagraphAfter(marked, marker)
      sessionFor(batch, sectionPath).dirty = true
    }
    return marked
  }

  if (mark === 'wireframe-existing' || mark === 'wireframe-changed') {
    ensureCellLayoutMarker(batch, sectionPath, cell, '<기존화면>')
    ensureCellLayoutMarker(batch, sectionPath, cell, '<변경화면>')
    paras = cellDirectParagraphs(cell)
  }

  const existingIndex = paras.findIndex((para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<기존화면>')
  const changedIndex = paras.findIndex((para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<변경화면>')

  const markerIndex = mark === 'wireframe-changed' ? changedIndex : existingIndex
  if (markerIndex >= 0) {
    return placeImageParagraphAfterMarker(batch, sectionPath, cell, doc, paras, markerIndex)
  }

  if (mark === 'wireframe-changed') {
    const created = createEmptyCellParagraph(paras[paras.length - 1], doc)
    insertAfter(paras[paras.length - 1], created)
    sessionFor(batch, sectionPath).dirty = true
    return created
  }

  const free = paras.find((para) => paragraphIsFreeForImage(para))
  if (free) return free
  const created = createEmptyCellParagraph(paras[0], doc)
  insertAfter(paras[paras.length - 1], created)
  sessionFor(batch, sectionPath).dirty = true
  return created
}

function moveParagraphAfter(para: XmlElement, anchor: XmlElement): void {
  if (para === anchor || anchor.nextSibling === para) return
  para.parentNode?.removeChild(para)
  insertAfter(anchor, para)
}

function placeImageParagraphAfterMarker(
  batch: PatchBatch,
  sectionPath: string,
  _cell: XmlElement,
  doc: XmlDocument,
  paras: XmlElement[],
  markerIndex: number
): XmlElement {
  const marker = paras[markerIndex]
  const next = paras[markerIndex + 1]
  if (next && paragraphIsFreeForImage(next)) return next
  const created = createEmptyCellParagraph(marker, doc)
  insertAfter(marker, created)
  sessionFor(batch, sectionPath).dirty = true
  return created
}

function resolveImageTargetParagraph(batch: PatchBatch, target: ResolvedTarget, mark: ImageMark | null): XmlElement {
  const replaceable = mark != null
  if (!target.cell) {
    if (!target.para) throw new PatchError('이미지 대상 문단을 찾을 수 없습니다.')
    if (!replaceable && (paragraphHasPicture(target.para) || paragraphDirectText(target.para).trim() !== '')) {
      const doc = target.para.ownerDocument
      if (!doc) throw new PatchError('문단 문서를 확인할 수 없습니다.')
      const created = createEmptyCellParagraph(target.para, doc)
      insertAfter(target.para, created)
      sessionFor(batch, target.sectionPath).dirty = true
      return created
    }
    if (mark && paragraphHasMark(target.para, mark)) return target.para
    if (replaceable && (paragraphHasPicture(target.para) || paragraphDirectText(target.para).trim() !== '')) {
      const doc = target.para.ownerDocument
      if (!doc) throw new PatchError('문단 문서를 확인할 수 없습니다.')
      const created = createEmptyCellParagraph(target.para, doc)
      insertAfter(target.para, created)
      sessionFor(batch, target.sectionPath).dirty = true
      return created
    }
    return target.para
  }
  const cell = target.cell
  const doc = cell.ownerDocument
  if (!doc) throw new PatchError('셀 문서를 확인할 수 없습니다.')
  const paras = cellDirectParagraphs(cell)
  if (paras.length === 0) return ensureCellHasParagraph(cell, doc)
  if (mark) return resolveMarkedCellParagraph(batch, target.sectionPath, cell, mark)
  const existingIndex = paras.findIndex((para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<기존화면>')
  if (existingIndex < 0) {
    const free = paras.find((para) => paragraphIsFreeForImage(para))
    if (free) return free
    const created = createEmptyCellParagraph(paras[0], doc)
    insertAfter(paras[paras.length - 1], created)
    sessionFor(batch, target.sectionPath).dirty = true
    return created
  }
  const changedIndex = paras.findIndex((para) => normalizeLayoutMarker(paragraphDirectText(para)) === '<변경화면>')
  const slotEnd = changedIndex >= 0 ? changedIndex : paras.length
  const free = paras.slice(existingIndex + 1, slotEnd).find((para) => paragraphIsFreeForImage(para))
  if (free) return free
  const anchor = changedIndex > existingIndex ? paras[changedIndex - 1] : paras[paras.length - 1]
  const created = createEmptyCellParagraph(paras[existingIndex], doc)
  insertAfter(anchor && anchor !== paras[changedIndex] ? anchor : paras[existingIndex], created)
  sessionFor(batch, target.sectionPath).dirty = true
  return created
}

function paragraphPictureIds(para: XmlElement): string[] {
  return descendants(para, 'img')
    .filter((img) => ancestor(img, 'p') === para)
    .map((img) => attr(img, 'binaryItemIDRef'))
    .filter(Boolean)
}

function isPackageXmlName(name: string): boolean {
  return /\.(xml|hpf|rdf)$/i.test(name)
}

function packageXmlText(batch: PatchBatch, name: string): string {
  if (batch.pkg.sectionPaths().includes(name)) return liveSectionXml(batch, name)
  if (name === 'Contents/header.xml') return liveHeaderXml(batch)
  return batch.pkg.getText(name)
}

function countBinaryRefs(batch: PatchBatch, itemId: string): number {
  let count = 0
  for (const name of batch.pkg.listNames()) {
    const entry = batch.pkg.get(name)
    if (!entry || entry.directory || !isPackageXmlName(name)) continue
    const xml = packageXmlText(batch, name)
    for (const match of xml.matchAll(/binaryItemIDRef="([^"]+)"/g)) {
      if (match[1] === itemId) count += 1
    }
  }
  return count
}

function manifestHref(hpf: string, itemId: string): string | null {
  const item = new RegExp(`<opf:item\\b[^>]*\\bid="${itemId}"[^>]*>`).exec(hpf)?.[0]
  if (!item) return null
  return /\bhref="([^"]+)"/.exec(item)?.[1] ?? null
}

function removeUnusedBinary(batch: PatchBatch, itemId: string): void {
  if (!itemId || countBinaryRefs(batch, itemId) > 0) return
  const hpf = batch.pkg.getText('Contents/content.hpf')
  const href = manifestHref(hpf, itemId)
  const nextHpf = hpf.replace(new RegExp(`<opf:item\\b[^>]*\\bid="${itemId}"[^>]*/>`), '')
  if (nextHpf !== hpf) batch.pkg.setData('Contents/content.hpf', nextHpf)
  if (href) batch.pkg.remove(href)
}

function removeMarkedPictures(para: XmlElement, mark: ImageMark): { ids: string[]; comment: string } {
  const pics = markedPics(para, mark)
  const comment = pics.map((pic) => pictureShapeComment(pic)).find((text) => text.trim()) ?? ''
  const ids = pics.flatMap((pic) =>
    descendants(pic, 'img')
      .map((img) => attr(img, 'binaryItemIDRef'))
      .filter(Boolean)
  )
  for (const pic of pics) pic.parentNode?.removeChild(pic)
  return { ids, comment }
}

function cellParagraphLines(cell: XmlElement): string[] {
  return cellDirectParagraphs(cell).map((para) => paragraphDirectText(para))
}

function applyFillTableCell(batch: PatchBatch, target: ResolvedTarget, op: Extract<PatchOp, { type: 'fill_table_cell' }>): DocumentChange {
  if (!target.cell) throw new PatchError(`셀을 찾을 수 없습니다: ${op.nodeId ?? target.nodeId}`)
  const cell = target.cell
  const before = cellDirectText(cell)
  const planned = planFilledCellLines(cellParagraphLines(cell), op.newText)
  const currentLines = cellParagraphLines(cell)
  if (currentLines.length === planned.length && currentLines.every((line, index) => line === planned[index])) {
    return { nodeId: target.nodeId, kind: 'modified', before, after: before }
  }
  inheritEmptyCellStyles(cell)
  const addr = descendants(cell, 'cellAddr')[0]
  const span = descendants(cell, 'cellSpan')[0]
  const sz = descendants(cell, 'cellSz')[0]
  const border = attr(cell, 'borderFillIDRef')
  const paras = cellDirectParagraphs(cell)
  if (paras.length === 0) throw new PatchError(`셀에 문단이 없습니다: ${target.nodeId}`)
  writeFilledCellParagraphs(batch, cell, planned, before)
  if (!addr || !span || !sz) throw new PatchError('셀 주소/병합/크기 정보가 없습니다.')
  if (attr(cell, 'borderFillIDRef') !== border) throw new PatchError('borderFillIDRef 가 변경되었습니다.')
  return { nodeId: target.nodeId, kind: 'modified', before, after: cellDirectText(cell) }
}

function nextParaId(doc: XmlDocument): string {
  let max = 0
  for (const para of descendants(doc, 'p')) {
    const n = Number(attr(para, 'id', '0'))
    if (Number.isFinite(n) && n > max) max = n
  }
  return String(max + 1)
}

function nextSubListId(doc: XmlDocument): string {
  const used = new Set<string>()
  for (const sub of descendants(doc, 'subList')) {
    const id = attr(sub, 'id')
    if (id) used.add(id)
  }
  let n = 1
  while (used.has(String(n))) n += 1
  return String(n)
}

function cellSubList(cell: XmlElement): XmlElement | null {
  return descendants(cell, 'subList').find((sub) => ancestor(sub, 'tc') === cell) ?? childElements(cell, 'subList')[0] ?? null
}

function ensureCellHasParagraph(cell: XmlElement, doc: XmlDocument): XmlElement {
  const paras = cellDirectParagraphs(cell)
  if (paras[0]) return paras[0]
  const sub = cellSubList(cell)
  if (!sub) throw new PatchError('셀에 hp:subList가 없습니다.')
  const para = doc.createElement('hp:p')
  para.setAttribute('id', nextParaId(doc))
  para.setAttribute('paraPrIDRef', '0')
  para.setAttribute('styleIDRef', '0')
  const run = doc.createElement('hp:run')
  run.setAttribute('charPrIDRef', '0')
  const t = doc.createElement('hp:t')
  run.appendChild(t)
  para.appendChild(run)
  sub.appendChild(para)
  return para
}

function clearGuideParagraphsInCell(cell: XmlElement, styles: ReturnType<typeof headerStyles>, doc: XmlDocument): boolean {
  const paras = cellDirectParagraphs(cell)
  const guideParas = paras.filter((para) => isGuideParagraph(para, styles) || isGuideText(paragraphDirectText(para)))
  if (guideParas.length === 0) return false
  const bodyId = findBodyCharPrId(styles)
  if (guideParas.length === paras.length) {
    const first = paras[0] ?? ensureCellHasParagraph(cell, doc)
    writeDirectText(first, '')
    if (bodyId) applyCharPrToParagraph(first, bodyId)
    for (const extra of cellDirectParagraphs(cell).slice(1)) {
      extra.parentNode?.removeChild(extra)
    }
    ensureCellHasParagraph(cell, doc)
    return true
  }
  for (const para of guideParas) {
    para.parentNode?.removeChild(para)
  }
  ensureCellHasParagraph(cell, doc)
  return true
}

function applyAppendTableRow(batch: PatchBatch, target: ResolvedTarget, op: Extract<PatchOp, { type: 'append_table_row' }>): DocumentChange {
  if (!target.table) throw new PatchError(`표를 찾을 수 없습니다: ${op.tableId}`)
  const tbl = target.table
  const rows = tableDirectRows(tbl)
  if (rows.length === 0) throw new PatchError('표에 복제할 행이 없습니다.')
  const templateIndex = op.templateRowIndex ?? rows.length - 1
  if (templateIndex < 0 || templateIndex >= rows.length) {
    throw new PatchError(`템플릿 행 인덱스가 올바르지 않습니다: ${templateIndex}`)
  }
  const template = rows[templateIndex]
  const templateCells = rowDirectCells(template)
  if (templateCells.some((cell) => cellSpanOf(cell).rowSpan > 1)) {
    throw new PatchError('템플릿 행에 세로 병합(rowSpan > 1)이 있어 행을 추가할 수 없습니다. 표 구조가 깨지지 않도록 작업을 중단했습니다.')
  }
  if (op.cells.length !== templateCells.length) {
    throw new PatchError(
      `셀 개수가 템플릿 행의 실제 hp:tc 개수와 다릅니다. 필요 ${templateCells.length}개(표 colCnt=${attr(tbl, 'colCnt', '?')}), 입력 ${op.cells.length}개.`
    )
  }

  const insertAfterRow = templateIndex
  for (const cell of descendants(tbl, 'tc').filter((tc) => ancestor(tc, 'tbl') === tbl)) {
    const { row } = cellAddrOf(cell)
    const { rowSpan } = cellSpanOf(cell)
    if (rowSpan > 1 && row <= insertAfterRow && row + rowSpan - 1 > insertAfterRow) {
      throw new PatchError('삽입 위치를 가로지르는 세로 병합이 있어 행을 추가할 수 없습니다.')
    }
  }

  const cloned = template.cloneNode(true)
  if (!isElement(cloned)) throw new PatchError('템플릿 행 복제에 실패했습니다.')
  const newRowAddr = insertAfterRow + 1
  const session = sessionFor(batch, target.sectionPath)

  if (template.nextSibling) template.parentNode?.insertBefore(cloned, template.nextSibling)
  else template.parentNode?.appendChild(cloned)

  for (const row of tableDirectRows(tbl)) {
    if (row === cloned) continue
    for (const cell of rowDirectCells(row)) {
      const addr = descendants(cell, 'cellAddr')[0]
      if (!addr) continue
      const rowAddr = Number(attr(addr, 'rowAddr', '0'))
      if (rowAddr >= newRowAddr) addr.setAttribute('rowAddr', String(rowAddr + 1))
    }
  }

  const clonedCells = rowDirectCells(cloned).sort((a, b) => cellAddrOf(a).col - cellAddrOf(b).col)
  if (clonedCells.length !== op.cells.length) {
    throw new PatchError(`복제된 행의 hp:tc 개수와 cells[] 길이가 일치하지 않습니다.`)
  }
  clonedCells.forEach((cell, i) => {
    const addr = descendants(cell, 'cellAddr')[0]
    if (addr) addr.setAttribute('rowAddr', String(newRowAddr))
    const sub = cellSubList(cell)
    if (sub) sub.setAttribute('id', nextSubListId(session.doc))
    for (const para of cellDirectParagraphs(cell)) {
      para.setAttribute('id', nextParaId(session.doc))
    }
    const paras = cellDirectParagraphs(cell)
    if (paras.length === 0) throw new PatchError('복제된 셀에 문단이 없습니다.')
    writeDirectText(paras[0], op.cells[i] ?? '')
    for (const extra of paras.slice(1)) {
      clearParagraphText(extra)
      extra.parentNode?.removeChild(extra)
    }
  })

  const rowCnt = Number(attr(tbl, 'rowCnt', String(rows.length)))
  tbl.setAttribute('rowCnt', String(rowCnt + 1))
  const sz = childElements(tbl, 'sz')[0]
  const templateHeight = Number(attr(descendants(templateCells[0], 'cellSz')[0] ?? templateCells[0], 'height', '0'))
  if (sz) {
    const height = Number(attr(sz, 'height', '0'))
    sz.setAttribute('height', String(height + templateHeight))
  }

  return {
    nodeId: op.tableId,
    kind: 'added',
    before: `rowCnt=${rowCnt}`,
    after: op.cells.join(' | ')
  }
}

function nodeMatchesDropTarget(nodeId: string, targets: Set<string> | null): boolean {
  if (!targets) return true
  return targets.has(nodeId)
}

function applyDropGuides(batch: PatchBatch, op: Extract<PatchOp, { type: 'drop_guides' }>): DocumentChange {
  const mode = op.mode ?? (op.nodeIds?.length ? 'explicit' : 'auto')
  if (mode === 'explicit' && (!op.nodeIds || op.nodeIds.length === 0)) {
    throw new PatchError('explicit 모드에서는 nodeIds가 필요합니다.')
  }
  const targets = mode === 'explicit' ? new Set(op.nodeIds) : op.nodeIds?.length ? new Set(op.nodeIds) : null
  const styles = headerStyles(batch.pkg, batch)
  const removed: string[] = []

  for (const sectionPath of batch.pkg.sectionPaths()) {
    const session = sessionFor(batch, sectionPath)
    const sectionIdx = Number(/section(\d+)\.xml$/i.exec(sectionPath)?.[1] ?? '0')
    const tables = descendants(session.doc, 'tbl')
    tables.forEach((tbl, tblOrd) => {
      const cells = descendants(tbl, 'tc').filter((tc) => ancestor(tc, 'tbl') === tbl)
      for (const cell of cells) {
        const addr = cellAddrOf(cell)
        const cellId = `sec${sectionIdx}:tblord:${tblOrd}:r${addr.row}c${addr.col}`
        if (!nodeMatchesDropTarget(cellId, targets)) continue
        if (!isGuideCell(cell, styles) && !isGuideText(cellDirectText(cell))) continue
        const before = cellDirectText(cell)
        if (!clearGuideParagraphsInCell(cell, styles, session.doc)) continue
        removed.push(`${cellId}:${before}`)
        session.dirty = true
      }
    })

    const paras = descendants(session.doc, 'p')
    const doomed: XmlElement[] = []
    paras.forEach((para, ordinal) => {
      const nodeId = `sec${sectionIdx}:pord:${ordinal}`
      if (!nodeMatchesDropTarget(nodeId, targets)) return
      if (ancestor(para, 'tc') || ancestor(para, 'header') || ancestor(para, 'footer')) return
      if (!isGuideParagraph(para, styles) && !isGuideText(paragraphDirectText(para))) return
      doomed.push(para)
      removed.push(nodeId)
    })
    for (const para of doomed) {
      para.parentNode?.removeChild(para)
      session.dirty = true
    }
  }

  return {
    nodeId: op.nodeIds?.[0] ?? 'drop_guides',
    kind: 'deleted',
    before: removed.join(', '),
    after: ''
  }
}

function applyInsertParagraph(batch: PatchBatch, target: ResolvedTarget, op: Extract<PatchOp, { type: 'insert_paragraph' }>): DocumentChange {
  if (!target.para) throw new PatchError(`기준 문단을 찾을 수 없습니다: ${op.afterNodeId}`)
  const para = target.para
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
  const session = sessionFor(batch, target.sectionPath)
  const ordinal = descendants(session.doc, 'p').findIndex((p) => attr(p, 'id') === newId)
  return {
    nodeId: `sec${sectionIndexFromNodeId(op.afterNodeId)}:pord:${Math.max(0, ordinal)}`,
    kind: 'added',
    before: '',
    after: clean
  }
}

function applyDeleteParagraph(target: ResolvedTarget, op: Extract<PatchOp, { type: 'delete_paragraph' }>): DocumentChange {
  if (!target.para) throw new PatchError(`문단을 찾을 수 없습니다: ${op.nodeId}`)
  const para = target.para
  if (ancestor(para, 'tc') || ancestor(para, 'header') || ancestor(para, 'footer')) {
    throw new PatchError('표 셀/머리말/꼬리말 문단은 삭제할 수 없습니다.')
  }
  const before = paragraphDirectText(para)
  para.parentNode?.removeChild(para)
  return { nodeId: op.nodeId, kind: 'deleted', before, after: '' }
}

function applyInsertImage(batch: PatchBatch, target: ResolvedTarget, op: Extract<PatchOp, { type: 'insert_image' }>): DocumentChange {
  const mark = insertImageMark(op)
  const para = resolveImageTargetParagraph(batch, target, mark)
  if (!para) throw new PatchError('이미지 대상 문단을 찾을 수 없습니다.')

  const ext = mimeToExt(op.mimeType)
  const { fileName, itemId, instId } = nextImageIdentity(batch.pkg, ext, batch)
  const binary = Buffer.from(op.imageDataBase64, 'base64')
  if (binary.length === 0) throw new PatchError('이미지 데이터가 비어 있습니다.')
  batch.pkg.setData(fileName, binary, 'DEFLATE')

  const hpf = batch.pkg.getText('Contents/content.hpf')
  batch.pkg.setData('Contents/content.hpf', registerManifestItem(hpf, itemId, fileName, op.mimeType || 'image/png'))

  const requested = {
    width: mmToHwp(op.widthMm ?? 40),
    height: mmToHwp(op.heightMm ?? 20)
  }
  const size = clampSize(requested.width, requested.height, target.cell ? cellAvailableWidth(target.cell) : null)
  const run = directRuns(para)[0]
  if (!run) throw new PatchError('이미지 대상 문단에 hp:run이 없습니다.')
  const replaced = mark && paragraphHasMark(para, mark) ? removeMarkedPictures(para, mark) : { ids: [], comment: '' }
  const picHolder = parseXml(
    `<root xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">${buildPicXml(itemId, size.width, size.height, instId, mark, replaced.comment)}</root>`
  )
  const pic = picHolder.documentElement?.firstChild
  if (!isElement(pic)) throw new PatchError('hp:pic 생성에 실패했습니다.')
  run.appendChild(pic)
  for (const oldId of replaced.ids) removeUnusedBinary(batch, oldId)
  if (op.caption) {
    const t = childElements(run, 't')[0]
    if (t && !(t.textContent ?? '').trim()) t.textContent = sanitizeXmlText(op.caption).replaceAll('\n', ' ')
  }
  stripLineseg(para)
  return { nodeId: op.targetNodeId, kind: 'modified', before: '', after: op.caption ?? fileName }
}

function applyResolvedOp(batch: PatchBatch, op: PatchOp, target: ResolvedTarget): DocumentChange {
  const session = sessionFor(batch, target.sectionPath)
  requireAttached(target, session.doc)
  let change: DocumentChange
  if (op.type === 'replace_text') change = applyReplaceText(target, op)
  else if (op.type === 'update_paragraph') change = applyUpdateParagraph(batch, target, op)
  else if (op.type === 'fill_table_cell') change = applyFillTableCell(batch, target, op)
  else if (op.type === 'insert_paragraph') change = applyInsertParagraph(batch, target, op)
  else if (op.type === 'delete_paragraph') change = applyDeleteParagraph(target, op)
  else if (op.type === 'insert_image') change = applyInsertImage(batch, target, op)
  else if (op.type === 'append_table_row') change = applyAppendTableRow(batch, target, op)
  else if (op.type === 'drop_guides') change = applyDropGuides(batch, op)
  else if (op.type === 'set_text_style') change = applySetTextStyle(batch, target, op)
  else if (op.type === 'create_table') change = applyCreateTable(batch, target, op)
  else if (op.type === 'set_page_number') change = applySetPageNumber(batch, target, op)
  else if (op.type === 'set_alignment') change = applySetAlignment(batch, target, op)
  else if (op.type === 'set_page_margins') change = applySetPageMargins(batch, target, op)
  else throw new PatchError(`지원하지 않는 패치입니다: ${(op as PatchOp).type}`)
  session.dirty = true
  return change
}

function executeBatch(pkg: HwpxPackage, ops: PatchOp[], collectPreview: boolean): { changes: DocumentChange[]; previews: PatchPreview[] } {
  const batch = openBatch(pkg, ops)
  const changes: DocumentChange[] = []
  const previews: PatchPreview[] = []
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]
    const target = batch.targets[i]
    if (collectPreview) previews.push(previewResolvedOp(batch, op, target))
    changes.push(applyResolvedOp(batch, op, target))
  }
  flushBatch(batch)
  return { changes, previews }
}

export function dryRunOps(pkg: HwpxPackage, ops: PatchOp[]): PatchPreview[] {
  const clone = pkg.clone()
  return executeBatch(clone, ops.map((op) => normalizePatchOp(op)), true).previews
}

export function applyOp(pkg: HwpxPackage, op: PatchOp): DocumentChange {
  return executeBatch(pkg, [normalizePatchOp(op)], false).changes[0]
}

export function applyOps(pkg: HwpxPackage, ops: PatchOp[]): DocumentChange[] {
  const normalized = ops.map((op) => normalizePatchOp(op))
  dryRunOps(pkg, normalized)
  return executeBatch(pkg, normalized, false).changes
}

export function applyPatchBatch(pkg: HwpxPackage, ops: PatchOp[]): DocumentChange[] {
  return applyOps(pkg, ops)
}

import JSZip from 'jszip'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import type { DocumentIndex, DocumentKind, PatchOp } from '../types'
import {
  paragraphNodeId,
  sectionIndexFromPath,
  tableNodeId
} from './indexer'
import {
  ancestor,
  childElements,
  descendants,
  directRuns,
  isElement,
  localName,
  paragraphDirectText,
  parseXml
} from './xml'

export const HWP_DIRECT_EDIT_NOTICE =
  '.hwp 문서는 읽기 전용입니다. 직접 편집은 .hwpx에서만 할 수 있습니다.'

export const UNRESOLVED_EDIT_TARGET_NOTICE =
  '클릭한 위치를 문단이나 표 칸으로 확정하지 못해 편집을 열지 않았습니다.'

export const UNSAFE_PARAGRAPH_EDIT_NOTICE =
  '그림·표·컨트롤을 안전하게 보존할 수 없어 이 문단은 직접 편집하지 않습니다.'

export const STALE_AI_PROPOSAL_NOTICE =
  '문서가 직접 편집되어 이전 AI 제안을 취소했습니다. 필요하면 다시 요청해 주세요.'

export const STALE_AI_STREAM_NOTICE =
  '문서가 변경되어 진행 중이던 AI 제안은 현재 문서와 맞지 않아 적용하지 않습니다. 필요하면 다시 요청해 주세요.'

const HIT_SLOP = 4
const PRESERVED_NAMES = ['pic', 'tbl', 'ctrl', 'secPr', 'header', 'footer', 'ole', 'equation', 'chart', 'container', 'rect', 'ellipse', 'line', 'arc', 'polygon', 'curve', 'connectLine', 'textart', 'compose', 'dutmal', 'btn', 'checkBtn', 'radioBtn', 'comboBox', 'edit', 'listBox', 'scrollBar'] as const

export interface PagePoint {
  x: number
  y: number
}

export interface PageRect {
  x: number
  y: number
  w: number
  h: number
}

export interface ClientRectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface RhwpCursorRect {
  pageIndex?: number
  x: number
  y: number
  height: number
}

export interface RhwpHitResult {
  sectionIndex?: number
  paragraphIndex?: number
  charOffset?: number
  parentParaIndex?: number
  controlIndex?: number
  cellIndex?: number
  cellParaIndex?: number
  cellPath?: Array<{ controlIndex: number; cellIndex: number; cellParaIndex: number }>
  cursorRect?: RhwpCursorRect
  hit?: boolean
  isHeader?: boolean
  applyTo?: number
  paraIndex?: number
}

export interface RhwpTextRun {
  text: string
  x: number
  y: number
  w: number
  h: number
  secIdx?: number
  paraIdx?: number
  charStart?: number
  parentParaIdx?: number
  controlIdx?: number
  cellIdx?: number
  cellParaIdx?: number
}

export interface RhwpControlCell {
  x: number
  y: number
  w: number
  h: number
  row: number
  col: number
  rowSpan?: number
  colSpan?: number
  cellIdx: number
}

export interface RhwpControl {
  type: string
  x: number
  y: number
  w: number
  h: number
  secIdx?: number
  paraIdx?: number
  controlIdx?: number
  cells?: RhwpControlCell[]
}

export interface RhwpPageInfo {
  pageIndex: number
  width: number
  height: number
  sectionIndex?: number
  headerArea?: PageRectLike
  footerArea?: PageRectLike
}

interface PageRectLike {
  x: number
  y: number
  width: number
  height: number
}

export interface RhwpCellInfo {
  row: number
  col: number
  rowSpan?: number
  colSpan?: number
}

export interface LayoutHitSnapshot {
  page: number
  click: PagePoint
  pageInfo: RhwpPageInfo
  hit: RhwpHitResult
  headerFooter: RhwpHitResult
  headerText: RhwpHitResult
  footerText: RhwpHitResult
  textRuns: RhwpTextRun[]
  controls: RhwpControl[]
  cellInfo?: RhwpCellInfo | null
  cellParagraphCount?: number | null
}

export interface DirectEditTarget {
  nodeId: string
  text: string
  kind: 'paragraph' | 'cell-paragraph' | 'header' | 'footer'
  cellNodeId?: string
  cursorRect: PageRect
}

export type DirectEditResolveResult =
  | { ok: true; target: DirectEditTarget }
  | { ok: false; reason: string }

export interface InlineEditKeyEvent {
  key: string
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

export type InlineEditKeyAction = 'apply' | 'newline' | 'cancel' | 'none'

export function canDirectEditDocument(kind: DocumentKind | null | undefined): boolean {
  return kind === 'hwpx'
}

export function clientPointToPagePoint(
  clientX: number,
  clientY: number,
  svgRect: ClientRectLike,
  pageWidth: number,
  pageHeight: number
): PagePoint | null {
  if (svgRect.width <= 0 || svgRect.height <= 0 || pageWidth <= 0 || pageHeight <= 0) return null
  const x = ((clientX - svgRect.left) / svgRect.width) * pageWidth
  const y = ((clientY - svgRect.top) / svgRect.height) * pageHeight
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

export function inlineEditKeyAction(event: InlineEditKeyEvent): InlineEditKeyAction {
  if (event.key === 'Escape') return 'cancel'
  if (event.key !== 'Enter') return 'none'
  if (event.isComposing || event.keyCode === 229) return 'none'
  if (event.shiftKey) return 'newline'
  return 'apply'
}

export function shouldApplyInlineEdit(original: string, next: string): boolean {
  return original !== next
}

export function isProposalStale(baseRevision: number, currentRevision: number): boolean {
  return baseRevision !== currentRevision
}

export async function readHwpxSectionXmls(bytes: Uint8Array): Promise<Map<number, string>> {
  const zip = await JSZip.loadAsync(bytes)
  const out = new Map<number, string>()
  const names = Object.keys(zip.files).sort()
  for (const name of names) {
    const match = /^Contents\/section(\d+)\.xml$/i.exec(name)
    if (!match) continue
    const file = zip.files[name]
    if (!file || file.dir) continue
    out.set(Number(match[1]), await file.async('string'))
  }
  return out
}

export function parseRhwpJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function pointInRect(point: PagePoint, rect: PageRect, slop = HIT_SLOP): boolean {
  return (
    point.x >= rect.x - slop &&
    point.x <= rect.x + rect.w + slop &&
    point.y >= rect.y - slop &&
    point.y <= rect.y + rect.h + slop
  )
}

function runRect(run: RhwpTextRun): PageRect {
  return { x: run.x, y: run.y, w: Math.max(run.w, 2), h: Math.max(run.h, 2) }
}

function areaRect(area: PageRectLike | undefined): PageRect | null {
  if (!area) return null
  return { x: area.x, y: area.y, w: area.width, h: area.height }
}

function cursorToRect(cursor: RhwpCursorRect | undefined, fallback: PageRect): PageRect {
  if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return fallback
  return { x: cursor.x, y: cursor.y, w: Math.max(fallback.w, 24), h: Math.max(cursor.height || fallback.h, 16) }
}

function sectionPath(sectionIndex: number): string {
  return `Contents/section${sectionIndex}.xml`
}

function sectionRoot(xml: string): XmlElement {
  const doc = parseXml(xml)
  if (!doc.documentElement) throw new Error('구역 XML 루트가 없습니다.')
  return doc.documentElement
}

function bodyParagraphs(root: XmlElement): XmlElement[] {
  return childElements(root, 'p')
}

function isOwnControlName(name: string): boolean {
  return (
    name === 'secPr' ||
    name === 'ctrl' ||
    name === 'tbl' ||
    name === 'pic' ||
    name === 'ole' ||
    name === 'equation' ||
    name === 'chart' ||
    name === 'container' ||
    name === 'rect' ||
    name === 'ellipse' ||
    name === 'line' ||
    name === 'arc' ||
    name === 'polygon' ||
    name === 'curve' ||
    name === 'connectLine' ||
    name === 'textart' ||
    name === 'btn' ||
    name === 'checkBtn' ||
    name === 'radioBtn' ||
    name === 'comboBox' ||
    name === 'edit' ||
    name === 'listBox' ||
    name === 'scrollBar'
  )
}

export function paragraphOwnControls(para: XmlElement): XmlElement[] {
  const out: XmlElement[] = []
  for (const child of childElements(para)) {
    const name = localName(child)
    if (name === 'run') {
      for (const nested of childElements(child)) {
        if (isOwnControlName(localName(nested))) out.push(nested)
      }
      continue
    }
    if (isOwnControlName(name)) out.push(child)
  }
  return out
}

function paragraphOrdinal(doc: XmlDocument, para: XmlElement): number {
  return descendants(doc, 'p').indexOf(para)
}

function tableOrdinal(doc: XmlDocument, table: XmlElement): number {
  return descendants(doc, 'tbl').indexOf(table)
}

function headerFooterElements(root: XmlElement, isHeader: boolean): XmlElement[] {
  return descendants(root, isHeader ? 'header' : 'footer').filter((el) => {
    const host = ancestor(el, isHeader ? 'footer' : 'header')
    return !host
  })
}

function paragraphsInHost(host: XmlElement): XmlElement[] {
  return descendants(host, 'p').filter((p) => ancestor(p, localName(host)) === host && !ancestor(p, 'tbl'))
}

function preservedCounts(para: XmlElement): Record<string, number> {
  const counts: Record<string, number> = { run: directRuns(para).length }
  for (const name of PRESERVED_NAMES) counts[name] = descendants(para, name).length
  return counts
}

export function inspectParagraphEditability(sectionXml: string, sectionPathName: string, nodeId: string): { ok: true; text: string } | { ok: false; reason: string } {
  try {
    const doc = parseXml(sectionXml)
    const match = /^sec(\d+):pord:(\d+)$/.exec(nodeId)
    if (!match || Number(match[1]) !== sectionIndexFromPath(sectionPathName)) {
      return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
    }
    const para = descendants(doc, 'p')[Number(match[2])]
    if (!para || !isElement(para)) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
    if (directRuns(para).length === 0) return { ok: false, reason: UNSAFE_PARAGRAPH_EDIT_NOTICE }
    const before = preservedCounts(para)
    if (before.run < 1) return { ok: false, reason: UNSAFE_PARAGRAPH_EDIT_NOTICE }
    return { ok: true, text: paragraphDirectText(para) }
  } catch {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
}

export function paragraphPreservedAfterEdit(beforeXml: string, afterXml: string, nodeId: string): boolean {
  const beforeDoc = parseXml(beforeXml)
  const afterDoc = parseXml(afterXml)
  const match = /^sec(\d+):pord:(\d+)$/.exec(nodeId)
  if (!match) return false
  const before = descendants(beforeDoc, 'p')[Number(match[2])]
  const after = descendants(afterDoc, 'p')[Number(match[2])]
  if (!before || !after) return false
  const a = preservedCounts(before)
  const b = preservedCounts(after)
  return Object.keys(a).every((key) => a[key] === b[key])
}

function resolveHeaderFooterTarget(
  snapshot: LayoutHitSnapshot,
  sections: Map<number, string>,
  index: DocumentIndex
): DirectEditResolveResult {
  const area = snapshot.headerFooter
  if (!area.hit) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const isHeader = Boolean(area.isHeader)
  const textHit = isHeader ? snapshot.headerText : snapshot.footerText
  if (!textHit.hit) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const region = areaRect(isHeader ? snapshot.pageInfo.headerArea : snapshot.pageInfo.footerArea)
  const runs = snapshot.textRuns.filter((run) => run.paraIdx === 4294967295)
  const hitRun = runs.some((run) => pointInRect(snapshot.click, runRect(run)))
  const inArea = region ? pointInRect(snapshot.click, region, 8) : false
  if (!hitRun && !inArea) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const sectionIndex = num(area.sectionIndex) ?? num(textHit.sectionIndex) ?? snapshot.pageInfo.sectionIndex ?? 0
  const xml = sections.get(sectionIndex)
  if (!xml) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const root = sectionRoot(xml)
  const hosts = headerFooterElements(root, isHeader)
  if (hosts.length !== 1) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const paras = paragraphsInHost(hosts[0])
  const paraIndex = num(textHit.paraIndex)
  if (paraIndex == null || paraIndex < 0 || paraIndex >= paras.length) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
  const para = paras[paraIndex]
  const ordinal = paragraphOrdinal(root.ownerDocument!, para)
  if (ordinal < 0) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const nodeId = paragraphNodeId(sectionIndex, ordinal)
  const indexed = index.paragraphs.find((p) => p.nodeId === nodeId)
  if (!indexed || !indexed.inHeaderFooter) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const editable = inspectParagraphEditability(xml, sectionPath(sectionIndex), nodeId)
  if (!editable.ok) return editable
  const fallback = runs[0] ? runRect(runs[0]) : region ?? { x: snapshot.click.x, y: snapshot.click.y, w: 120, h: 18 }
  return {
    ok: true,
    target: {
      nodeId,
      text: editable.text,
      kind: isHeader ? 'header' : 'footer',
      cursorRect: cursorToRect(textHit.cursorRect, fallback)
    }
  }
}

function bodyParagraphNodeId(index: DocumentIndex, sectionIndex: number, paragraphIndex: number): string | null {
  const body = index.paragraphs.filter(
    (p) => p.sectionPath === sectionPath(sectionIndex) && !p.inHeaderFooter && !p.cellNodeId
  )
  return body[paragraphIndex]?.nodeId ?? null
}

function resolveCellTarget(
  snapshot: LayoutHitSnapshot,
  sections: Map<number, string>,
  index: DocumentIndex
): DirectEditResolveResult {
  const hit = snapshot.hit
  const sectionIndex = num(hit.sectionIndex)
  const parentParaIndex = num(hit.parentParaIndex)
  const controlIndex = num(hit.controlIndex)
  const cellIndex = num(hit.cellIndex)
  const cellParaIndex = num(hit.cellParaIndex) ?? 0
  if (sectionIndex == null || parentParaIndex == null || controlIndex == null || cellIndex == null) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
  if ((hit.cellPath?.length ?? 1) > 1) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const tableControl = snapshot.controls.find(
    (ctrl) =>
      ctrl.type === 'table' &&
      (ctrl.secIdx ?? sectionIndex) === sectionIndex &&
      ctrl.paraIdx === parentParaIndex &&
      ctrl.controlIdx === controlIndex
  )
  const cellBox = tableControl?.cells?.find((cell) => cell.cellIdx === cellIndex)
  if (!cellBox || !pointInRect(snapshot.click, { x: cellBox.x, y: cellBox.y, w: cellBox.w, h: cellBox.h })) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
  if (snapshot.cellInfo && (snapshot.cellInfo.row !== cellBox.row || snapshot.cellInfo.col !== cellBox.col)) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }

  const xml = sections.get(sectionIndex)
  if (!xml) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const root = sectionRoot(xml)
  const doc = root.ownerDocument!
  const body = bodyParagraphs(root)
  const parent = body[parentParaIndex]
  if (!parent) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const controls = paragraphOwnControls(parent)
  const control = controls[controlIndex]
  if (!control || localName(control) !== 'tbl') return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const tblOrd = tableOrdinal(doc, control)
  if (tblOrd < 0) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const tblId = tableNodeId(sectionIndex, tblOrd)
  const row = snapshot.cellInfo?.row ?? cellBox.row
  const col = snapshot.cellInfo?.col ?? cellBox.col
  const cell = index.cells.find((c) => c.nodeId === `${tblId}:r${row}c${col}`)
  if (!cell) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  if (snapshot.cellParagraphCount != null && snapshot.cellParagraphCount !== cell.paragraphIds.length) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
  const paraId = cell.paragraphIds[cellParaIndex]
  if (!paraId) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const para = index.paragraphs.find((p) => p.nodeId === paraId)
  if (!para || para.cellNodeId !== cell.nodeId) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const cellRuns = snapshot.textRuns.filter(
    (run) => run.parentParaIdx === parentParaIndex && run.controlIdx === controlIndex && run.cellIdx === cellIndex
  )
  if (cell.paragraphIds.length > 1) {
    const paraRuns = cellRuns.filter((run) => (run.cellParaIdx ?? 0) === cellParaIndex)
    const inPara = paraRuns.some((run) => pointInRect(snapshot.click, runRect(run), 6))
    if (!inPara && paraRuns.length > 0) {
      const nearest = [...paraRuns].sort((a, b) => Math.abs(a.y - snapshot.click.y) - Math.abs(b.y - snapshot.click.y))[0]
      if (!nearest || Math.abs(nearest.y + nearest.h / 2 - snapshot.click.y) > nearest.h + 6) {
        return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
      }
    }
  }

  const editable = inspectParagraphEditability(xml, sectionPath(sectionIndex), paraId)
  if (!editable.ok) return editable
  return {
    ok: true,
    target: {
      nodeId: paraId,
      text: editable.text,
      kind: 'cell-paragraph',
      cellNodeId: cell.nodeId,
      cursorRect: cursorToRect(hit.cursorRect, { x: cellBox.x, y: cellBox.y, w: Math.min(cellBox.w, 240), h: Math.min(cellBox.h, 22) })
    }
  }
}

function resolveBodyParagraphTarget(
  snapshot: LayoutHitSnapshot,
  sections: Map<number, string>,
  index: DocumentIndex
): DirectEditResolveResult {
  const hit = snapshot.hit
  const sectionIndex = num(hit.sectionIndex)
  const paragraphIndex = num(hit.paragraphIndex)
  if (sectionIndex == null || paragraphIndex == null) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const nodeId = bodyParagraphNodeId(index, sectionIndex, paragraphIndex)
  if (!nodeId) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const runs = snapshot.textRuns.filter(
    (run) => (run.secIdx ?? sectionIndex) === sectionIndex && run.paraIdx === paragraphIndex && run.parentParaIdx == null
  )
  const controls = snapshot.controls.filter(
    (ctrl) => (ctrl.secIdx ?? sectionIndex) === sectionIndex && ctrl.paraIdx === paragraphIndex
  )
  const hitRun = runs.some((run) => pointInRect(snapshot.click, runRect(run), 6))
  const hitControl = controls.some((ctrl) => pointInRect(snapshot.click, { x: ctrl.x, y: ctrl.y, w: ctrl.w, h: ctrl.h }, 2))
  if (!hitRun && !hitControl) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }

  const xml = sections.get(sectionIndex)
  if (!xml) return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  const editable = inspectParagraphEditability(xml, sectionPath(sectionIndex), nodeId)
  if (!editable.ok) return editable
  const fallback = runs[0] ? runRect(runs[0]) : controls[0] ? { x: controls[0].x, y: controls[0].y, w: controls[0].w, h: 18 } : { x: snapshot.click.x, y: snapshot.click.y, w: 160, h: 18 }
  return {
    ok: true,
    target: {
      nodeId,
      text: editable.text,
      kind: 'paragraph',
      cursorRect: cursorToRect(hit.cursorRect, fallback)
    }
  }
}

export function resolveDirectEditTarget(
  snapshot: LayoutHitSnapshot,
  sections: Map<number, string>,
  index: DocumentIndex
): DirectEditResolveResult {
  const { click, pageInfo } = snapshot
  if (click.x < -HIT_SLOP || click.y < -HIT_SLOP || click.x > pageInfo.width + HIT_SLOP || click.y > pageInfo.height + HIT_SLOP) {
    return { ok: false, reason: UNRESOLVED_EDIT_TARGET_NOTICE }
  }
  if (snapshot.headerFooter.hit) return resolveHeaderFooterTarget(snapshot, sections, index)
  if (snapshot.hit.cellPath?.length || snapshot.hit.cellIndex != null) {
    return resolveCellTarget(snapshot, sections, index)
  }
  return resolveBodyParagraphTarget(snapshot, sections, index)
}

export function buildDirectEditOp(nodeId: string, newText: string): PatchOp {
  return { type: 'update_paragraph', nodeId, newText }
}

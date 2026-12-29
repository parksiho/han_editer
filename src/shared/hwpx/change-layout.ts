import type { DocumentChange, DocumentIndex } from '../types'
import {
  paragraphOwnControls,
  type PageRect,
  type RhwpControl,
  type RhwpPageInfo,
  type RhwpTextRun
} from './direct-edit'
import { isCellNodeId, isParagraphNodeId, sectionIndexFromPath } from './indexer'
import { childElements, descendants, localName, parseXml } from './xml'

export interface PageLayoutSnapshot {
  page: number
  pageInfo: RhwpPageInfo
  textRuns: RhwpTextRun[]
  controls: RhwpControl[]
}

export interface LocatedChangeRect {
  page: number
  rect: PageRect
}

function sectionPath(sectionIndex: number): string {
  return `Contents/section${sectionIndex}.xml`
}

function runRect(run: RhwpTextRun): PageRect {
  return { x: run.x, y: run.y, w: Math.max(run.w, 2), h: Math.max(run.h, 2) }
}

function unionRects(rects: PageRect[]): PageRect | null {
  if (rects.length === 0) return null
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))
  const right = Math.max(...rects.map((rect) => rect.x + rect.w))
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.h))
  const w = right - x
  const h = bottom - y
  if (!(w > 0) || !(h > 0)) return null
  return { x, y, w, h }
}

function rectOnPage(rect: PageRect, page: RhwpPageInfo): boolean {
  if (![rect.x, rect.y, rect.w, rect.h, page.width, page.height].every((value) => Number.isFinite(value))) return false
  if (rect.w <= 0 || rect.h <= 0 || page.width <= 0 || page.height <= 0) return false
  if (rect.x + rect.w < 0 || rect.y + rect.h < 0) return false
  if (rect.x > page.width || rect.y > page.height) return false
  return true
}

function tableOrdinalForControl(
  sections: Map<number, string>,
  sectionIndex: number,
  parentParaIndex: number,
  controlIndex: number
): number | null {
  const xml = sections.get(sectionIndex)
  if (!xml) return null
  const doc = parseXml(xml)
  const root = doc.documentElement
  if (!root) return null
  const parent = childElements(root, 'p')[parentParaIndex]
  if (!parent) return null
  const control = paragraphOwnControls(parent)[controlIndex]
  if (!control || localName(control) !== 'tbl') return null
  const ordinal = descendants(doc, 'tbl').indexOf(control)
  return ordinal >= 0 ? ordinal : null
}

function locateCellRect(
  layouts: PageLayoutSnapshot[],
  sections: Map<number, string>,
  index: DocumentIndex,
  nodeId: string
): LocatedChangeRect | null {
  const match = /^sec(\d+):tblord:(\d+):r(\d+)c(\d+)$/.exec(nodeId)
  if (!match) return null
  const sectionIndex = Number(match[1])
  const tableOrdinal = Number(match[2])
  const row = Number(match[3])
  const col = Number(match[4])
  const cell = index.cells.find((item) => item.nodeId === nodeId)
  if (!cell) return null

  for (const layout of layouts) {
    for (const control of layout.controls) {
      if (control.type !== 'table') continue
      const secIdx = control.secIdx ?? layout.pageInfo.sectionIndex ?? 0
      if (secIdx !== sectionIndex) continue
      if (control.paraIdx == null || control.controlIdx == null) continue
      const ordinal = tableOrdinalForControl(sections, sectionIndex, control.paraIdx, control.controlIdx)
      if (ordinal !== tableOrdinal) continue
      const box = control.cells?.find((item) => item.row === row && item.col === col)
      if (!box) continue
      const rect = { x: box.x, y: box.y, w: box.w, h: box.h }
      if (!rectOnPage(rect, layout.pageInfo)) continue
      return { page: layout.page, rect }
    }
  }
  return null
}

function bodyParagraphIndex(index: DocumentIndex, sectionIndex: number, nodeId: string): number | null {
  const body = index.paragraphs.filter(
    (paragraph) => paragraph.sectionPath === sectionPath(sectionIndex) && !paragraph.inHeaderFooter && !paragraph.cellNodeId
  )
  const found = body.findIndex((paragraph) => paragraph.nodeId === nodeId)
  return found >= 0 ? found : null
}

function locateBodyParagraphRect(
  layouts: PageLayoutSnapshot[],
  index: DocumentIndex,
  nodeId: string
): LocatedChangeRect | null {
  const match = /^sec(\d+):pord:(\d+)$/.exec(nodeId)
  if (!match) return null
  const sectionIndex = Number(match[1])
  const paragraphIndex = bodyParagraphIndex(index, sectionIndex, nodeId)
  if (paragraphIndex == null) return null

  for (const layout of layouts) {
    const runs = layout.textRuns.filter(
      (run) => (run.secIdx ?? sectionIndex) === sectionIndex && run.paraIdx === paragraphIndex && run.parentParaIdx == null
    )
    const controls = layout.controls.filter(
      (control) => (control.secIdx ?? sectionIndex) === sectionIndex && control.paraIdx === paragraphIndex
    )
    const rect = unionRects([
      ...runs.map(runRect),
      ...controls.map((control) => ({ x: control.x, y: control.y, w: control.w, h: control.h }))
    ])
    if (!rect || !rectOnPage(rect, layout.pageInfo)) continue
    return { page: layout.page, rect }
  }
  return null
}

export function locateChangeRect(
  layouts: PageLayoutSnapshot[],
  sections: Map<number, string>,
  index: DocumentIndex,
  nodeId: string
): LocatedChangeRect | null {
  if (!nodeId || layouts.length === 0) return null
  if (isCellNodeId(nodeId)) return locateCellRect(layouts, sections, index, nodeId)
  if (!isParagraphNodeId(nodeId)) return null
  const paragraph = index.paragraphs.find((item) => item.nodeId === nodeId)
  if (!paragraph) return null
  if (paragraph.inHeaderFooter) return null
  if (paragraph.cellNodeId) return locateCellRect(layouts, sections, index, paragraph.cellNodeId)
  return locateBodyParagraphRect(layouts, index, nodeId)
}

export function locateChangeRects(
  layouts: PageLayoutSnapshot[],
  sections: Map<number, string>,
  index: DocumentIndex | null,
  changes: DocumentChange[]
): Array<LocatedChangeRect & { change: DocumentChange }> {
  if (!index) return []
  const located: Array<LocatedChangeRect & { change: DocumentChange }> = []
  for (const change of changes) {
    const hit = locateChangeRect(layouts, sections, index, change.nodeId)
    if (!hit) continue
    located.push({ change, page: hit.page, rect: hit.rect })
  }
  return located
}

export function pageForChange(
  layouts: PageLayoutSnapshot[],
  sections: Map<number, string>,
  index: DocumentIndex | null,
  change: DocumentChange | null
): number | null {
  if (!change || !index) return null
  return locateChangeRect(layouts, sections, index, change.nodeId)?.page ?? null
}

export function sectionIndexOfNode(nodeId: string): number | null {
  const match = /^sec(\d+):/.exec(nodeId)
  if (!match) return null
  const sectionIndex = Number(match[1])
  return Number.isFinite(sectionIndex) ? sectionIndex : sectionIndexFromPath(`Contents/section${sectionIndex}.xml`)
}

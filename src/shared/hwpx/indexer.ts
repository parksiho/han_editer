import type { DocumentIndex, FormSlot, IndexedCell, IndexedParagraph, IndexedTable } from '../types'
import { ancestor, attr, descendants, isElement, localName, parseXml, textOf } from './xml'
import type { HwpxPackage } from './package'
import type { Element as XmlElement } from '@xmldom/xmldom'

function sectionIndexFromPath(path: string): number {
  const m = /section(\d+)\.xml$/i.exec(path)
  return m ? Number(m[1]) : 0
}

function paragraphNodeId(sectionIdx: number, para: XmlElement, ordinal: number): string {
  const id = attr(para, 'id')
  return id ? `sec${sectionIdx}:p:${id}` : `sec${sectionIdx}:pord:${ordinal}`
}

function firstCharPr(para: XmlElement): string {
  const runs = descendants(para, 'run')
  for (const run of runs) {
    if (ancestor(run, 'p') === para) return attr(run, 'charPrIDRef', '0')
  }
  return '0'
}

function collectParagraphs(sectionXml: string, sectionPath: string): IndexedParagraph[] {
  const doc = parseXml(sectionXml)
  const sectionIdx = sectionIndexFromPath(sectionPath)
  const paras = descendants(doc, 'p')
  return paras.map((para, ordinal) => {
    const cell = ancestor(para, 'tc')
    const table = ancestor(para, 'tbl')
    const header = ancestor(para, 'header')
    const footer = ancestor(para, 'footer')
    const tableNodeId = table ? `sec${sectionIdx}:tbl:${attr(table, 'id') || String(ordinal)}` : undefined
    let cellNodeId: string | undefined
    if (cell && table) {
      const addr = descendants(cell, 'cellAddr')[0]
      const row = addr ? attr(addr, 'rowAddr', '0') : '0'
      const col = addr ? attr(addr, 'colAddr', '0') : '0'
      cellNodeId = `${tableNodeId}:r${row}c${col}`
    }
    return {
      nodeId: paragraphNodeId(sectionIdx, para, ordinal),
      sectionPath,
      paraId: attr(para, 'id'),
      text: textOf(para),
      paraPrIDRef: attr(para, 'paraPrIDRef', '0'),
      firstCharPrIDRef: firstCharPr(para),
      inHeaderFooter: Boolean(header || footer),
      tableNodeId,
      cellNodeId
    }
  })
}

function collectTables(sectionXml: string, sectionPath: string): IndexedTable[] {
  const doc = parseXml(sectionXml)
  const sectionIdx = sectionIndexFromPath(sectionPath)
  const tables = descendants(doc, 'tbl')
  return tables.map((tbl, tblOrdinal) => {
    const tableNodeId = `sec${sectionIdx}:tbl:${attr(tbl, 'id') || String(tblOrdinal)}`
    const cells: IndexedCell[] = descendants(tbl, 'tc')
      .filter((tc) => ancestor(tc, 'tbl') === tbl)
      .map((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        const span = descendants(tc, 'cellSpan')[0]
        const rowAddr = Number(addr ? attr(addr, 'rowAddr', '0') : '0')
        const colAddr = Number(addr ? attr(addr, 'colAddr', '0') : '0')
        const paragraphs = descendants(tc, 'p').filter((p) => ancestor(p, 'tc') === tc)
        return {
          nodeId: `${tableNodeId}:r${rowAddr}c${colAddr}`,
          sectionPath,
          tableNodeId,
          rowAddr,
          colAddr,
          rowSpan: Number(span ? attr(span, 'rowSpan', '1') : '1'),
          colSpan: Number(span ? attr(span, 'colSpan', '1') : '1'),
          borderFillIDRef: attr(tc, 'borderFillIDRef', ''),
          text: textOf(tc),
          paragraphIds: paragraphs.map((p, i) => paragraphNodeId(sectionIdx, p, i))
        }
      })
    return {
      nodeId: tableNodeId,
      sectionPath,
      rowCnt: Number(attr(tbl, 'rowCnt', '0')),
      colCnt: Number(attr(tbl, 'colCnt', '0')),
      cells
    }
  })
}

function looksLikeLabel(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (t.length > 24) return false
  return true
}

export function discoverFormSlots(tables: IndexedTable[]): FormSlot[] {
  const slots: FormSlot[] = []
  for (const table of tables) {
    const grid = new Map<string, IndexedCell>()
    for (const cell of table.cells) {
      for (let r = cell.rowAddr; r < cell.rowAddr + cell.rowSpan; r++) {
        for (let c = cell.colAddr; c < cell.colAddr + cell.colSpan; c++) {
          grid.set(`${r}:${c}`, cell)
        }
      }
    }
    const headerContext = table.cells
      .filter((c) => c.rowAddr === 0)
      .map((c) => c.text.trim())
      .filter(Boolean)

    for (const cell of table.cells) {
      if (!looksLikeLabel(cell.text)) continue
      const right = grid.get(`${cell.rowAddr}:${cell.colAddr + cell.colSpan}`)
      const below = grid.get(`${cell.rowAddr + cell.rowSpan}:${cell.colAddr}`)
      const target = right && right.nodeId !== cell.nodeId ? right : below && below.nodeId !== cell.nodeId ? below : null
      if (!target) continue
      if (looksLikeLabel(target.text) && target.text.trim() !== '') continue
      slots.push({
        slotId: `${cell.nodeId}->${target.nodeId}`,
        labelNodeId: cell.nodeId,
        targetNodeId: target.nodeId,
        labelText: cell.text.trim(),
        currentText: target.text,
        headerContext,
        rowAddr: target.rowAddr,
        colAddr: target.colAddr
      })
    }
  }
  return slots
}

export function indexHwpxPackage(pkg: HwpxPackage): DocumentIndex {
  const paragraphs: IndexedParagraph[] = []
  const tables: IndexedTable[] = []
  for (const sectionPath of pkg.sectionPaths()) {
    const xml = pkg.getText(sectionPath)
    paragraphs.push(...collectParagraphs(xml, sectionPath))
    tables.push(...collectTables(xml, sectionPath))
  }
  const cells = tables.flatMap((t) => t.cells)
  return {
    paragraphs,
    tables,
    cells,
    formSlots: discoverFormSlots(tables)
  }
}

export function findParagraphElement(sectionXml: string, nodeId: string): { doc: ReturnType<typeof parseXml>; para: XmlElement } {
  const doc = parseXml(sectionXml)
  const sectionIdx = 0
  const paras = descendants(doc, 'p')
  for (let i = 0; i < paras.length; i++) {
    const id = paragraphNodeId(sectionIndexFromPath(nodeId.startsWith('sec') ? `section${nodeId.slice(3, 4)}.xml` : 'section0.xml'), paras[i], i)
    if (id === nodeId || paragraphNodeId(Number((/^sec(\d+)/.exec(nodeId) ?? ['', '0'])[1]), paras[i], i) === nodeId) {
      return { doc, para: paras[i] }
    }
  }
  throw new Error(`문단을 찾을 수 없습니다: ${nodeId}`)
}

export function resolveParagraph(sectionXml: string, sectionPath: string, nodeId: string): XmlElement {
  const paras = collectParagraphs(sectionXml, sectionPath)
  const found = paras.find((p) => p.nodeId === nodeId)
  if (!found) throw new Error(`문단을 찾을 수 없습니다: ${nodeId}`)
  const doc = parseXml(sectionXml)
  const all = descendants(doc, 'p')
  const idx = paras.findIndex((p) => p.nodeId === nodeId)
  const para = all[idx]
  if (!para || !isElement(para) || localName(para) !== 'p') {
    throw new Error(`문단 DOM을 확인할 수 없습니다: ${nodeId}`)
  }
  return para
}

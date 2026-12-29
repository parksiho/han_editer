import type { DocumentIndex, FormSlot, IndexedCell, IndexedParagraph, IndexedTable } from '../types'
import { ancestor, attr, cellDirectParagraphs, cellDirectText, descendants, isElement, localName, paragraphDirectText, parseXml } from './xml'
import type { HwpxPackage } from './package'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'

export function sectionIndexFromPath(path: string): number {
  const m = /section(\d+)\.xml$/i.exec(path)
  return m ? Number(m[1]) : 0
}

export function paragraphNodeId(sectionIdx: number, ordinal: number): string {
  return `sec${sectionIdx}:pord:${ordinal}`
}

export function tableNodeId(sectionIdx: number, ordinal: number): string {
  return `sec${sectionIdx}:tblord:${ordinal}`
}

export function picNodeId(sectionIdx: number, ordinal: number): string {
  return `sec${sectionIdx}:picord:${ordinal}`
}

function firstCharPr(para: XmlElement): string {
  const runs = descendants(para, 'run')
  for (const run of runs) {
    if (ancestor(run, 'p') === para) return attr(run, 'charPrIDRef', '0')
  }
  return '0'
}

function tableOrdinalMap(doc: ReturnType<typeof parseXml>): Map<XmlElement, number> {
  const map = new Map<XmlElement, number>()
  descendants(doc, 'tbl').forEach((tbl, i) => map.set(tbl, i))
  return map
}

function collectParagraphs(sectionXml: string, sectionPath: string): IndexedParagraph[] {
  const doc = parseXml(sectionXml)
  const sectionIdx = sectionIndexFromPath(sectionPath)
  const tables = tableOrdinalMap(doc)
  const paras = descendants(doc, 'p')
  return paras.map((para, ordinal) => {
    const cell = ancestor(para, 'tc')
    const table = ancestor(para, 'tbl')
    const header = ancestor(para, 'header')
    const footer = ancestor(para, 'footer')
    const tblOrd = table ? tables.get(table) : undefined
    const tblId = tblOrd !== undefined ? tableNodeId(sectionIdx, tblOrd) : undefined
    let cellNodeId: string | undefined
    if (cell && tblId) {
      const addr = descendants(cell, 'cellAddr')[0]
      const row = addr ? attr(addr, 'rowAddr', '0') : '0'
      const col = addr ? attr(addr, 'colAddr', '0') : '0'
      cellNodeId = `${tblId}:r${row}c${col}`
    }
    return {
      nodeId: paragraphNodeId(sectionIdx, ordinal),
      sectionPath,
      paraId: attr(para, 'id'),
      text: paragraphDirectText(para),
      paraPrIDRef: attr(para, 'paraPrIDRef', '0'),
      firstCharPrIDRef: firstCharPr(para),
      inHeaderFooter: Boolean(header || footer),
      tableNodeId: tblId,
      cellNodeId
    }
  })
}

function collectTables(sectionXml: string, sectionPath: string): IndexedTable[] {
  const doc = parseXml(sectionXml)
  const sectionIdx = sectionIndexFromPath(sectionPath)
  const paras = descendants(doc, 'p')
  const tables = descendants(doc, 'tbl')
  return tables.map((tbl, tblOrdinal) => {
    const tblId = tableNodeId(sectionIdx, tblOrdinal)
    const cells: IndexedCell[] = descendants(tbl, 'tc')
      .filter((tc) => ancestor(tc, 'tbl') === tbl)
      .map((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        const span = descendants(tc, 'cellSpan')[0]
        const rowAddr = Number(addr ? attr(addr, 'rowAddr', '0') : '0')
        const colAddr = Number(addr ? attr(addr, 'colAddr', '0') : '0')
        const paragraphs = cellDirectParagraphs(tc)
        return {
          nodeId: `${tblId}:r${rowAddr}c${colAddr}`,
          sectionPath,
          tableNodeId: tblId,
          rowAddr,
          colAddr,
          rowSpan: Number(span ? attr(span, 'rowSpan', '1') : '1'),
          colSpan: Number(span ? attr(span, 'colSpan', '1') : '1'),
          borderFillIDRef: attr(tc, 'borderFillIDRef', ''),
          text: cellDirectText(tc),
          paragraphIds: paragraphs.map((p) => paragraphNodeId(sectionIdx, paras.indexOf(p)))
        }
      })
    return {
      nodeId: tblId,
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

    const preferredTarget = (cell: IndexedCell): IndexedCell | null => {
      const right = grid.get(`${cell.rowAddr}:${cell.colAddr + cell.colSpan}`)
      const below = grid.get(`${cell.rowAddr + cell.rowSpan}:${cell.colAddr}`)
      if (right && right.nodeId !== cell.nodeId) return right
      if (below && below.nodeId !== cell.nodeId) return below
      return null
    }
    const valueMemo = new Map<string, boolean>()
    const isValueCell = (cell: IndexedCell, stack: Set<string>): boolean => {
      const cached = valueMemo.get(cell.nodeId)
      if (cached != null) return cached
      if (stack.has(cell.nodeId)) return false
      stack.add(cell.nodeId)
      const left = cell.colAddr > 0 ? grid.get(`${cell.rowAddr}:${cell.colAddr - 1}`) : undefined
      const above = cell.rowAddr > 0 ? grid.get(`${cell.rowAddr - 1}:${cell.colAddr}`) : undefined
      const fromLeft = Boolean(
        left && left.nodeId !== cell.nodeId && looksLikeLabel(left.text) && !isValueCell(left, stack)
      )
      const fromAbove = Boolean(
        above &&
          above.nodeId !== cell.nodeId &&
          above.colAddr === cell.colAddr &&
          above.colSpan === cell.colSpan &&
          looksLikeLabel(above.text) &&
          !isValueCell(above, stack) &&
          preferredTarget(above)?.nodeId === cell.nodeId
      )
      const value = fromLeft || fromAbove
      valueMemo.set(cell.nodeId, value)
      stack.delete(cell.nodeId)
      return value
    }

    for (const cell of table.cells) {
      if (!looksLikeLabel(cell.text)) continue
      if (isValueCell(cell, new Set())) continue
      const target = preferredTarget(cell)
      if (!target) continue
      if (looksLikeLabel(target.text) && target.text.trim() !== '' && !isValueCell(target, new Set())) continue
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

export function isParagraphNodeId(nodeId: string): boolean {
  return /^sec\d+:pord:\d+$/.test(nodeId)
}

export function isCellNodeId(nodeId: string): boolean {
  return /^sec\d+:tblord:\d+:r\d+c\d+$/.test(nodeId)
}

export function isTableNodeId(nodeId: string): boolean {
  return /^sec\d+:tblord:\d+$/.test(nodeId)
}

export function isPicNodeId(nodeId: string): boolean {
  return /^sec\d+:picord:\d+$/.test(nodeId)
}

export class SlotResolveError extends Error {
  readonly code: 'missing' | 'ambiguous' | 'invalid'
  readonly query: string
  readonly candidates: string[]

  constructor(code: 'missing' | 'ambiguous' | 'invalid', query: string, candidates: string[], message: string) {
    super(message)
    this.name = 'SlotResolveError'
    this.code = code
    this.query = query
    this.candidates = candidates
  }
}

export function resolveFormSlotTarget(
  index: DocumentIndex,
  query: { nodeId?: string; label?: string }
): string {
  const nodeId = query.nodeId?.trim()
  const label = query.label?.trim()

  if (nodeId && (isCellNodeId(nodeId) || isParagraphNodeId(nodeId) || isTableNodeId(nodeId))) {
    const exists =
      index.cells.some((c) => c.nodeId === nodeId) ||
      index.paragraphs.some((p) => p.nodeId === nodeId) ||
      index.tables.some((t) => t.nodeId === nodeId)
    if (!exists) {
      throw new SlotResolveError('missing', nodeId, [], `요청한 nodeId가 문서에 없습니다: ${nodeId}`)
    }
    return nodeId
  }

  const needle = (label || nodeId || '').trim()
  if (!needle) {
    throw new SlotResolveError('invalid', '', [], '슬롯을 지정하려면 고유한 nodeId 또는 유일한 라벨이 필요합니다.')
  }

  const matches = index.formSlots.filter((slot) => slot.labelText === needle || slot.slotId === needle || slot.targetNodeId === needle)
  if (matches.length === 1) return matches[0].targetNodeId
  if (matches.length === 0) {
    throw new SlotResolveError('missing', needle, [], `라벨/슬롯을 찾지 못했습니다: ${needle}`)
  }
  throw new SlotResolveError(
    'ambiguous',
    needle,
    matches.map((slot) => `${slot.slotId} -> ${slot.targetNodeId}`),
    `라벨/슬롯이 여러 개와 일치해 대상을 확정할 수 없습니다: ${needle} (${matches.map((slot) => slot.targetNodeId).join(', ')})`
  )
}

export function resolveParagraphInDoc(doc: XmlDocument, sectionPath: string, nodeId: string): XmlElement {
  const sectionIdx = sectionIndexFromPath(sectionPath)
  const match = /^sec(\d+):pord:(\d+)$/.exec(nodeId)
  if (!match || Number(match[1]) !== sectionIdx) {
    throw new Error(`문단 nodeId 형식이 올바르지 않습니다: ${nodeId}`)
  }
  const para = descendants(doc, 'p')[Number(match[2])]
  if (!para || !isElement(para) || localName(para) !== 'p') {
    throw new Error(`문단 DOM을 확인할 수 없습니다: ${nodeId}`)
  }
  return para
}

export function resolveCellInDoc(doc: XmlDocument, nodeId: string): XmlElement {
  const match = /^sec(\d+):tblord:(\d+):r(\d+)c(\d+)$/.exec(nodeId)
  if (!match) {
    throw new Error(`셀 nodeId 형식이 올바르지 않습니다: ${nodeId}`)
  }
  const table = descendants(doc, 'tbl')[Number(match[2])]
  if (!table) throw new Error(`표를 찾을 수 없습니다: ${nodeId}`)
  const cells = descendants(table, 'tc').filter((tc) => ancestor(tc, 'tbl') === table)
  const hits = cells.filter((cell) => {
    const addr = descendants(cell, 'cellAddr')[0]
    return Boolean(addr && attr(addr, 'rowAddr') === match[3] && attr(addr, 'colAddr') === match[4])
  })
  if (hits.length === 1) return hits[0]
  if (hits.length === 0) throw new Error(`셀 DOM을 확인할 수 없습니다: ${nodeId}`)
  throw new Error(`셀 주소가 중복되어 대상을 확정할 수 없습니다: ${nodeId}`)
}

export function resolveTableInDoc(doc: XmlDocument, tableId: string): XmlElement {
  const match = /^sec(\d+):tblord:(\d+)$/.exec(tableId)
  if (!match) throw new Error(`표 nodeId 형식이 올바르지 않습니다: ${tableId}`)
  const tables = descendants(doc, 'tbl')
  const table = tables[Number(match[2])]
  if (!table) throw new Error(`표를 찾을 수 없습니다: ${tableId}`)
  return table
}

export function resolvePicInDoc(doc: XmlDocument, picId: string): XmlElement {
  const match = /^sec(\d+):picord:(\d+)$/.exec(picId)
  if (!match) throw new Error(`그림 nodeId 형식이 올바르지 않습니다: ${picId}`)
  const pics = descendants(doc, 'pic')
  const pic = pics[Number(match[2])]
  if (!pic) throw new Error(`그림을 찾을 수 없습니다: ${picId}`)
  return pic
}

export function resolveParagraph(sectionXml: string, sectionPath: string, nodeId: string): XmlElement {
  return resolveParagraphInDoc(parseXml(sectionXml), sectionPath, nodeId)
}

export function resolveCell(sectionXml: string, nodeId: string): XmlElement {
  return resolveCellInDoc(parseXml(sectionXml), nodeId)
}

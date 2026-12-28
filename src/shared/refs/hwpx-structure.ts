import type { DocumentIndex, HwpxStructuredExtract, HwpxStructuredSection, HwpxStructuredTable, IndexedTable } from '../types'
import { loadHwpxPackage } from '../hwpx/package'
import { indexHwpxPackage } from '../hwpx/indexer'
import { listBinDataImages, toBinDataImageMeta } from '../hwpx/bindata'
export { formatStructuredExtract } from './format-structure'

function looksLikeHeading(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 40) return false
  if (/^[0-9]+[.)]/.test(t)) return true
  if (/^[□○●■▶※]/.test(t)) return true
  if (t.length <= 24 && !t.includes('.') && !t.includes('다.') && !t.includes('요.')) return true
  return false
}

function tableHeaders(table: IndexedTable): string[] {
  const headerCells = table.cells.filter((c) => c.rowAddr === 0).sort((a, b) => a.colAddr - b.colAddr)
  const headers = headerCells.map((c) => c.text.trim()).filter(Boolean)
  if (headers.length > 0) return headers
  return table.cells
    .filter((c) => c.colAddr === 0)
    .sort((a, b) => a.rowAddr - b.rowAddr)
    .map((c) => c.text.trim())
    .filter(Boolean)
}

function tableRows(table: IndexedTable): string[][] {
  const maxRow = table.cells.reduce((m, c) => Math.max(m, c.rowAddr), 0)
  const rows: string[][] = []
  for (let r = 0; r <= maxRow; r++) {
    const row = table.cells
      .filter((c) => c.rowAddr === r)
      .sort((a, b) => a.colAddr - b.colAddr)
      .map((c) => c.text.trim())
    if (row.some(Boolean)) rows.push(row)
  }
  return rows
}

function tableKeyValues(table: IndexedTable): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = []
  const byAddr = new Map(table.cells.map((c) => [`${c.rowAddr}:${c.colAddr}`, c]))
  for (const cell of table.cells) {
    const key = cell.text.trim()
    if (!key || key.length > 24) continue
    const right = byAddr.get(`${cell.rowAddr}:${cell.colAddr + cell.colSpan}`)
    if (right && right.nodeId !== cell.nodeId && right.text.trim() !== key) {
      out.push({ key, value: right.text.trim() })
    }
  }
  return out
}

export function extractStructuredFromIndex(index: DocumentIndex, fileName?: string): HwpxStructuredExtract {
  const sections: HwpxStructuredSection[] = []
  let current: HwpxStructuredSection = { heading: '본문', paragraphs: [] }
  for (const para of index.paragraphs) {
    if (para.inHeaderFooter || para.cellNodeId) continue
    const text = para.text.trim()
    if (!text) continue
    if (looksLikeHeading(text)) {
      if (current.paragraphs.length > 0 || current.heading !== '본문') sections.push(current)
      current = { heading: text, paragraphs: [] }
      continue
    }
    current.paragraphs.push(text)
  }
  if (current.paragraphs.length > 0 || current.heading !== '본문') sections.push(current)

  const tables: HwpxStructuredTable[] = index.tables.map((table) => ({
    tableId: table.nodeId,
    headers: tableHeaders(table),
    rows: tableRows(table),
    keyValues: tableKeyValues(table)
  }))

  return {
    fileName,
    sections,
    tables,
    images: [],
    plainText: index.paragraphs.map((p) => p.text).filter(Boolean).join('\n')
  }
}

export async function extractStructuredHwpx(bytes: Buffer | Uint8Array, fileName?: string): Promise<HwpxStructuredExtract> {
  const pkg = await loadHwpxPackage(bytes)
  const structured = extractStructuredFromIndex(indexHwpxPackage(pkg), fileName)
  structured.images = listBinDataImages(pkg).map(toBinDataImageMeta)
  return structured
}

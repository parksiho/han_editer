import type { Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants, localName } from '../hwpx/xml'
import { capExtractedText, wrapExtractError } from './extract-limits'
import { relsPathFor } from './ooxml-rels'
import { attrNs, collectLocalText, findRelationshipById, findRelationshipByType, parseOoxmlXml, readRelationships } from './ooxml-xml'
import { openSafeOoxmlZip, type SafeOoxmlZip } from './ooxml-zip'

const WORKBOOK_CANDIDATES = ['xl/workbook.xml', 'xl/Workbook.xml']

function columnIndexFromRef(ref: string): number | null {
  const match = /^\$?([A-Za-z]+)/.exec(ref.trim())
  if (!match) return null
  let index = 0
  for (const ch of match[1].toUpperCase()) {
    index = index * 26 + (ch.charCodeAt(0) - 64)
  }
  return index - 1
}

function sharedStringValue(si: XmlElement): string {
  return collectLocalText(si, (el) => localName(el) === 'rPh' || localName(el) === 'phoneticPr')
}

function inlineStringValue(cell: XmlElement): string {
  const inline = childElements(cell, 'is')[0] ?? descendants(cell, 'is')[0]
  if (!inline) return ''
  return collectLocalText(inline, (el) => localName(el) === 'rPh' || localName(el) === 'phoneticPr')
}

function cachedValue(cell: XmlElement): string {
  const value = childElements(cell, 'v')[0]
  return value?.textContent ?? ''
}

function formatBoolean(raw: string): string {
  if (raw === '1' || raw.toLowerCase() === 'true') return 'TRUE'
  if (raw === '0' || raw.toLowerCase() === 'false') return 'FALSE'
  return raw
}

function cellText(cell: XmlElement, shared: string[]): string {
  const type = attr(cell, 't')
  if (type === 's') {
    const index = Number(cachedValue(cell))
    return Number.isInteger(index) && index >= 0 && index < shared.length ? shared[index] : ''
  }
  if (type === 'inlineStr') return inlineStringValue(cell)
  if (type === 'b') return formatBoolean(cachedValue(cell))
  if (type === 'str' || type === 'e') return cachedValue(cell) || inlineStringValue(cell)
  const cached = cachedValue(cell)
  if (cached) return cached
  if (type === 'inlineStr') return inlineStringValue(cell)
  return ''
}

function formatSheetTable(name: string, rows: string[][]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const lines = [`## 시트: ${name}`]
  for (const row of rows) {
    const padded = Array.from({ length: width }, (_, i) => row[i] ?? '')
    lines.push(padded.join('\t'))
  }
  if (rows.length === 0) lines.push('(빈 시트)')
  return lines.join('\n')
}

async function loadSharedStrings(zip: SafeOoxmlZip, workbookPath: string): Promise<string[]> {
  const rels = await readRelationships(zip, relsPathFor(workbookPath), workbookPath)
  const sharedRel = findRelationshipByType(rels, '/sharedStrings')
  const path = sharedRel?.resolved ?? (zip.has('xl/sharedStrings.xml') ? 'xl/sharedStrings.xml' : '')
  if (!path || !zip.has(path)) return []
  const doc = parseOoxmlXml(await zip.readText(path), path)
  return descendants(doc, 'si').map((si) => sharedStringValue(si))
}

function extractSheetRows(xml: string, shared: string[]): string[][] {
  const doc = parseOoxmlXml(xml, 'worksheet')
  const sheetData = descendants(doc, 'sheetData')[0]
  if (!sheetData) return []
  const rows: string[][] = []
  for (const row of childElements(sheetData, 'row')) {
    const cells = childElements(row, 'c')
    let nextCol = 0
    const values: string[] = []
    for (const cell of cells) {
      const ref = attr(cell, 'r')
      const col = ref ? columnIndexFromRef(ref) : nextCol
      const index = col == null || col < 0 ? nextCol : col
      while (values.length < index) values.push('')
      values[index] = cellText(cell, shared)
      nextCol = index + 1
    }
    rows.push(values)
  }
  return rows
}

async function resolveWorkbookPath(zip: SafeOoxmlZip): Promise<string> {
  for (const candidate of WORKBOOK_CANDIDATES) {
    if (zip.has(candidate)) return candidate
  }
  if (zip.has('_rels/.rels')) {
    const rels = await readRelationships(zip, '_rels/.rels', '')
    const office = findRelationshipByType(rels, '/officeDocument')
    if (office && zip.has(office.resolved)) return office.resolved
  }
  throw new Error('xlsx 통합 문서 구조를 읽을 수 없습니다.')
}

export async function extractXlsxText(bytes: Buffer): Promise<string> {
  try {
    const zip = await openSafeOoxmlZip(bytes)
    const workbookPath = await resolveWorkbookPath(zip)
    const workbook = parseOoxmlXml(await zip.readText(workbookPath), workbookPath)
    const sheets = descendants(workbook, 'sheet')
    if (sheets.length === 0) throw new Error('xlsx 통합 문서에 시트가 없습니다.')
    const rels = await readRelationships(zip, relsPathFor(workbookPath), workbookPath)
    const shared = await loadSharedStrings(zip, workbookPath)
    const blocks: string[] = []

    for (const sheet of sheets) {
      const name = attr(sheet, 'name') || '시트'
      const relId = attrNs(sheet, 'id')
      const rel = relId ? findRelationshipById(rels, relId) : undefined
      const sheetPath = rel?.resolved
      if (!sheetPath || !zip.has(sheetPath)) {
        throw new Error(`xlsx 시트 '${name}' 데이터를 찾을 수 없습니다.`)
      }
      if (rel && !rel.type.toLowerCase().includes('worksheet') && !sheetPath.toLowerCase().includes('worksheet')) {
        continue
      }
      const rows = extractSheetRows(await zip.readText(sheetPath), shared)
      blocks.push(formatSheetTable(name, rows))
    }

    if (blocks.length === 0) throw new Error('xlsx 통합 문서에서 읽을 수 있는 시트가 없습니다.')
    return capExtractedText(blocks.join('\n\n'))
  } catch (error) {
    throw wrapExtractError('xlsx', error)
  }
}

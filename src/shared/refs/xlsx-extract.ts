import type { Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants, localName } from '../hwpx/xml'
import {
  EXTRACTED_TEXT_TRUNCATION_MARK,
  MAX_EXTRACTED_TEXT_CHARS,
  wrapExtractError
} from './extract-limits'
import { relsPathFor } from './ooxml-rels'
import { attrNs, collectLocalText, findRelationshipById, findRelationshipByType, parseOoxmlXml, readRelationships } from './ooxml-xml'
import { openSafeOoxmlZip, type SafeOoxmlZip } from './ooxml-zip'
import {
  dateKindForStyle,
  formatExcelSerial,
  formatIsoDateCell,
  isDate1904Flag,
  parseStyleTable,
  type XlsxStyleTable
} from './xlsx-dates'

const WORKBOOK_CANDIDATES = ['xl/workbook.xml', 'xl/Workbook.xml']
const MAX_EXCEL_COLUMNS = 16_384
const SHORT_EMPTY_GAP = 32

interface ExtractBudget {
  text: string
  truncated: boolean
}

interface PlacedCell {
  col: number
  ref: string
  text: string
  forceLabel?: boolean
}

function columnIndexFromRef(ref: string): number | null {
  const match = /^\$?([A-Za-z]+)/.exec(ref.trim())
  if (!match) return null
  const letters = match[1].toUpperCase()
  if (letters.length > 3) return null
  let index = 0
  for (const ch of letters) {
    index = index * 26 + (ch.charCodeAt(0) - 64)
    if (index > MAX_EXCEL_COLUMNS) return null
  }
  const col = index - 1
  if (col < 0 || col >= MAX_EXCEL_COLUMNS) return null
  return col
}

function columnLetters(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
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

function maybeFormatNumeric(raw: string, cell: XmlElement, styles: XlsxStyleTable): string {
  const kind = dateKindForStyle(styles, attr(cell, 's'))
  if (!kind) return raw
  const serial = Number(raw)
  if (!Number.isFinite(serial)) return raw
  return formatExcelSerial(serial, styles.date1904, kind) ?? raw
}

function cellText(cell: XmlElement, shared: string[], styles: XlsxStyleTable): string {
  const type = attr(cell, 't')
  if (type === 's') {
    const index = Number(cachedValue(cell))
    return Number.isInteger(index) && index >= 0 && index < shared.length ? shared[index] : ''
  }
  if (type === 'inlineStr') return inlineStringValue(cell)
  if (type === 'b') return formatBoolean(cachedValue(cell))
  if (type === 'd') return formatIsoDateCell(cachedValue(cell) || inlineStringValue(cell))
  if (type === 'str' || type === 'e') return cachedValue(cell) || inlineStringValue(cell)
  const cached = cachedValue(cell)
  if (cached) return maybeFormatNumeric(cached, cell, styles)
  return ''
}

function appendBudget(budget: ExtractBudget, chunk: string): boolean {
  if (budget.truncated) return false
  if (budget.text.length + chunk.length <= MAX_EXTRACTED_TEXT_CHARS) {
    budget.text += chunk
    return true
  }
  budget.text += chunk.slice(0, MAX_EXTRACTED_TEXT_CHARS - budget.text.length)
  budget.truncated = true
  return false
}

function formatSparseRow(cells: PlacedCell[]): string {
  if (cells.length === 0) return ''
  const ordered = [...cells].sort((a, b) => a.col - b.col)
  const parts: string[] = []
  let lastCol = -1
  for (const cell of ordered) {
    const gap = cell.col - lastCol - 1
    if (cell.forceLabel || gap > SHORT_EMPTY_GAP) {
      parts.push(`[${cell.ref}] ${cell.text}`)
    } else {
      for (let i = 0; i < gap; i++) parts.push('')
      parts.push(cell.text)
    }
    lastCol = cell.col
  }
  return parts.join('\t')
}

async function loadSharedStrings(zip: SafeOoxmlZip, workbookPath: string): Promise<string[]> {
  const rels = await readRelationships(zip, relsPathFor(workbookPath), workbookPath)
  const sharedRel = findRelationshipByType(rels, '/sharedStrings')
  const path = sharedRel?.resolved ?? (zip.has('xl/sharedStrings.xml') ? 'xl/sharedStrings.xml' : '')
  if (!path || !zip.has(path)) return []
  const doc = parseOoxmlXml(await zip.readText(path), path)
  return descendants(doc, 'si').map((si) => sharedStringValue(si))
}

async function loadStyles(zip: SafeOoxmlZip, workbookPath: string, date1904: boolean): Promise<XlsxStyleTable> {
  const rels = await readRelationships(zip, relsPathFor(workbookPath), workbookPath)
  const stylesRel = findRelationshipByType(rels, '/styles')
  const path = stylesRel?.resolved ?? (zip.has('xl/styles.xml') ? 'xl/styles.xml' : '')
  if (!path || !zip.has(path)) return parseStyleTable(null, date1904)
  return parseStyleTable(await zip.readText(path), date1904)
}

function extractSheetRowsStreaming(
  xml: string,
  shared: string[],
  styles: XlsxStyleTable,
  budget: ExtractBudget
): boolean {
  const doc = parseOoxmlXml(xml, 'worksheet')
  const sheetData = descendants(doc, 'sheetData')[0]
  if (!sheetData) return appendBudget(budget, '(빈 시트)')
  let sawRow = false
  for (const row of childElements(sheetData, 'row')) {
    const placed: PlacedCell[] = []
    let nextCol = 0
    for (const cell of childElements(row, 'c')) {
      const ref = attr(cell, 'r')
      const parsed = ref ? columnIndexFromRef(ref) : nextCol
      if (parsed == null) {
        const text = cellText(cell, shared, styles)
        if (text === '') continue
        placed.push({
          col: Math.min(nextCol, MAX_EXCEL_COLUMNS - 1),
          ref: ref || `${columnLetters(Math.min(nextCol, MAX_EXCEL_COLUMNS - 1))}${attr(row, 'r') || ''}`,
          text,
          forceLabel: true
        })
        continue
      }
      const text = cellText(cell, shared, styles)
      nextCol = parsed + 1
      if (text === '') continue
      placed.push({
        col: parsed,
        ref: ref || `${columnLetters(parsed)}${attr(row, 'r') || ''}`,
        text
      })
    }
    if (placed.length === 0) continue
    const line = formatSparseRow(placed)
    sawRow = true
    if (!appendBudget(budget, `\n${line}`)) return false
  }
  if (!sawRow) return appendBudget(budget, '\n(빈 시트)')
  return true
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
    const date1904 = descendants(workbook, 'workbookPr').some((pr) => isDate1904Flag(attr(pr, 'date1904')))
    const shared = await loadSharedStrings(zip, workbookPath)
    const styles = await loadStyles(zip, workbookPath, date1904)
    const budget: ExtractBudget = { text: '', truncated: false }
    let extractedSheets = 0

    for (const sheet of sheets) {
      if (budget.truncated) break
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
      if (extractedSheets > 0 && !appendBudget(budget, '\n\n')) break
      if (!appendBudget(budget, `## 시트: ${name}`)) break
      const completed = extractSheetRowsStreaming(await zip.readText(sheetPath), shared, styles, budget)
      extractedSheets += 1
      if (!completed) break
    }

    if (extractedSheets === 0) throw new Error('xlsx 통합 문서에서 읽을 수 있는 시트가 없습니다.')
    return budget.truncated ? `${budget.text}${EXTRACTED_TEXT_TRUNCATION_MARK}` : budget.text
  } catch (error) {
    throw wrapExtractError('xlsx', error)
  }
}

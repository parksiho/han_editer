import { containsExecutableMarkup } from '../capture/marker-schema'

export const WIREFRAME_CARD_TYPES = ['kpi', 'table', 'line', 'bar', 'spark', 'progress', 'input', 'button', 'select', 'checkbox', 'link', 'query', 'form', 'panel'] as const
export type WireframeCardType = (typeof WIREFRAME_CARD_TYPES)[number]
export const WIREFRAME_FIELD_TYPES = ['input', 'button', 'select', 'checkbox', 'link'] as const
export type WireframeFieldType = (typeof WIREFRAME_FIELD_TYPES)[number]

export const WIREFRAME_GRID_COLS_MIN = 1
export const WIREFRAME_GRID_COLS_MAX = 12
export const WIREFRAME_GRID_ROWS_MIN = 1
export const WIREFRAME_GRID_ROWS_MAX = 16
export const WIREFRAME_MAX_CARDS = 24
export const WIREFRAME_MAX_MENU_ITEMS = 12
export const WIREFRAME_LABEL_MAX = 40
export const WIREFRAME_TITLE_MAX = 60

export interface WireframeSidebar {
  logo: string
  userName: string
  items: string[]
  selected: number
}

export interface WireframeTopBar {
  temperature: boolean
  humidity: boolean
  time: boolean
  alarm: string
}

export interface WireframeGrid {
  cols: number
  rows: number
}

export interface WireframeField {
  type: WireframeFieldType
  n?: number
  label: string
  items?: string[]
}

export interface WireframeCard {
  type: WireframeCardType
  n?: number
  title: string
  col: number
  row: number
  colSpan: number
  rowSpan: number
  unit?: string
  compare?: string
  headers?: string[]
  rows?: string[][]
  legend?: string[]
  items?: string[]
  fields?: WireframeField[]
}

export interface WireframeScreen {
  title: string
  sidebar?: WireframeSidebar
  topBar?: WireframeTopBar
  grid: WireframeGrid
  cards: WireframeCard[]
}

export interface WireframeDocument {
  existing: WireframeScreen
  changed: WireframeScreen
}

export interface WireframeParseSuccess {
  ok: true
  document: WireframeDocument
}

export interface WireframeParseFailure {
  ok: false
  error: string
}

export type WireframeParseResult = WireframeParseSuccess | WireframeParseFailure

const SCREEN_KEYS = ['title', 'sidebar', 'topBar', 'grid', 'cards']
const SIDEBAR_KEYS = ['logo', 'userName', 'items', 'selected']
const TOPBAR_KEYS = ['temperature', 'humidity', 'time', 'alarm']
const GRID_KEYS = ['cols', 'rows']
const CARD_KEYS = ['type', 'n', 'title', 'col', 'row', 'colSpan', 'rowSpan', 'unit', 'compare', 'headers', 'rows', 'legend', 'items', 'fields']
const FIELD_KEYS = ['type', 'n', 'label', 'items']
const DOCUMENT_KEYS = ['existing', 'changed']

function fail(error: string): WireframeParseFailure {
  return { ok: false, error }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extraKeys(rec: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(rec).some((key) => !allowed.includes(key))
}

function extractJsonCandidate(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const source = (fenced?.[1] ?? trimmed).trim()
  if (source.startsWith('{') || source.startsWith('[')) return source
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start >= 0 && end > start) return source.slice(start, end + 1)
  return null
}

function readLabel(value: unknown, field: string, max = WIREFRAME_LABEL_MAX): string | WireframeParseFailure {
  if (typeof value !== 'string') return fail(`${field}이 문자열이 아닙니다.`)
  const text = value.trim()
  if (!text) return fail(`${field}이 비어 있습니다.`)
  if (text.length > max) return fail(`${field}이 너무 깁니다.`)
  if (containsExecutableMarkup(text) || containsExecutableMarkup(value)) {
    return fail(`${field}에 HTML/스크립트가 있어 거부했습니다.`)
  }
  return text
}

function readOptionalLabel(value: unknown, field: string, max = WIREFRAME_LABEL_MAX): string | undefined | WireframeParseFailure {
  if (value == null) return undefined
  return readLabel(value, field, max)
}

function readBoolean(value: unknown, field: string, fallback: boolean): boolean | WireframeParseFailure {
  if (value == null) return fallback
  if (typeof value !== 'boolean') return fail(`${field}이 참/거짓이 아닙니다.`)
  return value
}

function readInt(value: unknown, field: string, min: number, max: number): number | WireframeParseFailure {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    return fail(`${field}이 ${min}~${max} 정수가 아닙니다.`)
  }
  return value as number
}

function isFailure(value: unknown): value is WireframeParseFailure {
  return Boolean(value) && typeof value === 'object' && (value as WireframeParseFailure).ok === false
}

function normalizeListItem(value: unknown): unknown {
  if (typeof value === 'string') return value
  if (!isRecord(value)) return value
  for (const key of ['label', 'name', 'title', 'text']) {
    if (typeof value[key] === 'string') return value[key]
  }
  return value
}

function readStringList(value: unknown, field: string, maxItems: number, maxLen = WIREFRAME_LABEL_MAX, normalizeObjects = false): string[] | WireframeParseFailure {
  if (!Array.isArray(value)) return fail(`${field}이 배열이 아닙니다.`)
  if (value.length === 0) return fail(`${field}이 비어 있습니다.`)
  if (value.length > maxItems) return fail(`${field}은 최대 ${maxItems}개까지입니다.`)
  const out: string[] = []
  for (let i = 0; i < value.length; i++) {
    const raw = normalizeObjects ? normalizeListItem(value[i]) : value[i]
    const item = readLabel(raw, `${field} ${i + 1}`, maxLen)
    if (isFailure(item)) return item
    out.push(item)
  }
  return out
}

function cardsOverlap(a: WireframeCard, b: WireframeCard): boolean {
  return a.col < b.col + b.colSpan && a.col + a.colSpan > b.col && a.row < b.row + b.rowSpan && a.row + a.rowSpan > b.row
}

function readSidebar(value: unknown, screenName: string): WireframeSidebar | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName} 왼쪽 메뉴가 객체가 아닙니다.`)
  if (extraKeys(value, SIDEBAR_KEYS)) return fail(`${screenName} 왼쪽 메뉴에 허용되지 않은 필드가 있습니다.`)
  const logo = readLabel(value.logo, `${screenName} 로고`)
  if (isFailure(logo)) return logo
  const userName = readLabel(value.userName, `${screenName} 사용자명`)
  if (isFailure(userName)) return userName
  const items = readStringList(value.items, `${screenName} 메뉴 항목`, WIREFRAME_MAX_MENU_ITEMS)
  if (isFailure(items)) return items
  const selected = readInt(value.selected, `${screenName} 선택 메뉴`, 0, items.length - 1)
  if (isFailure(selected)) return selected
  return { logo, userName, items, selected }
}

function readTopBar(value: unknown, screenName: string): WireframeTopBar | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName} 상단 바가 객체가 아닙니다.`)
  if (extraKeys(value, TOPBAR_KEYS)) return fail(`${screenName} 상단 바에 허용되지 않은 필드가 있습니다.`)
  const temperature = readBoolean(value.temperature, `${screenName} 온도`, true)
  if (isFailure(temperature)) return temperature
  const humidity = readBoolean(value.humidity, `${screenName} 습도`, true)
  if (isFailure(humidity)) return humidity
  const time = readBoolean(value.time, `${screenName} 시간`, true)
  if (isFailure(time)) return time
  const alarm = readOptionalLabel(value.alarm, `${screenName} 알람`) ?? '알람'
  if (isFailure(alarm)) return alarm
  return { temperature, humidity, time, alarm }
}

function readGrid(value: unknown, screenName: string): WireframeGrid | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName} 그리드가 객체가 아닙니다.`)
  if (extraKeys(value, GRID_KEYS)) return fail(`${screenName} 그리드에 허용되지 않은 필드가 있습니다.`)
  const cols = readInt(value.cols, `${screenName} 그리드 열`, WIREFRAME_GRID_COLS_MIN, WIREFRAME_GRID_COLS_MAX)
  if (isFailure(cols)) return cols
  const rows = readInt(value.rows, `${screenName} 그리드 행`, WIREFRAME_GRID_ROWS_MIN, WIREFRAME_GRID_ROWS_MAX)
  if (isFailure(rows)) return rows
  return { cols, rows }
}

function readTableRows(value: unknown, field: string, headerCount: number): string[][] | WireframeParseFailure {
  if (!Array.isArray(value)) return fail(`${field}이 배열이 아닙니다.`)
  if (value.length === 0) return fail(`${field}이 비어 있습니다.`)
  if (value.length > 12) return fail(`${field}은 최대 12행까지입니다.`)
  const rows: string[][] = []
  for (let r = 0; r < value.length; r++) {
    const row = value[r]
    if (!Array.isArray(row)) return fail(`${field} ${r + 1}행이 배열이 아닙니다.`)
    if (row.length !== headerCount) return fail(`${field} ${r + 1}행의 칸 수가 헤더와 다릅니다.`)
    const cells: string[] = []
    for (let c = 0; c < row.length; c++) {
      const cell = readLabel(row[c], `${field} ${r + 1}행 ${c + 1}칸`)
      if (isFailure(cell)) return cell
      cells.push(cell)
    }
    rows.push(cells)
  }
  return rows
}

function readField(value: unknown, cardIndex: number, fieldIndex: number, screenName: string): WireframeField | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1}이 객체가 아닙니다.`)
  if (extraKeys(value, FIELD_KEYS)) return fail(`${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1}에 허용되지 않은 필드가 있습니다.`)
  if (typeof value.type !== 'string' || !WIREFRAME_FIELD_TYPES.includes(value.type as WireframeFieldType)) {
    return fail(`${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1}의 부품 종류가 허용 목록에 없습니다.`)
  }
  const type = value.type as WireframeFieldType
  const label = readLabel(value.label, `${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1} 라벨`, WIREFRAME_TITLE_MAX)
  if (isFailure(label)) return label
  const field: WireframeField = { type, label }
  if (value.n != null) {
    const number = readInt(value.n, `${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1} 번호`, 1, 20)
    if (isFailure(number)) return number
    field.n = number
  }
  if (type === 'select' || type === 'checkbox') {
    const source = type === 'checkbox' && value.items == null ? [label] : value.items
    const items = readStringList(source, `${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1} 항목`, 8, WIREFRAME_LABEL_MAX, true)
    if (isFailure(items)) return items
    field.items = items
  } else if (value.items != null) {
    return fail(`${screenName} 카드 ${cardIndex + 1} 필드 ${fieldIndex + 1}의 항목은 선택 상자·체크박스에만 쓸 수 있습니다.`)
  }
  return field
}

function normalizeButtonCard(value: Record<string, unknown>, index: number, screenName: string): Record<string, unknown> | WireframeParseFailure {
  if (value.type !== 'button') return value
  const hasTitle = Object.prototype.hasOwnProperty.call(value, 'title')
  const hasLabel = Object.prototype.hasOwnProperty.call(value, 'label')
  if (hasTitle && hasLabel) {
    return fail(`${screenName} 카드 ${index + 1} 버튼에 title과 label을 함께 쓸 수 없습니다.`)
  }
  if (!hasTitle && hasLabel) {
    const { label, ...rest } = value
    return { ...rest, title: label }
  }
  return value
}

function readCard(value: unknown, index: number, screenName: string, grid: WireframeGrid): WireframeCard | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName} 카드 ${index + 1}이 객체가 아닙니다.`)
  const normalized = normalizeButtonCard(value, index, screenName)
  if (isFailure(normalized)) return normalized
  if (extraKeys(normalized, CARD_KEYS)) return fail(`${screenName} 카드 ${index + 1}에 허용되지 않은 필드가 있습니다.`)
  if (typeof normalized.type !== 'string' || !WIREFRAME_CARD_TYPES.includes(normalized.type as WireframeCardType)) {
    return fail(`${screenName} 카드 ${index + 1}의 부품 종류가 허용 목록에 없습니다.`)
  }
  const type = normalized.type as WireframeCardType
  const title = readLabel(normalized.title, `${screenName} 카드 ${index + 1} 제목`, WIREFRAME_TITLE_MAX)
  if (isFailure(title)) return title
  const col = readInt(value.col, `${screenName} 카드 ${index + 1} 열`, 0, grid.cols - 1)
  if (isFailure(col)) return col
  const row = readInt(value.row, `${screenName} 카드 ${index + 1} 행`, 0, grid.rows - 1)
  if (isFailure(row)) return row
  const colSpan = readInt(value.colSpan ?? 1, `${screenName} 카드 ${index + 1} 열 크기`, 1, grid.cols)
  if (isFailure(colSpan)) return colSpan
  const rowSpan = readInt(value.rowSpan ?? 1, `${screenName} 카드 ${index + 1} 행 크기`, 1, grid.rows)
  if (isFailure(rowSpan)) return rowSpan
  if (col + colSpan > grid.cols || row + rowSpan > grid.rows) {
    return fail(`${screenName} 카드 ${index + 1}이 그리드 범위를 벗어났습니다.`)
  }
  let n: number | undefined
  if (value.n != null) {
    const number = readInt(value.n, `${screenName} 카드 ${index + 1} 번호`, 1, 20)
    if (isFailure(number)) return number
    n = number
  }
  const unit = readOptionalLabel(value.unit, `${screenName} 카드 ${index + 1} 단위`)
  if (isFailure(unit)) return unit
  const compare = readOptionalLabel(value.compare, `${screenName} 카드 ${index + 1} 비교`)
  if (isFailure(compare)) return compare

  const card: WireframeCard = { type, title, col, row, colSpan, rowSpan }
  if (n != null) card.n = n
  if (unit) card.unit = unit
  if (compare) card.compare = compare

  if (type === 'table') {
    const headers = readStringList(value.headers, `${screenName} 카드 ${index + 1} 표 헤더`, 8)
    if (isFailure(headers)) return headers
    const rows = readTableRows(value.rows, `${screenName} 카드 ${index + 1} 표 행`, headers.length)
    if (isFailure(rows)) return rows
    card.headers = headers
    card.rows = rows
  } else if (value.headers != null || value.rows != null) {
    return fail(`${screenName} 카드 ${index + 1}의 표 필드는 표 부품에만 쓸 수 있습니다.`)
  }

  if (type === 'line') {
    const legend = readStringList(value.legend, `${screenName} 카드 ${index + 1} 범례`, 4)
    if (isFailure(legend)) return legend
    card.legend = legend
  } else if (value.legend != null) {
    return fail(`${screenName} 카드 ${index + 1}의 범례는 선 그래프에만 쓸 수 있습니다.`)
  }

  if (type === 'progress' || type === 'select' || type === 'checkbox' || type === 'query') {
    const source = type === 'checkbox' && value.items == null ? [title] : value.items
    const items = readStringList(source, `${screenName} 카드 ${index + 1} 항목`, 8, WIREFRAME_LABEL_MAX, true)
    if (isFailure(items)) return items
    card.items = items
  } else if (value.items != null) {
    return fail(`${screenName} 카드 ${index + 1}의 항목은 진행 막대·선택 상자·체크박스·조회조건에만 쓸 수 있습니다.`)
  }

  if (type === 'form' || type === 'panel') {
    if (!Array.isArray(value.fields) || value.fields.length === 0) {
      return fail(`${screenName} 카드 ${index + 1}의 폼 필드 배열이 없습니다.`)
    }
    if (value.fields.length > 12) return fail(`${screenName} 카드 ${index + 1}의 폼 필드는 최대 12개까지입니다.`)
    const fields: WireframeField[] = []
    for (let i = 0; i < value.fields.length; i++) {
      const field = readField(value.fields[i], index, i, screenName)
      if (isFailure(field)) return field
      fields.push(field)
    }
    card.fields = fields
  } else if (value.fields != null) {
    return fail(`${screenName} 카드 ${index + 1}의 fields 는 폼 패널에만 쓸 수 있습니다.`)
  }

  return card
}

function readScreen(value: unknown, screenName: string): WireframeScreen | WireframeParseFailure {
  if (!isRecord(value)) return fail(`${screenName}이 객체가 아닙니다.`)
  if (extraKeys(value, SCREEN_KEYS)) return fail(`${screenName}에 허용되지 않은 필드가 있습니다.`)
  const title = readLabel(value.title, `${screenName} 제목`, WIREFRAME_TITLE_MAX)
  if (isFailure(title)) return title
  let sidebar: WireframeSidebar | undefined
  if (value.sidebar != null) {
    const parsedSidebar = readSidebar(value.sidebar, screenName)
    if (isFailure(parsedSidebar)) return parsedSidebar
    sidebar = parsedSidebar
  }
  let topBar: WireframeTopBar | undefined
  if (value.topBar != null) {
    const parsedTopBar = readTopBar(value.topBar, screenName)
    if (isFailure(parsedTopBar)) return parsedTopBar
    topBar = parsedTopBar
  }
  const grid = readGrid(value.grid, screenName)
  if (isFailure(grid)) return grid
  if (!Array.isArray(value.cards)) return fail(`${screenName} 카드 배열이 없습니다.`)
  if (value.cards.length === 0) return fail(`${screenName} 카드가 없습니다.`)
  if (value.cards.length > WIREFRAME_MAX_CARDS) return fail(`${screenName} 카드는 최대 ${WIREFRAME_MAX_CARDS}개까지입니다.`)
  const cards: WireframeCard[] = []
  for (let i = 0; i < value.cards.length; i++) {
    const card = readCard(value.cards[i], i, screenName, grid)
    if (isFailure(card)) return card
    cards.push(card)
  }
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      if (cardsOverlap(cards[i], cards[j])) {
        return fail(`${screenName} 카드 ${i + 1}과 ${j + 1}의 그리드 위치가 겹칩니다.`)
      }
    }
  }
  const numbers = numberedWireframeCards({ title, grid, cards }).map((item) => item.n)
  if (new Set(numbers).size !== numbers.length) {
    return fail(`${screenName} 카드 번호가 중복되었습니다.`)
  }
  const screen: WireframeScreen = { title, grid, cards }
  if (sidebar) screen.sidebar = sidebar
  if (topBar) screen.topBar = topBar
  return screen
}

export function validateWireframeDocument(value: unknown): WireframeParseResult {
  if (!isRecord(value)) return fail('와이어프레임 JSON은 { "existing": ..., "changed": ... } 객체여야 합니다.')
  if (extraKeys(value, DOCUMENT_KEYS)) return fail('와이어프레임 JSON에 허용되지 않은 필드가 있습니다.')
  const existing = readScreen(value.existing, '기존화면')
  if (isFailure(existing)) return existing
  const changed = readScreen(value.changed, '변경화면')
  if (isFailure(changed)) return changed
  return { ok: true, document: { existing, changed } }
}

export function parseWireframeJson(raw: unknown): WireframeParseResult {
  if (typeof raw !== 'string') {
    if (raw && typeof raw === 'object') return validateWireframeDocument(raw)
    return fail('와이어프레임 데이터는 JSON 문자열이어야 합니다.')
  }
  if (containsExecutableMarkup(raw)) {
    return fail('AI 응답에 HTML/스크립트가 있어 실행하지 않고 거부했습니다.')
  }
  const candidate = extractJsonCandidate(raw)
  if (!candidate) return fail('와이어프레임 JSON을 찾지 못했습니다.')
  if (containsExecutableMarkup(candidate)) {
    return fail('와이어프레임 JSON에 HTML/스크립트가 있어 거부했습니다.')
  }
  try {
    return validateWireframeDocument(JSON.parse(candidate) as unknown)
  } catch {
    return fail('와이어프레임 JSON을 해석하지 못했습니다.')
  }
}

export function numberedWireframeCards(screen: WireframeScreen): Array<{ n: number; title: string }> {
  const out: Array<{ n: number; title: string }> = []
  for (const card of screen.cards) {
    if (card.n != null) out.push({ n: card.n, title: card.title })
    for (const field of card.fields ?? []) {
      if (field.n != null) out.push({ n: field.n, title: field.label })
    }
  }
  return out.sort((a, b) => a.n - b.n)
}

export function wireframeDescriptionMarkers(document: WireframeDocument): Array<{ n: number; x: number; y: number; name: string }> {
  const numbered = numberedWireframeCards(document.changed)
  const source = numbered.length > 0 ? numbered : numberedWireframeCards(document.existing)
  return source.map((card) => ({ n: card.n, x: 0, y: 0, name: card.title }))
}

export function cloneWireframeDocument(document: WireframeDocument): WireframeDocument {
  return JSON.parse(JSON.stringify(document)) as WireframeDocument
}

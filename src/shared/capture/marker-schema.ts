export const MARKER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['markers'],
  properties: {
    markers: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'x', 'y', 'name'],
        properties: {
          n: { type: 'integer', minimum: 1, maximum: 20 },
          number: { type: 'integer', minimum: 1, maximum: 20 },
          x: { type: 'number', minimum: 0, maximum: 1 },
          y: { type: 'number', minimum: 0, maximum: 1 },
          name: { type: 'string', minLength: 1, maxLength: 80 }
        }
      }
    }
  }
} as const

export interface CaptureMarker {
  n: number
  x: number
  y: number
  name: string
}

export interface MarkerParseSuccess {
  ok: true
  markers: CaptureMarker[]
}

export interface MarkerParseFailure {
  ok: false
  error: string
}

export type MarkerParseResult = MarkerParseSuccess | MarkerParseFailure

const SCRIPTISH = /<\s*\/?\s*(script|iframe|object|embed|link|style|svg|img|html|body)\b/i
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/

export function containsExecutableMarkup(text: string): boolean {
  return SCRIPTISH.test(text) || HTML_TAG.test(text) || /javascript\s*:/i.test(text)
}

function fail(error: string): MarkerParseFailure {
  return { ok: false, error }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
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

function readMarker(value: unknown, index: number): CaptureMarker | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `마커 ${index + 1}이 객체가 아닙니다.`
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.some((key) => !['n', 'number', 'x', 'y', 'name'].includes(key))) {
    return `마커 ${index + 1}에 허용되지 않은 필드가 있습니다.`
  }
  const numberValue = rec.n ?? rec.number
  if (rec.n != null && rec.number != null && rec.n !== rec.number) {
    return `마커 ${index + 1}의 번호 필드가 서로 다릅니다.`
  }
  if (!Number.isInteger(numberValue) || (numberValue as number) < 1 || (numberValue as number) > 20) {
    return `마커 ${index + 1}의 번호가 1~20 정수가 아닙니다.`
  }
  if (!isFiniteNumber(rec.x) || rec.x < 0 || rec.x > 1) {
    return `마커 ${index + 1}의 x 좌표가 0~1 범위를 벗어났습니다.`
  }
  if (!isFiniteNumber(rec.y) || rec.y < 0 || rec.y > 1) {
    return `마커 ${index + 1}의 y 좌표가 0~1 범위를 벗어났습니다.`
  }
  if (typeof rec.name !== 'string') {
    return `마커 ${index + 1}의 이름이 문자열이 아닙니다.`
  }
  const name = rec.name.trim()
  if (!name || name.length > 80) {
    return `마커 ${index + 1}의 이름이 비어 있거나 너무 깁니다.`
  }
  if (containsExecutableMarkup(name) || containsExecutableMarkup(JSON.stringify(rec))) {
    return `마커 ${index + 1}에 HTML/스크립트가 있어 거부했습니다.`
  }
  return { n: numberValue as number, x: rec.x, y: rec.y, name }
}

export function parseMarkerJson(raw: unknown): MarkerParseResult {
  if (typeof raw !== 'string') {
    if (raw && typeof raw === 'object') {
      return validateMarkerDocument(raw)
    }
    return fail('마커 데이터는 JSON 문자열이어야 합니다.')
  }
  if (containsExecutableMarkup(raw)) {
    return fail('AI 응답에 HTML/스크립트가 있어 실행하지 않고 거부했습니다.')
  }
  const candidate = extractJsonCandidate(raw)
  if (!candidate) return fail('마커 JSON을 찾지 못했습니다.')
  if (containsExecutableMarkup(candidate)) {
    return fail('마커 JSON에 HTML/스크립트가 있어 거부했습니다.')
  }
  try {
    return validateMarkerDocument(JSON.parse(candidate) as unknown)
  } catch {
    return fail('마커 JSON을 해석하지 못했습니다.')
  }
}

export function validateMarkerDocument(value: unknown): MarkerParseResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('마커 JSON은 { "markers": [...] } 객체여야 합니다.')
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.some((key) => key !== 'markers')) {
    return fail('마커 JSON에 허용되지 않은 필드가 있습니다.')
  }
  if (!Array.isArray(rec.markers)) {
    return fail('markers 배열이 없습니다.')
  }
  if (rec.markers.length > 20) {
    return fail('마커는 최대 20개까지입니다.')
  }
  const markers: CaptureMarker[] = []
  for (let i = 0; i < rec.markers.length; i++) {
    const parsed = readMarker(rec.markers[i], i)
    if (typeof parsed === 'string') return fail(parsed)
    markers.push(parsed)
  }
  const numbers = markers.map((marker) => marker.n)
  const unique = new Set(numbers)
  if (unique.size !== numbers.length) {
    return fail('마커 번호가 중복되었습니다.')
  }
  const ordered = [...markers].sort((a, b) => a.n - b.n)
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].n !== i + 1) {
      return fail('마커 번호는 1부터 빠짐없이 이어져야 합니다.')
    }
  }
  return { ok: true, markers: ordered }
}

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function nextMarkerNumber(markers: CaptureMarker[]): number {
  return markers.reduce((max, marker) => Math.max(max, marker.n), 0) + 1
}

export function renumberMarkers(markers: CaptureMarker[]): CaptureMarker[] {
  return [...markers]
    .sort((a, b) => a.n - b.n)
    .map((marker, index) => ({ ...marker, n: index + 1 }))
}

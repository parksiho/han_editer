import type { Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants } from '../hwpx/xml'
import { parseOoxmlXml } from './ooxml-xml'

export type DateFormatKind = 'date' | 'time' | 'datetime'

export interface XlsxStyleTable {
  date1904: boolean
  kinds: Array<DateFormatKind | null>
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58])
const BUILTIN_TIME_FORMATS = new Set([18, 19, 20, 21, 45, 46, 47])
const BUILTIN_DATETIME_FORMATS = new Set([22])
const DAY_MS = 86_400_000

export function isDate1904Flag(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true'
}

export function classifyBuiltinNumFmt(numFmtId: number): DateFormatKind | null {
  if (BUILTIN_DATETIME_FORMATS.has(numFmtId)) return 'datetime'
  if (BUILTIN_DATE_FORMATS.has(numFmtId)) return 'date'
  if (BUILTIN_TIME_FORMATS.has(numFmtId)) return 'time'
  return null
}

export function classifyFormatCode(formatCode: string): DateFormatKind | null {
  let hasDate = false
  let hasTime = false
  let hasMonthToken = false
  const code = formatCode
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]
    if (ch === '"') {
      i += 1
      while (i < code.length && code[i] !== '"') i += 1
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 1
      continue
    }
    if (ch === '[') {
      const end = code.indexOf(']', i + 1)
      const inner = (end >= 0 ? code.slice(i + 1, end) : code.slice(i + 1)).trim()
      if (/^[hms]+$/i.test(inner)) hasTime = true
      i = end >= 0 ? end : code.length
      continue
    }
    const lower = ch.toLowerCase()
    if (lower === 'y' || lower === 'd') hasDate = true
    else if (lower === 'h' || lower === 's') hasTime = true
    else if (lower === 'm') hasMonthToken = true
  }
  if (!hasDate && !hasTime && !hasMonthToken) return null
  if (hasTime && !hasDate && !looksLikeMonthFormat(formatCode, hasMonthToken)) return 'time'
  if (hasTime && (hasDate || hasMonthToken)) return 'datetime'
  return 'date'
}

function looksLikeMonthFormat(formatCode: string, hasMonthToken: boolean): boolean {
  if (!hasMonthToken) return false
  return /y|d/i.test(stripFormatNoise(formatCode))
}

function stripFormatNoise(formatCode: string): string {
  let out = ''
  for (let i = 0; i < formatCode.length; i++) {
    const ch = formatCode[i]
    if (ch === '"') {
      i += 1
      while (i < formatCode.length && formatCode[i] !== '"') i += 1
      continue
    }
    if (ch === '\\' || ch === '_' || ch === '*') {
      i += 1
      continue
    }
    if (ch === '[') {
      const end = formatCode.indexOf(']', i + 1)
      i = end >= 0 ? end : formatCode.length
      continue
    }
    out += ch
  }
  return out
}

export function parseStyleTable(stylesXml: string | null, date1904: boolean): XlsxStyleTable {
  if (!stylesXml) return { date1904, kinds: [] }
  const doc = parseOoxmlXml(stylesXml, 'styles')
  const custom = new Map<number, string>()
  for (const fmt of descendants(doc, 'numFmt')) {
    const id = Number(attr(fmt, 'numFmtId'))
    if (Number.isInteger(id)) custom.set(id, attr(fmt, 'formatCode'))
  }
  const cellXfs = descendants(doc, 'cellXfs')[0]
  const xfs = cellXfs ? childElements(cellXfs, 'xf') : []
  const kinds = xfs.map((xf) => kindFromXf(xf, custom))
  return { date1904, kinds }
}

function kindFromXf(xf: XmlElement, custom: Map<number, string>): DateFormatKind | null {
  const numFmtId = Number(attr(xf, 'numFmtId') || '0')
  if (!Number.isInteger(numFmtId)) return null
  const customCode = custom.get(numFmtId)
  if (customCode != null) return classifyFormatCode(customCode)
  return classifyBuiltinNumFmt(numFmtId)
}

export function dateKindForStyle(styles: XlsxStyleTable, styleIndex: string): DateFormatKind | null {
  if (!styleIndex) return styles.kinds[0] ?? null
  const index = Number(styleIndex)
  if (!Number.isInteger(index) || index < 0 || index >= styles.kinds.length) return null
  return styles.kinds[index]
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

function formatTimeFromMs(timeMs: number, allowOverflowHours = false): string {
  const totalSeconds = allowOverflowHours
    ? Math.round(timeMs / 1000)
    : Math.round((((timeMs % DAY_MS) + DAY_MS) % DAY_MS) / 1000) % 86_400
  const hh = Math.floor(totalSeconds / 3600)
  const mm = Math.floor((totalSeconds % 3600) / 60)
  const ss = totalSeconds % 60
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}`
}

export function formatIsoDateCell(raw: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/.exec(raw.trim())
  if (!match) return raw.trim()
  if (!match[2]) return match[1]
  return `${match[1]} ${match[2].length === 5 ? `${match[2]}:00` : match[2]}`
}

export function formatExcelSerial(serial: number, date1904: boolean, kind: DateFormatKind): string | null {
  if (!Number.isFinite(serial)) return null
  if (kind === 'time') {
    return formatTimeFromMs(Math.round(serial * DAY_MS), serial >= 1 || serial < 0)
  }

  let days = Math.floor(serial)
  let frac = serial - days
  if (frac < 0) {
    days -= 1
    frac += 1
  }
  let timeMs = Math.round(frac * DAY_MS)
  if (timeMs >= DAY_MS) {
    timeMs -= DAY_MS
    days += 1
  }

  let ymd: string
  if (!date1904 && days === 60) {
    ymd = '1900-02-29'
  } else {
    let utcMs: number
    if (date1904) {
      utcMs = Date.UTC(1904, 0, 1) + days * DAY_MS
    } else {
      const adjusted = days < 60 ? days : days - 1
      utcMs = Date.UTC(1899, 11, 31) + adjusted * DAY_MS
    }
    const date = new Date(utcMs)
    ymd = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  }

  const time = formatTimeFromMs(timeMs)
  if (kind === 'date' && timeMs === 0) return ymd
  return timeMs === 0 ? ymd : `${ymd} ${time}`
}

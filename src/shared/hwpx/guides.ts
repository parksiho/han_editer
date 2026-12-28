import { attr, cellDirectParagraphs, cellDirectText, descendants, directRuns, paragraphDirectText, parseXml } from './xml'
import type { Element as XmlElement } from '@xmldom/xmldom'

export interface CharPrStyle {
  id: string
  textColor: string
  italic: boolean
  height: number
}

const GUIDE_TEXT_RE =
  /(?:\[\s*작성\s*예시[^\]]*\]|※\s*작성\s*요령|작성\s*요령\s*[:：]|\[\s*작성\s*요령[^\]]*\]|\[\s*예시[^\]]*\]|\[\s*기재\s*요령[^\]]*\]|플레이스홀더|placeholder)/i

export function parseCharProperties(headerXml: string): Map<string, CharPrStyle> {
  const map = new Map<string, CharPrStyle>()
  if (!headerXml.trim()) return map
  const doc = parseXml(headerXml)
  for (const charPr of descendants(doc, 'charPr')) {
    const id = attr(charPr, 'id')
    if (!id) continue
    const italic = descendants(charPr, 'italic').length > 0 || attr(charPr, 'italic') === '1'
    map.set(id, {
      id,
      textColor: (attr(charPr, 'textColor', '#000000') || '#000000').toUpperCase(),
      italic,
      height: Number(attr(charPr, 'height', '1000'))
    })
  }
  return map
}

export function isGrayColor(color: string): boolean {
  const hex = color.replace('#', '').trim()
  if (!/^[0-9A-F]{6}$/i.test(hex)) return false
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const avg = (r + g + b) / 3
  return max - min <= 24 && avg >= 96 && avg <= 192
}

export function isGuideCharPr(style: CharPrStyle | undefined): boolean {
  if (!style) return false
  return style.italic || isGrayColor(style.textColor)
}

export function isGuideText(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  return GUIDE_TEXT_RE.test(t)
}

export function findBodyCharPrId(styles: Map<string, CharPrStyle>, fallback = '0'): string {
  const preferred = styles.get('0')
  if (preferred && !isGuideCharPr(preferred) && (preferred.textColor === '#000000' || preferred.textColor === 'NONE')) {
    return '0'
  }
  for (const style of styles.values()) {
    if (!style.italic && (style.textColor === '#000000' || style.textColor === '' || style.textColor === 'NONE')) {
      return style.id
    }
  }
  return fallback
}

export function paragraphCharPrId(para: XmlElement): string {
  const run = directRuns(para)[0]
  return run ? attr(run, 'charPrIDRef', '') : ''
}

export function paragraphHasExplicitStyle(para: XmlElement): boolean {
  const runs = directRuns(para)
  if (runs.length === 0) return false
  return runs.some((run) => Boolean(attr(run, 'charPrIDRef')))
}

export function paragraphIsEmptyRun(para: XmlElement): boolean {
  const runs = directRuns(para)
  if (runs.length === 0) return true
  return paragraphDirectText(para).trim() === ''
}

export function isGuideParagraph(para: XmlElement, styles: Map<string, CharPrStyle>): boolean {
  const text = paragraphDirectText(para)
  if (isGuideText(text)) return true
  const charPr = paragraphCharPrId(para)
  return Boolean(text.trim()) && isGuideCharPr(styles.get(charPr))
}

export function isGuideCell(cell: XmlElement, styles: Map<string, CharPrStyle>): boolean {
  const text = cellDirectText(cell)
  if (isGuideText(text)) return true
  return cellDirectParagraphs(cell).some((para) => isGuideParagraph(para, styles))
}

export function applyCharPrToParagraph(para: XmlElement, charPrIDRef: string): void {
  for (const run of directRuns(para)) {
    run.setAttribute('charPrIDRef', charPrIDRef)
  }
}

export function applyParaPrToParagraph(para: XmlElement, paraPrIDRef: string): void {
  para.setAttribute('paraPrIDRef', paraPrIDRef)
}

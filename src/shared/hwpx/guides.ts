import { attr, cellDirectParagraphs, cellDirectText, descendants, directRuns, paragraphDirectText, parseXml } from './xml'
import type { Element as XmlElement } from '@xmldom/xmldom'

export interface CharPrStyle {
  id: string
  textColor: string
  italic: boolean
  bold: boolean
  underline: boolean
  height: number
}

const GUIDE_TEXT_RE =
  /(?:<\s*작성\s*예시\s*>|\[\s*작성\s*예시[^\]]*\]|작성\s*요령|작성\s*방법|작성방법|\[\s*예시\s*\]|\[\s*작성\s*요령[^\]]*\]|\[\s*기재\s*요령[^\]]*\]|플레이스홀더|placeholder)/i

const GUIDE_KEYWORD_RE = /(?:작성|기재|예시|안내|삭제|입력|참고|유의|기입|서술)/

export function parseCharProperties(headerXml: string): Map<string, CharPrStyle> {
  const map = new Map<string, CharPrStyle>()
  if (!headerXml.trim()) return map
  const doc = parseXml(headerXml)
  for (const charPr of descendants(doc, 'charPr')) {
    const id = attr(charPr, 'id')
    if (!id) continue
    const italic = descendants(charPr, 'italic').length > 0 || attr(charPr, 'italic') === '1'
    const bold = descendants(charPr, 'bold').length > 0 || attr(charPr, 'bold') === '1'
    const underline = descendants(charPr, 'underline').length > 0 || attr(charPr, 'underline') === '1'
    map.set(id, {
      id,
      textColor: (attr(charPr, 'textColor', '#000000') || '#000000').toUpperCase(),
      italic,
      bold,
      underline,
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

export function isFillGuideCharPr(style: CharPrStyle | undefined): boolean {
  if (!style) return false
  if (style.bold || style.underline) return false
  if (isGuideCharPr(style)) return true
  const color = (style.textColor || '').toUpperCase()
  return Boolean(color) && color !== '#000000' && color !== 'NONE'
}

export function isEmphasisCharPr(style: CharPrStyle | undefined): boolean {
  if (!style) return false
  if (style.bold || style.underline) return true
  const color = style.textColor
  if (!color || color === '#000000' || color === 'NONE') return false
  return !isGrayColor(color)
}

export function isGuideText(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (GUIDE_TEXT_RE.test(t)) return true
  return t.includes('※') && GUIDE_KEYWORD_RE.test(t)
}

function isBodyColor(style: CharPrStyle): boolean {
  return style.textColor === '#000000' || style.textColor === '' || style.textColor === 'NONE'
}

export function findBodyCharPrId(styles: Map<string, CharPrStyle>): string | null {
  const preferred = styles.get('0')
  if (preferred && !isGuideCharPr(preferred) && isBodyColor(preferred)) return '0'
  for (const style of styles.values()) {
    if (!style.italic && !style.bold && isBodyColor(style)) return style.id
  }
  for (const style of styles.values()) {
    if (!isGuideCharPr(style) && styles.has(style.id)) return style.id
  }
  return null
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

export function isGuideParagraph(para: XmlElement, _styles?: Map<string, CharPrStyle>): boolean {
  return isGuideText(paragraphDirectText(para))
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

export function applyBodyCharPrToGuideRuns(
  para: XmlElement,
  styles: Map<string, CharPrStyle>,
  bodyId: string,
  previousWasGuide: boolean
): void {
  for (const run of directRuns(para)) {
    const id = attr(run, 'charPrIDRef')
    const style = styles.get(id)
    if (isEmphasisCharPr(style)) continue
    if (isGuideCharPr(style) || previousWasGuide) {
      run.setAttribute('charPrIDRef', bodyId)
    }
  }
}

export function applyParaPrToParagraph(para: XmlElement, paraPrIDRef: string): void {
  para.setAttribute('paraPrIDRef', paraPrIDRef)
}

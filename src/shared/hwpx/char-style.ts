import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants, localName, parseXml, serializeXml } from './xml'

export interface TextStylePatch {
  fontName?: string
  fontSizePt?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  textColor?: string
}

export interface ResolvedCharStyle {
  id: string
  fontName: string
  fontSizePt: number
  bold: boolean
  italic: boolean
  underline: boolean
  textColor: string
}

const FONT_REF_LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'] as const
const TEXT_COLOR_RE = /^#[0-9A-Fa-f]{6}$/

export class CharStyleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CharStyleError'
  }
}

export function parseHeaderXml(headerXml: string): XmlDocument {
  if (!headerXml.trim()) throw new CharStyleError('Contents/header.xml 이 비어 있습니다.')
  return parseXml(headerXml)
}

export function serializeHeaderXml(doc: XmlDocument): string {
  return serializeXml(doc)
}

export function headerIdSet(doc: XmlDocument, local: string): Set<string> {
  const ids = new Set<string>()
  for (const el of descendants(doc, local)) {
    const id = attr(el, 'id')
    if (id) ids.add(id)
  }
  return ids
}

export function pickExistingId(preferred: string | undefined, ids: Set<string>, label: string): string {
  if (preferred && ids.has(preferred)) return preferred
  if (ids.has('0')) return '0'
  const first = [...ids][0]
  if (!first) throw new CharStyleError(`header.xml 에 유효한 ${label} ID가 없습니다.`)
  return first
}

export function validateTextStylePatch(patch: TextStylePatch): TextStylePatch {
  const next: TextStylePatch = {}
  if (patch.fontName !== undefined) {
    const name = patch.fontName.trim()
    if (!name) throw new CharStyleError('fontName 이 비어 있습니다.')
    next.fontName = name
  }
  if (patch.fontSizePt !== undefined) {
    if (typeof patch.fontSizePt !== 'number' || !Number.isFinite(patch.fontSizePt) || patch.fontSizePt < 1 || patch.fontSizePt > 200) {
      throw new CharStyleError(`fontSizePt 는 1~200 범위여야 합니다: ${String(patch.fontSizePt)}`)
    }
    next.fontSizePt = patch.fontSizePt
  }
  if (patch.bold !== undefined) {
    if (typeof patch.bold !== 'boolean') throw new CharStyleError(`bold 는 boolean 이어야 합니다: ${String(patch.bold)}`)
    next.bold = patch.bold
  }
  if (patch.italic !== undefined) {
    if (typeof patch.italic !== 'boolean') throw new CharStyleError(`italic 는 boolean 이어야 합니다: ${String(patch.italic)}`)
    next.italic = patch.italic
  }
  if (patch.underline !== undefined) {
    if (typeof patch.underline !== 'boolean') {
      throw new CharStyleError(`underline 는 boolean 이어야 합니다: ${String(patch.underline)}`)
    }
    next.underline = patch.underline
  }
  if (patch.textColor !== undefined) {
    if (!TEXT_COLOR_RE.test(patch.textColor)) {
      throw new CharStyleError(`textColor 는 #RRGGBB 형식이어야 합니다: ${patch.textColor}`)
    }
    next.textColor = patch.textColor.toUpperCase()
  }
  if (
    next.fontName === undefined &&
    next.fontSizePt === undefined &&
    next.bold === undefined &&
    next.italic === undefined &&
    next.underline === undefined &&
    next.textColor === undefined
  ) {
    throw new CharStyleError('set_text_style 에는 변경할 서식 속성이 하나 이상 필요합니다.')
  }
  return next
}

function charPropertiesEl(doc: XmlDocument): XmlElement {
  const el = descendants(doc, 'charProperties')[0]
  if (!el) throw new CharStyleError('header.xml 에 hh:charProperties 가 없습니다.')
  return el
}

function fontfacesEl(doc: XmlDocument): XmlElement {
  const el = descendants(doc, 'fontfaces')[0]
  if (!el) throw new CharStyleError('header.xml 에 hh:fontfaces 가 없습니다.')
  return el
}

function findCharPr(doc: XmlDocument, id: string): XmlElement | null {
  return descendants(doc, 'charPr').find((el) => attr(el, 'id') === id) ?? null
}

function hasFlag(charPr: XmlElement, name: string): boolean {
  return childElements(charPr, name).length > 0 || attr(charPr, name) === '1'
}

function fontNameOf(doc: XmlDocument, charPr: XmlElement): string {
  const fontRef = childElements(charPr, 'fontRef')[0]
  const hangulId = fontRef ? attr(fontRef, 'hangul', '0') : '0'
  const hangulFace = descendants(doc, 'fontface').find((face) => attr(face, 'lang').toUpperCase() === 'HANGUL')
  const fonts = hangulFace ? childElements(hangulFace, 'font') : descendants(doc, 'font')
  const hit = fonts.find((font) => attr(font, 'id') === hangulId)
  return hit ? attr(hit, 'face') : ''
}

export function readCharStyle(doc: XmlDocument, charPrId: string): ResolvedCharStyle {
  const charPr = findCharPr(doc, charPrId) ?? descendants(doc, 'charPr')[0]
  if (!charPr) throw new CharStyleError(`charPr 를 찾을 수 없습니다: ${charPrId}`)
  const height = Number(attr(charPr, 'height', '1000'))
  return {
    id: attr(charPr, 'id'),
    fontName: fontNameOf(doc, charPr),
    fontSizePt: Number.isFinite(height) ? height / 100 : 10,
    bold: hasFlag(charPr, 'bold'),
    italic: hasFlag(charPr, 'italic'),
    underline: hasFlag(charPr, 'underline'),
    textColor: (attr(charPr, 'textColor', '#000000') || '#000000').toUpperCase()
  }
}

export function summarizeCharStyle(style: ResolvedCharStyle): string {
  return [
    `font=${style.fontName || '?'}`,
    `size=${style.fontSizePt}pt`,
    `bold=${style.bold}`,
    `italic=${style.italic}`,
    `underline=${style.underline}`,
    `color=${style.textColor}`
  ].join('; ')
}

function nextNumericId(ids: Iterable<string>): string {
  let max = -1
  for (const id of ids) {
    const n = Number(id)
    if (Number.isInteger(n) && n > max) max = n
  }
  return String(max + 1)
}

function syncItemCnt(parent: XmlElement, childName: string, attrName: string): void {
  parent.setAttribute(attrName, String(childElements(parent, childName).length))
}

function ensureFontOnFace(face: XmlElement, fontName: string): string {
  const fonts = childElements(face, 'font')
  const existing = fonts.find((font) => attr(font, 'face') === fontName)
  if (existing) return attr(existing, 'id')
  const doc = face.ownerDocument
  if (!doc) throw new CharStyleError('fontface 문서를 확인할 수 없습니다.')
  const nextId = nextNumericId(fonts.map((font) => attr(font, 'id')))
  const font = doc.createElement('hh:font')
  font.setAttribute('id', nextId)
  font.setAttribute('face', fontName)
  font.setAttribute('type', 'TTF')
  font.setAttribute('isEmbedded', '0')
  const template = fonts[0] ? childElements(fonts[0], 'typeInfo')[0] : null
  if (template) {
    font.appendChild(template.cloneNode(true))
  } else {
    const typeInfo = doc.createElement('hh:typeInfo')
    typeInfo.setAttribute('familyType', 'FCAT_GOTHIC')
    typeInfo.setAttribute('weight', '6')
    typeInfo.setAttribute('proportion', '4')
    typeInfo.setAttribute('contrast', '0')
    typeInfo.setAttribute('strokeVariation', '1')
    typeInfo.setAttribute('armStyle', '1')
    typeInfo.setAttribute('letterform', '1')
    typeInfo.setAttribute('midline', '1')
    typeInfo.setAttribute('xHeight', '1')
    font.appendChild(typeInfo)
  }
  face.appendChild(font)
  syncItemCnt(face, 'font', 'fontCnt')
  return nextId
}

export function ensureFontFaces(doc: XmlDocument, fontName: string): Record<(typeof FONT_REF_LANGS)[number], string> {
  const facesRoot = fontfacesEl(doc)
  const faces = childElements(facesRoot, 'fontface')
  if (faces.length === 0) throw new CharStyleError('header.xml 에 hh:fontface 가 없습니다.')
  const ids = {
    hangul: '0',
    latin: '0',
    hanja: '0',
    japanese: '0',
    other: '0',
    symbol: '0',
    user: '0'
  }
  for (const face of faces) {
    const lang = attr(face, 'lang').toLowerCase()
    const id = ensureFontOnFace(face, fontName)
    if ((FONT_REF_LANGS as readonly string[]).includes(lang)) {
      ids[lang as (typeof FONT_REF_LANGS)[number]] = id
    }
  }
  syncItemCnt(facesRoot, 'fontface', 'itemCnt')
  return ids
}

function setFlag(charPr: XmlElement, name: 'bold' | 'italic' | 'underline', enabled: boolean): void {
  const existing = childElements(charPr, name)
  if (!enabled) {
    for (const el of existing) charPr.removeChild(el)
    if (charPr.hasAttribute(name)) charPr.removeAttribute(name)
    return
  }
  if (existing.length > 0) return
  const doc = charPr.ownerDocument
  if (!doc) throw new CharStyleError('charPr 문서를 확인할 수 없습니다.')
  const el = doc.createElement(`hh:${name}`)
  if (name === 'underline') {
    el.setAttribute('type', 'BOTTOM')
    el.setAttribute('shape', 'SOLID')
    el.setAttribute('color', attr(charPr, 'textColor', '#000000') || '#000000')
  }
  charPr.appendChild(el)
}

function applyFontRef(charPr: XmlElement, ids: Record<(typeof FONT_REF_LANGS)[number], string>): void {
  let fontRef = childElements(charPr, 'fontRef')[0]
  if (!fontRef) {
    const doc = charPr.ownerDocument
    if (!doc) throw new CharStyleError('charPr 문서를 확인할 수 없습니다.')
    fontRef = doc.createElement('hh:fontRef')
    charPr.insertBefore(fontRef, charPr.firstChild)
  }
  for (const lang of FONT_REF_LANGS) {
    fontRef.setAttribute(lang, ids[lang])
  }
}

function charPrSignature(charPr: XmlElement): string {
  const attrs = [...Array.from({ length: charPr.attributes.length }, (_, i) => charPr.attributes.item(i))]
    .filter((item): item is NonNullable<typeof item> => Boolean(item) && item!.name !== 'id')
    .map((item) => `${item.name}=${item.value}`)
    .sort()
  const children: string[] = []
  for (const child of childElements(charPr)) {
    const childAttrs = [...Array.from({ length: child.attributes.length }, (_, i) => child.attributes.item(i))]
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .map((item) => `${item.name}=${item.value}`)
      .sort()
    children.push(`${localName(child)}:${childAttrs.join(',')}`)
  }
  return `${attrs.join('|')}::${children.join(';')}`
}

function findEquivalentCharPr(doc: XmlDocument, candidate: XmlElement): XmlElement | null {
  const signature = charPrSignature(candidate)
  return descendants(doc, 'charPr').find((el) => charPrSignature(el) === signature) ?? null
}

export function ensureStyledCharPr(doc: XmlDocument, sourceId: string, patch: TextStylePatch): { id: string; created: boolean } {
  const source = findCharPr(doc, sourceId) ?? descendants(doc, 'charPr')[0]
  if (!source) throw new CharStyleError(`복제할 charPr 가 없습니다: ${sourceId}`)
  const cloned = source.cloneNode(true)
  if (!cloned || cloned.nodeType !== 1) throw new CharStyleError('charPr 복제에 실패했습니다.')
  const next = cloned as XmlElement

  if (patch.fontSizePt !== undefined) {
    next.setAttribute('height', String(Math.round(patch.fontSizePt * 100)))
  }
  if (patch.textColor !== undefined) {
    next.setAttribute('textColor', patch.textColor)
  }
  if (patch.bold !== undefined) setFlag(next, 'bold', patch.bold)
  if (patch.italic !== undefined) setFlag(next, 'italic', patch.italic)
  if (patch.underline !== undefined) setFlag(next, 'underline', patch.underline)
  if (patch.fontName !== undefined) {
    applyFontRef(next, ensureFontFaces(doc, patch.fontName))
  }

  const equivalent = findEquivalentCharPr(doc, next)
  if (equivalent) return { id: attr(equivalent, 'id'), created: false }

  const props = charPropertiesEl(doc)
  const newId = nextNumericId(descendants(doc, 'charPr').map((el) => attr(el, 'id')))
  next.setAttribute('id', newId)
  props.appendChild(next)
  syncItemCnt(props, 'charPr', 'itemCnt')
  return { id: newId, created: true }
}

export function syncHeaderCounts(doc: XmlDocument): void {
  const facesRoot = descendants(doc, 'fontfaces')[0]
  if (facesRoot) {
    for (const face of childElements(facesRoot, 'fontface')) {
      syncItemCnt(face, 'font', 'fontCnt')
    }
    syncItemCnt(facesRoot, 'fontface', 'itemCnt')
  }
  const props = descendants(doc, 'charProperties')[0]
  if (props) syncItemCnt(props, 'charPr', 'itemCnt')
  const paraProps = descendants(doc, 'paraProperties')[0]
  if (paraProps) syncItemCnt(paraProps, 'paraPr', 'itemCnt')
}

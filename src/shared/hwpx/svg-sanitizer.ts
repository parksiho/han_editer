import { DOMParser, XMLSerializer, type Element as XmlElement, type Node as XmlNode } from '@xmldom/xmldom'
import { isElement, localName } from './xml'

const BLOCKED_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'link', 'meta', 'base'])
const URI_ATTRS = new Set(['href', 'xlink:href', 'src', 'xlink:src'])

function normalizeSvgMarkup(svg: string): string {
  return svg
    .replace(/<([A-Za-z][\w:.-]*)\//g, '<$1 ')
    .replace(/<\?xml[\s\S]*?\?>/i, '')
}

function isSafeUri(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  if (trimmed.startsWith('#')) return true
  if (/^data:image\/[a-zA-Z0-9.+-]+[;,]/i.test(trimmed)) return true
  if (/^(javascript|vbscript|data:text\/html)/i.test(trimmed)) return false
  if (/^https?:/i.test(trimmed)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) return false
  return true
}

function sanitizeElement(el: XmlElement): void {
  const attrs = Array.from({ length: el.attributes.length }, (_, i) => el.attributes.item(i)).filter(Boolean)
  for (const attr of attrs) {
    if (!attr) continue
    const name = attr.name
    const lower = name.toLowerCase()
    if (lower.startsWith('on')) {
      el.removeAttribute(name)
      continue
    }
    if (URI_ATTRS.has(lower) || lower.endsWith(':href')) {
      if (!isSafeUri(attr.value)) el.removeAttribute(name)
    }
    if (/javascript:|data:text\/html/i.test(attr.value)) {
      el.removeAttribute(name)
    }
  }
}

function walk(node: XmlNode): void {
  const children = Array.from({ length: node.childNodes.length }, (_, i) => node.childNodes.item(i)).filter(Boolean)
  for (const child of children) {
    if (!child) continue
    if (isElement(child)) {
      const tag = localName(child).toLowerCase()
      if (BLOCKED_TAGS.has(tag)) {
        child.parentNode?.removeChild(child)
        continue
      }
      sanitizeElement(child)
    }
    walk(child)
  }
}

function fallbackSanitize(svg: string): string {
  return svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<(foreignObject|iframe|object|embed|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(foreignObject|iframe|object|embed|script)\b[^>]*\/?>/gi, '')
    .replace(/[\s/]on[a-zA-Z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(['"])\s*(?:javascript:|data:text\/html|https?:)[\s\S]*?\1/gi, '')
    .replace(/javascript:/gi, '')
}

export function sanitizeSvg(svg: string): string {
  if (!svg) return ''
  const normalized = normalizeSvgMarkup(svg)
  try {
    const doc = new DOMParser().parseFromString(normalized, 'image/svg+xml')
    const err = doc.getElementsByTagName('parsererror')[0]
    if (err || !doc.documentElement) return fallbackSanitize(normalized)
    if (isElement(doc.documentElement)) sanitizeElement(doc.documentElement)
    walk(doc)
    return new XMLSerializer().serializeToString(doc)
  } catch {
    return fallbackSanitize(normalized)
  }
}

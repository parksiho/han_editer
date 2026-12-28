import { DOMParser, XMLSerializer, type Document as XmlDocument, type Element as XmlElement, type Node as XmlNode } from '@xmldom/xmldom'

export function parseXml(xml: string): XmlDocument {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const err = doc.getElementsByTagName('parsererror')[0]
  if (err) {
    throw new Error(`XML 파싱 실패: ${err.textContent ?? 'unknown'}`)
  }
  return doc
}

export function serializeXml(doc: XmlDocument): string {
  return new XMLSerializer().serializeToString(doc)
}

export function localName(node: XmlNode | null | undefined): string {
  if (!node) return ''
  const name = (node as XmlElement).tagName || node.nodeName || ''
  const idx = name.indexOf(':')
  return idx >= 0 ? name.slice(idx + 1) : name
}

export function isElement(node: XmlNode | null | undefined): node is XmlElement {
  return !!node && node.nodeType === 1
}

export function childElements(parent: XmlNode, name?: string): XmlElement[] {
  const out: XmlElement[] = []
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes.item(i)
    if (!isElement(child)) continue
    if (!name || localName(child) === name) out.push(child)
  }
  return out
}

export function descendants(root: XmlNode, name: string): XmlElement[] {
  const out: XmlElement[] = []
  const walk = (node: XmlNode) => {
    if (isElement(node) && localName(node) === name) out.push(node)
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes.item(i)
      if (child) walk(child)
    }
  }
  walk(root)
  return out
}

export function attr(el: XmlElement, name: string, fallback = ''): string {
  return el.getAttribute(name) ?? fallback
}

export function textOf(el: XmlElement): string {
  const texts = descendants(el, 't')
  if (texts.length === 0) return (el.textContent ?? '').trim()
  return texts.map((t) => t.textContent ?? '').join('')
}

export function ancestor(el: XmlElement, name: string): XmlElement | null {
  let cur: XmlNode | null = el.parentNode
  while (cur) {
    if (isElement(cur) && localName(cur) === name) return cur
    cur = cur.parentNode
  }
  return null
}

export function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function createElement(doc: XmlDocument, qualifiedName: string): XmlElement {
  return doc.createElement(qualifiedName)
}

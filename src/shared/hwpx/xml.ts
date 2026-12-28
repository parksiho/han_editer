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

export function isInsideNested(el: XmlElement, root: XmlElement, names: string[]): boolean {
  let cur: XmlNode | null = el.parentNode
  while (cur && cur !== root) {
    if (isElement(cur) && names.includes(localName(cur))) return true
    cur = cur.parentNode
  }
  return false
}

export function directRuns(para: XmlElement): XmlElement[] {
  return childElements(para, 'run')
}

export function directTextNodes(para: XmlElement): XmlElement[] {
  const out: XmlElement[] = []
  for (const run of directRuns(para)) {
    for (const child of childElements(run)) {
      if (localName(child) === 't') out.push(child)
    }
  }
  return out
}

export function paragraphDirectText(para: XmlElement): string {
  let text = ''
  for (const run of directRuns(para)) {
    for (const child of childElements(run)) {
      const name = localName(child)
      if (name === 't') text += child.textContent ?? ''
      if (name === 'lineBreak' || name === 'linebreak') text += '\n'
    }
  }
  return text
}

export function cellDirectParagraphs(cell: XmlElement): XmlElement[] {
  return descendants(cell, 'p').filter((p) => ancestor(p, 'tc') === cell && !isInsideNested(p, cell, ['tbl']))
}

export function cellDirectText(cell: XmlElement): string {
  return cellDirectParagraphs(cell)
    .map((p) => paragraphDirectText(p))
    .join('\n')
}

const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g

export function sanitizeXmlText(text: string): string {
  return text.replace(ILLEGAL_XML_CHARS, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

export function setTextNodeContent(el: XmlElement, text: string): void {
  el.textContent = sanitizeXmlText(text).replaceAll('\n', '')
}

export function ancestor(el: XmlElement, name: string): XmlElement | null {
  let cur: XmlNode | null = el.parentNode
  while (cur) {
    if (isElement(cur) && localName(cur) === name) return cur
    cur = cur.parentNode
  }
  return null
}

export function isAttached(node: XmlNode, root: XmlNode): boolean {
  let cur: XmlNode | null = node
  while (cur) {
    if (cur === root) return true
    cur = cur.parentNode
  }
  return false
}

export function insertAfter(node: XmlNode, inserted: XmlNode): void {
  const parent = node.parentNode
  if (!parent) throw new Error('삽입 대상 노드의 부모가 없습니다.')
  if (node.nextSibling) parent.insertBefore(inserted, node.nextSibling)
  else parent.appendChild(inserted)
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

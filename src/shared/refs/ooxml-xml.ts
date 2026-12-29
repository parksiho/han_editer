import type { Element as XmlElement } from '@xmldom/xmldom'
import { attr, descendants, localName, parseXml } from '../hwpx/xml'
import { relationshipTypeEndsWith, resolveOoxmlTarget } from './ooxml-rels'
import type { SafeOoxmlZip } from './ooxml-zip'

export interface OoxmlRelationship {
  id: string
  type: string
  target: string
  resolved: string
}

export function parseOoxmlXml(xml: string, label: string) {
  try {
    return parseXml(xml)
  } catch (error) {
    throw new Error(`${label} XML을 해석할 수 없습니다: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function attrNs(el: XmlElement, local: string): string {
  return (
    el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', local) ||
    el.getAttribute(`r:${local}`) ||
    ''
  )
}

export async function readRelationships(zip: SafeOoxmlZip, relsPath: string, sourcePart: string): Promise<OoxmlRelationship[]> {
  if (!zip.has(relsPath)) return []
  const doc = parseOoxmlXml(await zip.readText(relsPath), relsPath)
  return descendants(doc, 'Relationship').map((rel) => {
    const target = attr(rel, 'Target')
    return {
      id: attr(rel, 'Id'),
      type: attr(rel, 'Type'),
      target,
      resolved: resolveOoxmlTarget(sourcePart, target)
    }
  })
}

export function findRelationship(
  rels: OoxmlRelationship[],
  predicate: (rel: OoxmlRelationship) => boolean
): OoxmlRelationship | undefined {
  return rels.find(predicate)
}

export function findRelationshipByType(rels: OoxmlRelationship[], suffix: string): OoxmlRelationship | undefined {
  return rels.find((rel) => relationshipTypeEndsWith(rel.type, suffix))
}

export function findRelationshipById(rels: OoxmlRelationship[], id: string): OoxmlRelationship | undefined {
  return rels.find((rel) => rel.id === id)
}

export function collectLocalText(root: XmlElement, skip?: (el: XmlElement) => boolean): string {
  const parts: string[] = []
  const walk = (node: XmlElement) => {
    if (skip?.(node)) return
    if (localName(node) === 't') {
      parts.push(node.textContent ?? '')
      return
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes.item(i)
      if (child && child.nodeType === 1) walk(child as XmlElement)
    }
  }
  walk(root)
  return parts.join('')
}

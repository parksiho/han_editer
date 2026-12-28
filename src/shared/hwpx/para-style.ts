import type { Alignment } from '../types'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants, localName } from './xml'

export class ParaStyleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ParaStyleError'
  }
}

const ALIGNMENTS: readonly Alignment[] = ['LEFT', 'CENTER', 'RIGHT']

export function validateAlignment(value: unknown): Alignment {
  if (typeof value !== 'string' || !(ALIGNMENTS as readonly string[]).includes(value)) {
    throw new ParaStyleError(`alignment 는 LEFT, CENTER, RIGHT 중 하나여야 합니다: ${String(value)}`)
  }
  return value as Alignment
}

function paraPropertiesEl(doc: XmlDocument): XmlElement {
  const el = descendants(doc, 'paraProperties')[0]
  if (!el) throw new ParaStyleError('header.xml 에 hh:paraProperties 가 없습니다.')
  return el
}

function findParaPr(doc: XmlDocument, id: string): XmlElement | null {
  return descendants(doc, 'paraPr').find((el) => attr(el, 'id') === id) ?? null
}

function nextNumericId(ids: Iterable<string>): string {
  let max = -1
  for (const id of ids) {
    const n = Number(id)
    if (Number.isInteger(n) && n > max) max = n
  }
  return String(max + 1)
}

function syncParaItemCnt(doc: XmlDocument): void {
  const props = paraPropertiesEl(doc)
  props.setAttribute('itemCnt', String(childElements(props, 'paraPr').length))
}

function paraPrSignature(paraPr: XmlElement): string {
  const attrs = [...Array.from({ length: paraPr.attributes.length }, (_, i) => paraPr.attributes.item(i))]
    .filter((item): item is NonNullable<typeof item> => Boolean(item) && item!.name !== 'id')
    .map((item) => `${item.name}=${item.value}`)
    .sort()
  const children: string[] = []
  for (const child of childElements(paraPr)) {
    const childAttrs = [...Array.from({ length: child.attributes.length }, (_, i) => child.attributes.item(i))]
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .map((item) => `${item.name}=${item.value}`)
      .sort()
    const nested = childElements(child)
      .map((grand) => {
        const grandAttrs = [...Array.from({ length: grand.attributes.length }, (_, i) => grand.attributes.item(i))]
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .map((item) => `${item.name}=${item.value}`)
          .sort()
        return `${localName(grand)}:${grandAttrs.join(',')}`
      })
      .join('/')
    children.push(`${localName(child)}:${childAttrs.join(',')}${nested ? `{${nested}}` : ''}`)
  }
  return `${attrs.join('|')}::${children.join(';')}`
}

function findEquivalentParaPr(doc: XmlDocument, candidate: XmlElement): XmlElement | null {
  const signature = paraPrSignature(candidate)
  return descendants(doc, 'paraPr').find((el) => paraPrSignature(el) === signature) ?? null
}

function applyAlign(paraPr: XmlElement, alignment: Alignment): void {
  let align = childElements(paraPr, 'align')[0]
  if (!align) {
    const doc = paraPr.ownerDocument
    if (!doc) throw new ParaStyleError('paraPr 문서를 확인할 수 없습니다.')
    align = doc.createElement('hh:align')
    align.setAttribute('vertical', 'BASELINE')
    paraPr.insertBefore(align, paraPr.firstChild)
  }
  align.setAttribute('horizontal', alignment)
}

export function readParaAlign(doc: XmlDocument, paraPrId: string): string {
  const paraPr = findParaPr(doc, paraPrId) ?? descendants(doc, 'paraPr')[0]
  if (!paraPr) return ''
  const align = childElements(paraPr, 'align')[0]
  return align ? attr(align, 'horizontal') : ''
}

export function ensureAlignedParaPr(doc: XmlDocument, sourceId: string, alignment: Alignment): { id: string; created: boolean } {
  const source = findParaPr(doc, sourceId) ?? descendants(doc, 'paraPr')[0]
  if (!source) throw new ParaStyleError(`복제할 paraPr 가 없습니다: ${sourceId}`)
  const cloned = source.cloneNode(true)
  if (!cloned || cloned.nodeType !== 1) throw new ParaStyleError('paraPr 복제에 실패했습니다.')
  const next = cloned as XmlElement
  applyAlign(next, alignment)

  const equivalent = findEquivalentParaPr(doc, next)
  if (equivalent) return { id: attr(equivalent, 'id'), created: false }

  const props = paraPropertiesEl(doc)
  const newId = nextNumericId(descendants(doc, 'paraPr').map((el) => attr(el, 'id')))
  next.setAttribute('id', newId)
  props.appendChild(next)
  syncParaItemCnt(doc)
  return { id: newId, created: true }
}

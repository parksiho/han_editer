import type { Element as XmlElement } from '@xmldom/xmldom'
import { attr, childElements, descendants, isElement, localName } from '../hwpx/xml'
import { capExtractedText, wrapExtractError } from './extract-limits'
import { relsPathFor } from './ooxml-rels'
import { attrNs, collectLocalText, findRelationshipById, findRelationshipByType, parseOoxmlXml, readRelationships } from './ooxml-xml'
import { openSafeOoxmlZip, type SafeOoxmlZip } from './ooxml-zip'

const PRESENTATION_CANDIDATES = ['ppt/presentation.xml', 'ppt/Presentation.xml']
const NOTE_NOISE_TYPES = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg'])

function placeholderType(shape: XmlElement): string {
  const nvSpPr = childElements(shape, 'nvSpPr')[0] ?? descendants(shape, 'nvSpPr')[0]
  if (!nvSpPr) return ''
  const nvPr = childElements(nvSpPr, 'nvPr')[0] ?? descendants(nvSpPr, 'nvPr')[0]
  if (!nvPr) return ''
  const ph = childElements(nvPr, 'ph')[0] ?? descendants(nvPr, 'ph')[0]
  return ph ? attr(ph, 'type') : ''
}

function paragraphText(para: XmlElement): string {
  const parts: string[] = []
  const walk = (node: XmlElement) => {
    const name = localName(node)
    if (name === 't') {
      parts.push(node.textContent ?? '')
      return
    }
    if (name === 'br') {
      parts.push('\n')
      return
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes.item(i)
      if (child && isElement(child)) walk(child)
    }
  }
  walk(para)
  return parts.join('')
}

function txBodyText(txBody: XmlElement): string {
  return childElements(txBody, 'p')
    .map((p) => paragraphText(p))
    .join('\n')
    .replace(/\n+$/g, '')
}

function tableRows(tbl: XmlElement): string[][] {
  return childElements(tbl, 'tr').map((tr) =>
    childElements(tr, 'tc').map((tc) => {
      const txBody = childElements(tc, 'txBody')[0] ?? descendants(tc, 'txBody')[0]
      return txBody ? txBodyText(txBody).replace(/\n/g, ' ') : collectLocalText(tc)
    })
  )
}

function formatTable(rows: string[][]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
  return rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? '').join('\t')).join('\n')
}

function collectShapeBlocks(node: XmlElement, blocks: string[], options: { notes: boolean }): void {
  const name = localName(node)
  if (name === 'sp' || name === 'cxnSp') {
    if (options.notes && NOTE_NOISE_TYPES.has(placeholderType(node))) return
    const txBody = childElements(node, 'txBody')[0]
    const text = txBody ? txBodyText(txBody).trim() : ''
    if (text) blocks.push(text)
    return
  }
  if (name === 'pic') return
  if (name === 'grpSp') {
    for (const child of childElements(node)) collectShapeBlocks(child, blocks, options)
    return
  }
  if (name === 'graphicFrame') {
    const tables = descendants(node, 'tbl')
    if (tables.length > 0) {
      for (const tbl of tables) {
        const formatted = formatTable(tableRows(tbl)).trim()
        if (formatted) blocks.push(formatted)
      }
      return
    }
    const txBody = descendants(node, 'txBody')[0]
    const text = txBody ? txBodyText(txBody).trim() : ''
    if (text) blocks.push(text)
    return
  }
  if (name === 'tbl') {
    const formatted = formatTable(tableRows(node)).trim()
    if (formatted) blocks.push(formatted)
    return
  }
  for (const child of childElements(node)) collectShapeBlocks(child, blocks, options)
}

function extractSlideBody(xml: string): string {
  const doc = parseOoxmlXml(xml, 'slide')
  const tree = descendants(doc, 'spTree')[0] ?? doc.documentElement
  if (!tree) return ''
  const blocks: string[] = []
  collectShapeBlocks(tree, blocks, { notes: false })
  return blocks.join('\n')
}

function extractNotesBody(xml: string): string {
  const doc = parseOoxmlXml(xml, 'notes')
  const tree = descendants(doc, 'spTree')[0] ?? doc.documentElement
  if (!tree) return ''
  const blocks: string[] = []
  collectShapeBlocks(tree, blocks, { notes: true })
  return blocks.join('\n').trim()
}

async function resolvePresentationPath(zip: SafeOoxmlZip): Promise<string> {
  for (const candidate of PRESENTATION_CANDIDATES) {
    if (zip.has(candidate)) return candidate
  }
  if (zip.has('_rels/.rels')) {
    const rels = await readRelationships(zip, '_rels/.rels', '')
    const office = findRelationshipByType(rels, '/officeDocument')
    if (office && zip.has(office.resolved)) return office.resolved
  }
  throw new Error('pptx 프레젠테이션 구조를 읽을 수 없습니다.')
}

async function notesForSlide(zip: SafeOoxmlZip, slidePath: string): Promise<string> {
  const rels = await readRelationships(zip, relsPathFor(slidePath), slidePath)
  const notesRel = findRelationshipByType(rels, '/notesSlide')
  if (!notesRel || !zip.has(notesRel.resolved)) return ''
  return extractNotesBody(await zip.readText(notesRel.resolved))
}

export async function extractPptxText(bytes: Buffer): Promise<string> {
  try {
    const zip = await openSafeOoxmlZip(bytes)
    const presentationPath = await resolvePresentationPath(zip)
    const presentation = parseOoxmlXml(await zip.readText(presentationPath), presentationPath)
    const sldIdLst = descendants(presentation, 'sldIdLst')[0]
    if (!sldIdLst) throw new Error('pptx 슬라이드 순서를 확인할 수 없습니다.')
    const slideIds = childElements(sldIdLst, 'sldId')
    if (slideIds.length === 0) throw new Error('pptx에 슬라이드가 없습니다.')
    const rels = await readRelationships(zip, relsPathFor(presentationPath), presentationPath)
    const blocks: string[] = []

    for (let i = 0; i < slideIds.length; i++) {
      const relId = attrNs(slideIds[i], 'id')
      const rel = relId ? findRelationshipById(rels, relId) : undefined
      if (!rel || !zip.has(rel.resolved)) {
        throw new Error(`pptx ${i + 1}번 슬라이드를 찾을 수 없습니다.`)
      }
      const body = extractSlideBody(await zip.readText(rel.resolved)).trim()
      const notes = await notesForSlide(zip, rel.resolved)
      const lines = [`## 슬라이드 ${i + 1}`]
      if (body) lines.push(body)
      if (notes) {
        lines.push('노트:')
        lines.push(notes)
      }
      blocks.push(lines.join('\n'))
    }

    return capExtractedText(blocks.join('\n\n'))
  } catch (error) {
    throw wrapExtractError('pptx', error)
  }
}

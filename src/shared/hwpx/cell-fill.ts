import { paragraphDirectText, sanitizeXmlText } from './xml'
import type { Element as XmlElement } from '@xmldom/xmldom'

const LAYOUT_MARKER_RE = /^<\s*(기존화면|변경화면)\s*>$/
const INLINE_LAYOUT_MARKER_RE = /<\s*(기존화면|변경화면)\s*>/g

export function normalizeLayoutMarker(text: string): string {
  const match = LAYOUT_MARKER_RE.exec(text.trim())
  return match ? `<${match[1]}>` : text.trim()
}

export function isCellLayoutMarker(text: string): boolean {
  return LAYOUT_MARKER_RE.test(text.trim())
}

export function expandFillText(text: string): string {
  let next = sanitizeXmlText(text)
  next = next.replace(INLINE_LAYOUT_MARKER_RE, (marker) => `\n${normalizeLayoutMarker(marker)}\n`)
  next = next
    .split('\n')
    .map((line) => line.replace(/^\s+/, ''))
    .join('\n')
  return next.replace(/\n{2,}/g, '\n').replace(/^\n+|\n+$/g, '')
}

export function splitFillLines(text: string): string[] {
  const clean = expandFillText(text)
  if (clean === '') return ['']
  const lines = clean.split('\n').map((line) => line.trimEnd())
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines.filter((line, index, all) => line !== '' || all.length === 1)
}

function markerBlocks(lines: string[]): { leading: string[]; blocks: Array<{ marker: string; content: string[] }> } {
  const leading: string[] = []
  const blocks: Array<{ marker: string; content: string[] }> = []
  let current: { marker: string; content: string[] } | null = null
  for (const line of lines) {
    if (isCellLayoutMarker(line)) {
      current = { marker: normalizeLayoutMarker(line), content: [] }
      blocks.push(current)
      continue
    }
    if (current) current.content.push(line)
    else leading.push(line)
  }
  return { leading, blocks }
}

export function planFilledCellLines(existingParagraphTexts: string[], newText: string): string[] {
  const lines = splitFillLines(newText)
  const markers = existingParagraphTexts.map((text) => normalizeLayoutMarker(text)).filter(isCellLayoutMarker)
  if (markers.length === 0) return lines

  const parsed = markerBlocks(lines)
  if (parsed.blocks.length > 0) {
    const planned: string[] = [...parsed.leading]
    const remaining = [...parsed.blocks]
    for (const marker of markers) {
      planned.push(marker)
      const index = remaining.findIndex((item) => item.marker === marker)
      if (index >= 0) planned.push(...remaining.splice(index, 1)[0].content)
    }
    for (const block of remaining) planned.push(block.marker, ...block.content)
    return planned
  }

  const content = lines.filter((line) => !markers.includes(normalizeLayoutMarker(line)))
  if (content.length === 1 && content[0] === '') return markers
  const planned: string[] = []
  markers.forEach((marker, index) => {
    planned.push(marker)
    if (index === 0) planned.push(...content)
  })
  return planned
}

export function plannedFilledCellText(cellParagraphs: XmlElement[], newText: string): string {
  return planFilledCellLines(
    cellParagraphs.map((para) => paragraphDirectText(para)),
    newText
  ).join('\n')
}

import { paragraphDirectText, sanitizeXmlText } from './xml'
import type { Element as XmlElement } from '@xmldom/xmldom'

const CELL_LAYOUT_MARKER_RE = /^<[^<>\n]{1,40}>$/

export function isCellLayoutMarker(text: string): boolean {
  return CELL_LAYOUT_MARKER_RE.test(text.trim())
}

export function splitFillLines(text: string): string[] {
  const clean = sanitizeXmlText(text)
  if (clean === '') return ['']
  const lines = clean.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function planFilledCellLines(existingParagraphTexts: string[], newText: string): string[] {
  const lines = splitFillLines(newText)
  const markers = existingParagraphTexts.map((text) => text.trim()).filter(isCellLayoutMarker)
  if (markers.length === 0) return lines
  const present = new Set(lines.map((line) => line.trim()))
  if (markers.every((marker) => present.has(marker))) return lines
  const content = lines.filter((line) => {
    const trimmed = line.trim()
    return !markers.includes(trimmed)
  })
  if (content.length === 1 && content[0] === '') return markers
  return [...markers, ...content]
}

export function plannedFilledCellText(cellParagraphs: XmlElement[], newText: string): string {
  return planFilledCellLines(
    cellParagraphs.map((para) => paragraphDirectText(para)),
    newText
  ).join('\n')
}

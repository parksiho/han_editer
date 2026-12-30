import type { PatchOp } from '../types'

export const WIREFRAME_PLACEHOLDER = '[확인 필요: 와이어프레임]'

const BOX_DRAWING_MIN = 0x2500
const BOX_DRAWING_MAX = 0x257f
const BLOCK_ELEMENT_MIN = 0x2580
const BLOCK_ELEMENT_MAX = 0x259f
const BOX_CORNER_RE = /[┌┐└┘├┤┬┴┼╭╮╰╯]/

export function isBoxDrawingChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return (code >= BOX_DRAWING_MIN && code <= BOX_DRAWING_MAX) || (code >= BLOCK_ELEMENT_MIN && code <= BLOCK_ELEMENT_MAX)
}

export function isBoxCornerChar(char: string): boolean {
  return BOX_CORNER_RE.test(char)
}

export function countBoxDrawingChars(text: string): number {
  let count = 0
  for (const char of text) {
    if (isBoxDrawingChar(char)) count += 1
  }
  return count
}

function compactLength(text: string): number {
  return text.replace(/\s/g, '').length
}

function isMostlyBoxDrawingLine(line: string): boolean {
  const trimmed = line.trim()
  const boxes = countBoxDrawingChars(trimmed)
  const compact = compactLength(trimmed)
  if (boxes >= 3 && compact > 0 && boxes / compact >= 0.6) return true
  return boxes >= 2 && compact > 0 && boxes / compact >= 0.5
}

export function isWireframeText(text: string): boolean {
  if (!text) return false
  const lines = text.split('\n')
  if (lines.length < 2) return false
  if (![...text].some((char) => isBoxCornerChar(char))) return false
  const boxLines = lines.filter((line) => countBoxDrawingChars(line) >= 2 || isMostlyBoxDrawingLine(line))
  return boxLines.length >= 2
}

function isWireframeArtLine(line: string): boolean {
  if (countBoxDrawingChars(line) >= 2) return true
  return isMostlyBoxDrawingLine(line)
}

export function replaceWireframeArt(text: string): string {
  if (!isWireframeText(text)) return text
  const lines = text.split('\n')
  const out: string[] = []
  let inArt = false
  for (const line of lines) {
    if (isWireframeArtLine(line)) {
      if (!inArt) out.push(WIREFRAME_PLACEHOLDER)
      inArt = true
      continue
    }
    inArt = false
    out.push(line)
  }
  const joined = out.join('\n').replace(/^\n+|\n+$/g, '')
  return joined || WIREFRAME_PLACEHOLDER
}

export function sanitizePatchOpWireframes(op: PatchOp): PatchOp {
  if (op.type === 'fill_table_cell' || op.type === 'update_paragraph' || op.type === 'replace_text') {
    return { ...op, newText: replaceWireframeArt(op.newText) }
  }
  if (op.type === 'insert_paragraph') {
    return { ...op, text: replaceWireframeArt(op.text) }
  }
  return op
}

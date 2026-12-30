import type { PatchOp, PatchPreview } from '../types'
import { isGuideText } from '../hwpx/guides'

/** Dice similarity below this uses whole-before delete + whole-after insert. */
export const DIFF_BLOCK_SIMILARITY_THRESHOLD = 0.5

export type DiffPartType = 'equal' | 'delete' | 'insert'

export interface TextDiffPart {
  type: DiffPartType
  text: string
}

function lcsTable(a: string[], b: string[]): number[][] {
  const rows = a.length + 1
  const cols = b.length + 1
  const table = Array.from({ length: rows }, () => Array<number>(cols).fill(0))
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      table[i][j] = a[i - 1] === b[j - 1] ? table[i - 1][j - 1] + 1 : Math.max(table[i - 1][j], table[i][j - 1])
    }
  }
  return table
}

function tokenize(text: string): string[] {
  if (!text) return []
  return [...text]
}

function lcsLength(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  return lcsTable(a, b)[a.length][b.length]
}

export function textSimilarity(before: string, after: string): number {
  if (before === after) return 1
  const a = tokenize(before)
  const b = tokenize(after)
  if (a.length === 0 && b.length === 0) return 1
  if (a.length === 0 || b.length === 0) return 0
  return (2 * lcsLength(a, b)) / (a.length + b.length)
}

export function isGuideReplacement(before: string, after: string): boolean {
  if (!before || before === after) return false
  if (isGuideText(before)) return true
  return before.split('\n').some((line) => isGuideText(line))
}

export function shouldUseBlockDiff(before: string, after: string): boolean {
  if (before === after) return false
  if (isGuideReplacement(before, after)) return true
  return textSimilarity(before, after) < DIFF_BLOCK_SIMILARITY_THRESHOLD
}

function blockDiff(before: string, after: string): TextDiffPart[] {
  const parts: TextDiffPart[] = []
  if (before) parts.push({ type: 'delete', text: before })
  if (after) parts.push({ type: 'insert', text: after })
  return parts
}

export function diffText(before: string, after: string): TextDiffPart[] {
  if (before === after) return before ? [{ type: 'equal', text: before }] : []
  if (shouldUseBlockDiff(before, after)) return blockDiff(before, after)
  const a = tokenize(before)
  const b = tokenize(after)
  const table = lcsTable(a, b)
  const parts: TextDiffPart[] = []
  let i = a.length
  let j = b.length
  const stack: TextDiffPart[] = []
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      stack.push({ type: 'equal', text: a[i - 1] })
      i -= 1
      j -= 1
    } else if (table[i - 1][j] >= table[i][j - 1]) {
      stack.push({ type: 'delete', text: a[i - 1] })
      i -= 1
    } else {
      stack.push({ type: 'insert', text: b[j - 1] })
      j -= 1
    }
  }
  while (i > 0) {
    stack.push({ type: 'delete', text: a[i - 1] })
    i -= 1
  }
  while (j > 0) {
    stack.push({ type: 'insert', text: b[j - 1] })
    j -= 1
  }
  for (let k = stack.length - 1; k >= 0; k--) {
    const part = stack[k]
    const last = parts[parts.length - 1]
    if (last && last.type === part.type) last.text += part.text
    else parts.push({ ...part })
  }
  return parts
}

export function localProposalPreview(op: PatchOp): PatchPreview {
  if (op.type === 'replace_text') {
    return { op, nodeId: op.nodeId, before: op.oldText, after: op.newText }
  }
  if (op.type === 'update_paragraph') {
    return { op, nodeId: op.nodeId, before: '', after: op.newText }
  }
  if (op.type === 'fill_table_cell') {
    return { op, nodeId: op.nodeId ?? op.label ?? 'fill_table_cell', before: '', after: op.newText }
  }
  if (op.type === 'insert_paragraph') {
    return { op, nodeId: op.afterNodeId, before: '', after: op.text }
  }
  if (op.type === 'delete_paragraph') {
    return { op, nodeId: op.nodeId, before: op.nodeId, after: '' }
  }
  if (op.type === 'insert_image') {
    return { op, nodeId: op.targetNodeId, before: '', after: op.caption ?? '[이미지]' }
  }
  if (op.type === 'append_table_row') {
    return { op, nodeId: op.tableId, before: '', after: op.cells.join(' | ') }
  }
  if (op.type === 'set_text_style') {
    const parts = [
      op.fontName ? `font=${op.fontName}` : '',
      op.fontSizePt !== undefined ? `size=${op.fontSizePt}pt` : '',
      op.bold !== undefined ? `bold=${op.bold}` : '',
      op.italic !== undefined ? `italic=${op.italic}` : '',
      op.underline !== undefined ? `underline=${op.underline}` : '',
      op.textColor ? `color=${op.textColor}` : ''
    ].filter(Boolean)
    return { op, nodeId: op.nodeId, before: '', after: parts.join('; ') || '(서식 변경)' }
  }
  if (op.type === 'create_table') {
    const header = op.headers?.length ? op.headers.join(' | ') : ''
    const body = (op.cells ?? []).map((row) => row.join(' | ')).join(' / ')
    return {
      op,
      nodeId: op.targetNodeId || op.anchorNodeId || 'create_table',
      before: '',
      after: [`표 ${op.rows}x${op.cols}`, header, body].filter(Boolean).join(' / ')
    }
  }
  if (op.type === 'set_page_number') {
    const section = `sec${op.sectionIndex ?? 0}`
    if (op.enabled === false) {
      return { op, nodeId: `${section}:section`, before: '', after: '(페이지 번호 제거)' }
    }
    const parts = [
      `pos=${op.pos ?? 'BOTTOM_CENTER'}`,
      `formatType=${op.formatType ?? 'DIGIT'}`,
      `sideChar=${op.sideChar ?? ''}`
    ]
    return { op, nodeId: `${section}:section`, before: '', after: parts.join('; ') }
  }
  if (op.type === 'set_alignment') {
    return { op, nodeId: op.nodeId, before: '', after: `align=${op.alignment}` }
  }
  if (op.type === 'set_page_margins') {
    const parts = [
      op.topMm !== undefined ? `top=${op.topMm}mm` : '',
      op.bottomMm !== undefined ? `bottom=${op.bottomMm}mm` : '',
      op.leftMm !== undefined ? `left=${op.leftMm}mm` : '',
      op.rightMm !== undefined ? `right=${op.rightMm}mm` : '',
      op.headerMm !== undefined ? `header=${op.headerMm}mm` : '',
      op.footerMm !== undefined ? `footer=${op.footerMm}mm` : ''
    ].filter(Boolean)
    return {
      op,
      nodeId: `sec${op.sectionIndex ?? 0}:section`,
      before: '',
      after: parts.join('; ') || '(여백 변경)'
    }
  }
  if (op.type === 'drop_guides') {
    return { op, nodeId: op.nodeIds?.[0] ?? 'drop_guides', before: '', after: '(안내 문구 제거)' }
  }
  return { op, nodeId: 'unknown', before: '', after: '' }
}

export function filterSelectedOps<T>(ops: T[], selected: boolean[]): T[] {
  return ops.filter((_, index) => selected[index] !== false)
}

export function allSelected(count: number): boolean[] {
  return Array.from({ length: count }, () => true)
}

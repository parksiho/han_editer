import type { DocumentIndex, PatchOp } from '../types'
import { isGuideText } from '../hwpx/guides'
import { sanitizePatchOpWireframes } from './wireframe'

export function documentHasGuideText(index: DocumentIndex): boolean {
  if (index.cells.some((cell) => isGuideText(cell.text))) return true
  return index.paragraphs.some((paragraph) => !paragraph.inHeaderFooter && isGuideText(paragraph.text))
}

export function collectGuideTargets(index: DocumentIndex): Array<{ nodeId: string; text: string }> {
  const seen = new Set<string>()
  const out: Array<{ nodeId: string; text: string }> = []
  for (const cell of index.cells) {
    if (!isGuideText(cell.text) || seen.has(cell.nodeId)) continue
    seen.add(cell.nodeId)
    out.push({ nodeId: cell.nodeId, text: cell.text.replace(/\s+/g, ' ').trim() })
  }
  for (const paragraph of index.paragraphs) {
    if (paragraph.inHeaderFooter || paragraph.cellNodeId || !isGuideText(paragraph.text) || seen.has(paragraph.nodeId)) continue
    seen.add(paragraph.nodeId)
    out.push({ nodeId: paragraph.nodeId, text: paragraph.text.replace(/\s+/g, ' ').trim() })
  }
  return out
}

export function prepareProposalOps(ops: PatchOp[], index: DocumentIndex | null): PatchOp[] {
  const sanitized = ops.map((op) => sanitizePatchOpWireframes(op))
  if (!index) return sanitized
  if (sanitized.some((op) => op.type === 'drop_guides')) return sanitized
  if (!sanitized.some((op) => op.type === 'fill_table_cell')) return sanitized
  if (!documentHasGuideText(index)) return sanitized
  return [...sanitized, { type: 'drop_guides', mode: 'auto' }]
}

export function proposalOpsChanged(before: PatchOp[], after: PatchOp[]): boolean {
  if (before.length !== after.length) return true
  return before.some((op, index) => JSON.stringify(op) !== JSON.stringify(after[index]))
}

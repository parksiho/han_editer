import type { DocumentIndex, PatchOp, PatchPreview } from '../types'
import { resolveFormSlotTarget } from '../hwpx/indexer'

export const NO_DOCUMENT_CHANGES_NOTICE = '변경할 내용이 없습니다.'
export const TRUNCATED_OVERWRITE_NOTICE =
  '값이 잘려 전달된 대상은 전체를 덮어쓰지 않고 제외했습니다. 부분 수정만 적용할 수 있습니다.'

const TEXT_MUTATION_TYPES = new Set(['fill_table_cell', 'update_paragraph', 'replace_text'])

export function isTextMutationOp(op: PatchOp): boolean {
  return TEXT_MUTATION_TYPES.has(op.type)
}

export function resolveProposalNodeId(op: PatchOp, preview: PatchPreview | undefined, index: DocumentIndex | null): string {
  if (preview?.nodeId) return preview.nodeId
  if (op.type === 'fill_table_cell') {
    if (op.nodeId) return op.nodeId
    if (index && op.label) {
      try {
        return resolveFormSlotTarget(index, { label: op.label })
      } catch {
        return op.label
      }
    }
    return op.label ?? ''
  }
  if ('nodeId' in op && typeof op.nodeId === 'string') return op.nodeId
  if (op.type === 'insert_paragraph') return op.afterNodeId
  if (op.type === 'insert_image') return op.targetNodeId
  if (op.type === 'append_table_row') return op.tableId
  if (op.type === 'create_table') return op.targetNodeId || op.anchorNodeId || ''
  return ''
}

export function filterProposalOps(
  ops: PatchOp[],
  previews: PatchPreview[],
  truncatedNodeIds: Iterable<string>,
  index: DocumentIndex | null
): {
  ops: PatchOp[]
  previews: PatchPreview[]
  droppedNoOp: number
  droppedOverwrite: number
} {
  const truncated = new Set(truncatedNodeIds)
  const keptOps: PatchOp[] = []
  const keptPreviews: PatchPreview[] = []
  let droppedNoOp = 0
  let droppedOverwrite = 0

  ops.forEach((op, i) => {
    const preview = previews[i]
    const nodeId = resolveProposalNodeId(op, preview, index)
    if (isTextMutationOp(op) && preview && preview.before === preview.after) {
      droppedNoOp += 1
      return
    }
    if ((op.type === 'fill_table_cell' || op.type === 'update_paragraph') && truncated.has(nodeId)) {
      droppedOverwrite += 1
      return
    }
    keptOps.push(op)
    if (preview) keptPreviews.push(preview)
  })

  return { ops: keptOps, previews: keptPreviews, droppedNoOp, droppedOverwrite }
}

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
  if (op.type === 'fill_table_cell') {
    if (preview?.nodeId && preview.nodeId !== op.label) return preview.nodeId
    if (index) {
      try {
        return resolveFormSlotTarget(index, { nodeId: op.nodeId, label: op.label })
      } catch {
        return preview?.nodeId || op.nodeId || op.label || ''
      }
    }
    return preview?.nodeId || op.nodeId || op.label || ''
  }
  if (preview?.nodeId) return preview.nodeId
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
  blockedOverwriteNodeIds: Iterable<string>,
  index: DocumentIndex | null
): {
  ops: PatchOp[]
  previews: PatchPreview[]
  droppedNoOp: number
  droppedOverwrite: number
} {
  const truncated = new Set(blockedOverwriteNodeIds)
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

export function noticeAfterProposalFilter(
  keptCount: number,
  droppedOverwrite: number
): string {
  if (keptCount > 0) return droppedOverwrite ? TRUNCATED_OVERWRITE_NOTICE : ''
  return droppedOverwrite ? TRUNCATED_OVERWRITE_NOTICE : NO_DOCUMENT_CHANGES_NOTICE
}

const MANAGED_PROPOSAL_NOTICES = new Set([NO_DOCUMENT_CHANGES_NOTICE, TRUNCATED_OVERWRITE_NOTICE])

export function nextProposalNoticeState(input: {
  currentNotice: string
  overwriteNoticeSeen: boolean
  keptCount: number
  droppedOverwrite: number
}): { notice: string; overwriteNoticeSeen: boolean } {
  const overwriteNoticeSeen = input.overwriteNoticeSeen || input.droppedOverwrite > 0
  if (input.currentNotice && !MANAGED_PROPOSAL_NOTICES.has(input.currentNotice)) {
    return { notice: input.currentNotice, overwriteNoticeSeen }
  }
  if (input.keptCount === 0) {
    return {
      notice: overwriteNoticeSeen ? TRUNCATED_OVERWRITE_NOTICE : NO_DOCUMENT_CHANGES_NOTICE,
      overwriteNoticeSeen
    }
  }
  if (overwriteNoticeSeen) {
    return { notice: TRUNCATED_OVERWRITE_NOTICE, overwriteNoticeSeen }
  }
  return { notice: '', overwriteNoticeSeen }
}

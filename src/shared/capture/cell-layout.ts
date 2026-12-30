import type { DocumentIndex, FormSlot, IndexedCell } from '../types'
import { isCellLayoutMarker, normalizeLayoutMarker } from '../hwpx/cell-fill'

export const EXISTING_SCREEN_MARKER = '<기존화면>'
export const CHANGED_SCREEN_MARKER = '<변경화면>'
export const LAYOUT_CELL_LABEL = '화면 구성'
export const DESCRIPTION_CELL_LABEL = '주요 항목 설명'

export type LayoutStep =
  | { kind: 'marker'; text: string }
  | { kind: 'image' }
  | { kind: 'text'; text: string }

export function planCaptureCellLayout(existingParagraphTexts: string[]): LayoutStep[] {
  const texts = existingParagraphTexts.map((text) => normalizeLayoutMarker(text))
  const existingIndex = texts.findIndex((text) => isCellLayoutMarker(text) && text === EXISTING_SCREEN_MARKER)
  const changedIndex = texts.findIndex((text) => isCellLayoutMarker(text) && text === CHANGED_SCREEN_MARKER)
  const steps: LayoutStep[] = []

  if (existingIndex < 0 && changedIndex < 0) {
    steps.push({ kind: 'marker', text: EXISTING_SCREEN_MARKER })
    steps.push({ kind: 'image' })
    steps.push({ kind: 'marker', text: CHANGED_SCREEN_MARKER })
    for (const text of texts) {
      if (text && text !== EXISTING_SCREEN_MARKER && text !== CHANGED_SCREEN_MARKER) {
        steps.push({ kind: 'text', text })
      }
    }
    return steps
  }

  const beforeExisting = existingIndex >= 0 ? texts.slice(0, existingIndex) : texts.slice(0, Math.max(0, changedIndex))
  for (const text of beforeExisting) {
    if (text) steps.push({ kind: 'text', text })
  }

  steps.push({ kind: 'marker', text: EXISTING_SCREEN_MARKER })
  steps.push({ kind: 'image' })

  const afterExistingStart = existingIndex >= 0 ? existingIndex + 1 : 0
  const afterExistingEnd = changedIndex >= 0 ? changedIndex : texts.length
  for (const text of texts.slice(afterExistingStart, afterExistingEnd)) {
    if (!text || text === EXISTING_SCREEN_MARKER || text === CHANGED_SCREEN_MARKER) continue
    steps.push({ kind: 'text', text })
  }

  steps.push({ kind: 'marker', text: CHANGED_SCREEN_MARKER })
  if (changedIndex >= 0) {
    for (const text of texts.slice(changedIndex + 1)) {
      if (!text || text === EXISTING_SCREEN_MARKER || text === CHANGED_SCREEN_MARKER) continue
      steps.push({ kind: 'text', text })
    }
  }
  return steps
}

export function layoutStepLabels(steps: LayoutStep[]): string[] {
  return steps.map((step) => {
    if (step.kind === 'image') return '[이미지]'
    return step.text
  })
}

function normalizeLabel(text: string): string {
  return text.replace(/\s+/g, '')
}

export function findSlotsByLabel(index: DocumentIndex, label: string): FormSlot[] {
  const needle = normalizeLabel(label)
  return index.formSlots.filter((slot) => normalizeLabel(slot.labelText).includes(needle))
}

export function resolveUniqueSlot(index: DocumentIndex, label: string): FormSlot | { error: string } {
  const matches = findSlotsByLabel(index, label)
  if (matches.length === 1) return matches[0]
  if (matches.length === 0) return { error: `${label} 칸을 찾지 못했습니다.` }
  return { error: `${label} 칸이 여러 개라 대상을 정하지 않았습니다.` }
}

export function cellByNodeId(index: DocumentIndex, nodeId: string): IndexedCell | undefined {
  return index.cells.find((cell) => cell.nodeId === nodeId)
}

export function descriptionTextForLayoutCell(index: DocumentIndex, layoutCellNodeId: string): string {
  const layout = cellByNodeId(index, layoutCellNodeId)
  if (!layout) return ''
  const descriptionSlots = findSlotsByLabel(index, DESCRIPTION_CELL_LABEL).filter((slot) => {
    const cell = cellByNodeId(index, slot.targetNodeId)
    return cell?.tableNodeId === layout.tableNodeId
  })
  if (descriptionSlots.length !== 1) return ''
  return cellByNodeId(index, descriptionSlots[0].targetNodeId)?.text ?? descriptionSlots[0].currentText
}

export function defaultLayoutTargetNodeId(index: DocumentIndex, selectedNodeId?: string): string | { error: string } {
  if (selectedNodeId) {
    const cell = index.cells.find((item) => item.nodeId === selectedNodeId)
    if (cell) return cell.nodeId
    const para = index.paragraphs.find((item) => item.nodeId === selectedNodeId)
    if (para?.cellNodeId) return para.cellNodeId
  }
  const slot = resolveUniqueSlot(index, LAYOUT_CELL_LABEL)
  if ('error' in slot) return slot
  const cell = index.cells.find((item) => item.paragraphIds.includes(slot.targetNodeId) || item.nodeId === slot.targetNodeId)
  if (cell) return cell.nodeId
  const para = index.paragraphs.find((item) => item.nodeId === slot.targetNodeId)
  if (para?.cellNodeId) return para.cellNodeId
  return { error: '화면 구성 칸의 셀 주소를 찾지 못했습니다.' }
}

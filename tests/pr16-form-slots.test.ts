import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { indexHwpxPackage, resolveFormSlotTarget } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import {
  BODY_PARAGRAPH_PROMPT_LIMIT,
  FORM_SLOT_PROMPT_LIMIT,
  buildSystemPrompt,
  selectPromptParagraphs,
  selectPromptSlots
} from '../src/shared/ai/prompt'
import { estimateOllamaTokens } from '../src/shared/ai/ollama'
import type { FormSlot } from '../src/shared/types'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  return { bytes, pkg, index: indexHwpxPackage(pkg) }
}

describe('filled slots and prompt target selection', () => {
  it('keeps filled cells and body paragraphs available after the first fill', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const fills = [
      ['과제명', '샘플 EMS 구축 과제'],
      ['수행기관', '(주)샘플기업'],
      ['담당자', '샘플 담당'],
      ['구축 기간', '2026-04-01 ~ 2026-10-31'],
      ['주요 성과', '가상 공장 3개 라인 모니터링'],
      ['전력 절감률', '[확인 필요: 전력 절감률 %]']
    ] as const
    await history.applyTurn(
      fills.map(([label, newText]) => {
        const slot = history.index().formSlots.find((item) => item.labelText === label)
        if (!slot) throw new Error(`missing ${label}`)
        return { type: 'fill_table_cell' as const, nodeId: slot.targetNodeId, newText }
      })
    )

    const index = history.index()
    expect(index.formSlots.find((slot) => slot.labelText === '과제명')?.currentText).toBe('샘플 EMS 구축 과제')
    expect(index.formSlots.find((slot) => slot.labelText === '수행기관')?.currentText).toBe('(주)샘플기업')
    expect(resolveFormSlotTarget(index, { label: '과제명' })).toBe('sec0:tblord:0:r1c1')
    expect(resolveFormSlotTarget(index, { label: '수행기관' })).toBe('sec0:tblord:0:r2c1')

    const prompt = buildSystemPrompt(index, index.formSlots, {
      question: '참고 자료를 바탕으로 과제명과 수행기관 칸을 다시 확인해 채워 주세요.'
    })
    expect(prompt).toContain('label="과제명"')
    expect(prompt).toContain('current="샘플 EMS 구축 과제"')
    expect(prompt).toContain('label="수행기관"')
    expect(prompt).toContain('current="(주)샘플기업"')
    expect(prompt).toContain('paragraph sec0:pord:0')
    expect(prompt).toContain('fill_table_cell')
    expect(prompt).toContain('update_paragraph')
  })

  it('still refuses ambiguous labels after cells are filled', async () => {
    const { index } = await loadFixture()
    const ambiguous = {
      ...index,
      formSlots: [
        { ...index.formSlots[0], labelText: '중복라벨', targetNodeId: 'sec0:tblord:0:r1c1', slotId: 'a', currentText: '값1' },
        { ...index.formSlots[0], labelText: '중복라벨', targetNodeId: 'sec0:tblord:0:r2c1', slotId: 'b', currentText: '값2' }
      ]
    }
    expect(() => resolveFormSlotTarget(ambiguous, { label: '중복라벨' })).toThrow(/여러 개/)
  })

  it('prioritizes question-related slots and paragraphs within the existing caps', () => {
    const slots: FormSlot[] = Array.from({ length: 90 }, (_, i) => ({
      slotId: `slot-${i}`,
      labelNodeId: `label-${i}`,
      targetNodeId: `sec0:tblord:0:r${i}c1`,
      labelText: i === 87 ? '과제명' : `항목${i}`,
      currentText: i === 87 ? '이전 과제' : '',
      headerContext: [],
      rowAddr: i,
      colAddr: 1
    }))
    const selected = selectPromptSlots(slots, '과제명 칸을 다시 채워 주세요')
    expect(selected).toHaveLength(FORM_SLOT_PROMPT_LIMIT)
    expect(selected.some((slot) => slot.labelText === '과제명')).toBe(true)
    expect(selectPromptSlots(slots.slice(0, 6), '과제명')).toHaveLength(6)

    const paragraphs = Array.from({ length: 50 }, (_, i) => ({
      nodeId: `sec0:pord:${i}`,
      text: i === 48 ? '수행기관은 샘플기업입니다.' : `본문 ${i}`,
      inHeaderFooter: false
    }))
    const picked = selectPromptParagraphs(paragraphs, '수행기관 문단을 고쳐 주세요')
    expect(picked).toHaveLength(BODY_PARAGRAPH_PROMPT_LIMIT)
    expect(picked.some((paragraph) => paragraph.nodeId === 'sec0:pord:48')).toBe(true)
  })

  it('keeps the sample prompt within a bounded token size', async () => {
    const { index } = await loadFixture()
    const prompt = buildSystemPrompt(index, index.formSlots, {
      question: '참고 자료를 바탕으로 과제명, 수행기관, 담당자, 구축 기간, 주요 성과, 전력 절감률 칸을 채워 주세요.'
    })
    expect(estimateOllamaTokens(prompt)).toBeLessThan(4000)
    expect(prompt).toContain('label="과제명"')
    expect(prompt).toContain('current=""')
  })
})

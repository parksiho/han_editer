import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import {
  OLLAMA_SYSTEM_PROMPT_TOKEN_CAP,
  PROMPT_VALUE_CLIP,
  buildSystemPrompt,
  buildSystemPromptBundle
} from '../src/shared/ai/prompt'
import { estimateOllamaTokens } from '../src/shared/ai/ollama'
import {
  filterProposalOps,
  nextProposalNoticeState,
  noticeAfterProposalFilter,
  NO_DOCUMENT_CHANGES_NOTICE,
  TRUNCATED_OVERWRITE_NOTICE
} from '../src/shared/ai/proposal-filter'
import { localProposalPreview } from '../src/shared/diff/text-diff'
import {
  MIGRATE_PRIOR_DELIVERABLE_PRESET,
  OLLAMA_DIALOGUE_RESERVE_TOKENS,
  OLLAMA_INPUT_AFTER_TOOLS_TOKENS,
  systemPromptTokenBudget
} from '../src/shared/ai/prompt'
import type { FormSlot, PatchOp, PatchPreview } from '../src/shared/types'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  const pkg = await loadHwpxPackage(bytes)
  return { bytes, pkg, index: indexHwpxPackage(pkg) }
}

describe('PR16 review fixes', () => {
  it('sends full multiline values and marks only budget-clipped targets as replace_text', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const slot = history.index().formSlots.find((item) => item.labelText === '주요 성과')!
    const full = `첫 줄 성과\n둘째 줄 성과와 ${'가'.repeat(180)} 끝부분유지`
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: full }])
    const index = history.index()

    const fullPrompt = buildSystemPromptBundle(index, index.formSlots, {
      question: '주요 성과 칸을 다시 확인해 주세요.',
      tokenBudget: 12000
    })
    expect(fullPrompt.text).toContain('첫 줄 성과\n둘째 줄 성과와')
    expect(fullPrompt.text).toContain('끝부분유지')
    expect(fullPrompt.truncatedNodeIds).not.toContain(slot.targetNodeId)
    expect(fullPrompt.text).toContain('edit=full')

    const clipped = buildSystemPromptBundle(index, index.formSlots, {
      question: '주요 성과 칸을 다시 확인해 주세요.',
      tokenBudget: 1120
    })
    expect(clipped.truncatedNodeIds).toContain(slot.targetNodeId)
    expect(clipped.text).toContain('truncated=true')
    expect(clipped.text).toContain('edit=replace_text')
    expect(clipped.text).not.toContain('끝부분유지')
    expect(clipped.text).toContain('첫 줄 성과\n')
  })

  it('applies replace_text on a truncated cell without dropping the unseen tail', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const slot = history.index().formSlots.find((item) => item.labelText === '주요 성과')!
    const full = `앞부분수정대상 ${'나'.repeat(200)} 잘린뒤에도남아야함`
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: full }])
    await history.applyTurn([
      { type: 'replace_text', nodeId: slot.targetNodeId, oldText: '앞부분수정대상', newText: '앞부분고침' }
    ])
    const after = history.index().cells.find((cell) => cell.nodeId === slot.targetNodeId)?.text ?? ''
    expect(after.startsWith('앞부분고침')).toBe(true)
    expect(after).toContain('잘린뒤에도남아야함')
    expect(after.length).toBeGreaterThan(PROMPT_VALUE_CLIP)
  })

  it('drops identical text proposals and keeps style or alignment proposals', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const slot = history.index().formSlots.find((item) => item.labelText === '과제명')!
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '스마트공장 EMS 구축' }])
    const xmlBefore = history.current.getText('Contents/section0.xml')
    const preview = history.preview([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '스마트공장 EMS 구축' }])
    expect(preview[0]?.before).toBe(preview[0]?.after)

    const filtered = filterProposalOps(
      [
        { type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '스마트공장 EMS 구축' },
        { type: 'set_alignment', nodeId: slot.targetNodeId, alignment: 'CENTER' },
        { type: 'set_text_style', nodeId: slot.targetNodeId, bold: true }
      ],
      [
        preview[0]!,
        { op: { type: 'set_alignment', nodeId: slot.targetNodeId, alignment: 'CENTER' }, nodeId: slot.targetNodeId, before: '스마트공장 EMS 구축', after: '스마트공장 EMS 구축' },
        { op: { type: 'set_text_style', nodeId: slot.targetNodeId, bold: true }, nodeId: slot.targetNodeId, before: 'font=함초롬바탕', after: 'font=함초롬바탕; bold=true' }
      ],
      [],
      history.index()
    )
    expect(filtered.droppedNoOp).toBe(1)
    expect(filtered.ops.map((op) => op.type)).toEqual(['set_alignment', 'set_text_style'])

    await history.applyTurn([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '스마트공장 EMS 구축' }])
    expect(history.current.getText('Contents/section0.xml')).toBe(xmlBefore)

    const onlyNoOp = filterProposalOps(
      [{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '스마트공장 EMS 구축' }],
      preview,
      [],
      history.index()
    )
    expect(onlyNoOp.ops).toEqual([])
    expect(NO_DOCUMENT_CHANGES_NOTICE).toBe('변경할 내용이 없습니다.')
  })

  it('blocks overwrite proposals on truncated targets and keeps replace_text', () => {
    const ops: PatchOp[] = [
      { type: 'fill_table_cell', nodeId: 'sec0:tblord:0:r4c1', newText: '잘린 값만 보고 덮어씀' },
      { type: 'update_paragraph', nodeId: 'sec0:pord:3', newText: '잘린 문단 덮어씀' },
      { type: 'replace_text', nodeId: 'sec0:tblord:0:r4c1', oldText: '앞부분', newText: '고침' }
    ]
    const previews: PatchPreview[] = [
      { op: ops[0]!, nodeId: 'sec0:tblord:0:r4c1', before: '앞부분과 긴 뒷부분', after: '잘린 값만 보고 덮어씀' },
      { op: ops[1]!, nodeId: 'sec0:pord:3', before: '앞부분과 긴 뒷부분', after: '잘린 문단 덮어씀' },
      { op: ops[2]!, nodeId: 'sec0:tblord:0:r4c1', before: '앞부분과 긴 뒷부분', after: '고침과 긴 뒷부분' }
    ]
    const filtered = filterProposalOps(ops, previews, ['sec0:tblord:0:r4c1', 'sec0:pord:3'], null)
    expect(filtered.droppedOverwrite).toBe(2)
    expect(filtered.ops).toEqual([ops[2]])
  })

  it('keeps a long prompt under the Ollama system budget and lists table headers once', async () => {
    const { index } = await loadFixture()
    const long = '긴값'.repeat(80)
    const slots: FormSlot[] = Array.from({ length: 80 }, (_, i) => ({
      slotId: `slot-${i}`,
      labelNodeId: `sec0:tblord:0:r${i}c0`,
      targetNodeId: `sec0:tblord:0:r${i}c1`,
      labelText: i === 3 ? '과제명' : `항목${i}`,
      currentText: `${long}-${i}`,
      headerContext: [`아주 긴 머리글 ${'헤더'.repeat(40)}`],
      rowAddr: i,
      colAddr: 1
    }))
    const paragraphs = Array.from({ length: 40 }, (_, i) => ({
      nodeId: `sec0:pord:${i}`,
      sectionPath: 'Contents/section0.xml',
      paraId: String(i),
      text: `${long}-문단-${i}`,
      paraPrIDRef: '0',
      firstCharPrIDRef: '0',
      inHeaderFooter: false
    }))
    const bundle = buildSystemPromptBundle(
      { ...index, paragraphs, formSlots: slots },
      slots,
      { question: '과제명 칸을 채워 주세요.', tokenBudget: OLLAMA_SYSTEM_PROMPT_TOKEN_CAP }
    )
    expect(estimateOllamaTokens(bundle.text)).toBeLessThanOrEqual(OLLAMA_SYSTEM_PROMPT_TOKEN_CAP)
    expect(bundle.text).toContain('label="과제명"')
    const headerHits = bundle.text.split('headers=').length - 1
    expect(headerHits).toBe(1)
    expect(bundle.text).not.toContain(`headers=${slots[0]!.headerContext.join(' / ')} |`)
  })

  it('changes the blocked overwrite list when a preset or migrate guide is included', async () => {
    const { index } = await loadFixture()
    const slot = index.formSlots.find((item) => item.labelText === '주요 성과')!
    const filledIndex = {
      ...index,
      formSlots: index.formSlots.map((item) =>
        item.targetNodeId === slot.targetNodeId ? { ...item, currentText: '이미 적힌 주요 성과' } : item
      )
    }
    const plain = buildSystemPromptBundle(filledIndex, filledIndex.formSlots, {
      question: '주요 성과',
      tokenBudget: 1400
    })
    const withPreset = buildSystemPromptBundle(filledIndex, filledIndex.formSlots, {
      question: '주요 성과',
      tokenBudget: 1400,
      extraPreset: '가'.repeat(500),
      migratePrior: true
    })
    expect(MIGRATE_PRIOR_DELIVERABLE_PRESET.length).toBeGreaterThan(20)
    expect(plain.blockedOverwriteNodeIds).not.toContain(slot.targetNodeId)
    expect(withPreset.blockedOverwriteNodeIds).toContain(slot.targetNodeId)
  })

  it('blocks overwrite of omitted non-empty targets and still allows empty cells', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const filled = history.index().formSlots.find((item) => item.labelText === '주요 성과')!
    const empty = history.index().formSlots.find((item) => item.labelText === '과제명')!
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: filled.targetNodeId, newText: '이미 적힌 주요 성과 본문' }])
    const index = history.index()
    const bundle = buildSystemPromptBundle(index, index.formSlots, {
      question: '과제명만 채워 주세요.',
      tokenBudget: 1120
    })
    expect(bundle.text).not.toContain('이미 적힌 주요 성과 본문')
    expect(bundle.blockedOverwriteNodeIds).toContain(filled.targetNodeId)
    expect(bundle.blockedOverwriteNodeIds).not.toContain(empty.targetNodeId)

    const filtered = filterProposalOps(
      [
        { type: 'fill_table_cell', nodeId: filled.targetNodeId, newText: '덮어쓰면 안 됨' },
        { type: 'fill_table_cell', nodeId: empty.targetNodeId, newText: '스마트공장 EMS 구축' }
      ],
      [
        { op: { type: 'fill_table_cell', nodeId: filled.targetNodeId, newText: '덮어쓰면 안 됨' }, nodeId: filled.targetNodeId, before: '이미 적힌 주요 성과 본문', after: '덮어쓰면 안 됨' },
        { op: { type: 'fill_table_cell', nodeId: empty.targetNodeId, newText: '스마트공장 EMS 구축' }, nodeId: empty.targetNodeId, before: '', after: '스마트공장 EMS 구축' }
      ],
      bundle.blockedOverwriteNodeIds,
      index
    )
    expect(filtered.ops).toEqual([{ type: 'fill_table_cell', nodeId: empty.targetNodeId, newText: '스마트공장 EMS 구축' }])
  })

  it('uses real preview nodeIds so label fills and empty replacements are not misread', async () => {
    const { bytes, pkg } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const slot = history.index().formSlots.find((item) => item.labelText === '과제명')!
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '기존 과제명' }])
    const labelOp: PatchOp = { type: 'fill_table_cell', label: '과제명', newText: '덮어쓰기' }
    const clearOp: PatchOp = { type: 'fill_table_cell', nodeId: slot.targetNodeId, newText: '' }
    const local = [localProposalPreview(labelOp), localProposalPreview(clearOp)]
    expect(local[0]?.nodeId).toBe('과제명')
    expect(local[1]?.before).toBe('')

    const realLabel = history.preview([labelOp])
    const realClear = history.preview([clearOp])
    expect(realLabel[0]?.nodeId).toBe(slot.targetNodeId)
    expect(realClear[0]?.before).toBe('기존 과제명')
    expect(realClear[0]?.after).toBe('')

    const blocked = filterProposalOps([labelOp], [realLabel[0]!], [slot.targetNodeId], history.index())
    expect(blocked.ops).toEqual([])
    const cleared = filterProposalOps([clearOp], [realClear[0]!], [], history.index())
    expect(cleared.ops).toEqual([clearOp])
    const mistaken = filterProposalOps([clearOp], [local[1]!], [], history.index())
    expect(mistaken.droppedNoOp).toBe(1)
  })

  it('clears a no-change notice when a later streamed proposal actually changes text', () => {
    expect(noticeAfterProposalFilter(0, 0)).toBe(NO_DOCUMENT_CHANGES_NOTICE)
    expect(noticeAfterProposalFilter(1, 0)).toBe('')
    expect(noticeAfterProposalFilter(1, 1)).toMatch(/부분 수정/)
  })

  it('keeps many table headers inside the prompt budget and uses the dialogue reserve', async () => {
    const { index } = await loadFixture()
    const slots: FormSlot[] = Array.from({ length: 40 }, (_, i) => ({
      slotId: `slot-${i}`,
      labelNodeId: `sec0:tblord:${i}:r1c0`,
      targetNodeId: `sec0:tblord:${i}:r1c1`,
      labelText: `항목${i}`,
      currentText: '',
      headerContext: [`긴 머리글 ${'헤더'.repeat(30)} ${i}`],
      rowAddr: 1,
      colAddr: 1
    }))
    const bundle = buildSystemPromptBundle(
      { ...index, formSlots: slots },
      slots,
      { question: '항목3을 채워 주세요.', tokenBudget: 1200 }
    )
    expect(estimateOllamaTokens(bundle.text)).toBeLessThanOrEqual(1200)
    expect(bundle.text.split('headers=').length - 1).toBeLessThan(slots.length)
    expect(bundle.text).toContain('label="항목3"')
    expect(systemPromptTokenBudget('ollama')).toBeLessThanOrEqual(
      OLLAMA_INPUT_AFTER_TOOLS_TOKENS - OLLAMA_DIALOGUE_RESERVE_TOKENS
    )
    expect(OLLAMA_DIALOGUE_RESERVE_TOKENS).toBeGreaterThan(0)
  })

  it('keeps the overwrite notice across a second filter pass and leaves unrelated notices', () => {
    const first = nextProposalNoticeState({
      currentNotice: '',
      overwriteNoticeSeen: false,
      keptCount: 1,
      droppedOverwrite: 1
    })
    expect(first.notice).toBe(TRUNCATED_OVERWRITE_NOTICE)
    expect(first.overwriteNoticeSeen).toBe(true)

    const second = nextProposalNoticeState({
      currentNotice: first.notice,
      overwriteNoticeSeen: first.overwriteNoticeSeen,
      keptCount: 1,
      droppedOverwrite: 0
    })
    expect(second.notice).toBe(TRUNCATED_OVERWRITE_NOTICE)
    expect(second.overwriteNoticeSeen).toBe(true)

    const streamed = nextProposalNoticeState({
      currentNotice: second.notice,
      overwriteNoticeSeen: second.overwriteNoticeSeen,
      keptCount: 2,
      droppedOverwrite: 0
    })
    expect(streamed.notice).toBe(TRUNCATED_OVERWRITE_NOTICE)

    const unrelated = nextProposalNoticeState({
      currentNotice: '참고 자료가 길어 일부를 줄였습니다.',
      overwriteNoticeSeen: false,
      keptCount: 1,
      droppedOverwrite: 0
    })
    expect(unrelated.notice).toBe('참고 자료가 길어 일부를 줄였습니다.')

    const cleared = nextProposalNoticeState({
      currentNotice: NO_DOCUMENT_CHANGES_NOTICE,
      overwriteNoticeSeen: false,
      keptCount: 1,
      droppedOverwrite: 0
    })
    expect(cleared.notice).toBe('')
  })

  it('drops lower-relevance prompt items before later relevant ones when over budget', async () => {
    const { index } = await loadFixture()
    const slots: FormSlot[] = [
      {
        slotId: 'slot-low',
        labelNodeId: 'sec0:tblord:0:r1c0',
        targetNodeId: 'sec0:tblord:0:r1c1',
        labelText: '보조칸',
        currentText: '가'.repeat(80),
        headerContext: ['보조'],
        rowAddr: 1,
        colAddr: 1
      },
      {
        slotId: 'slot-high',
        labelNodeId: 'sec0:tblord:1:r1c0',
        targetNodeId: 'sec0:tblord:1:r1c1',
        labelText: '핵심칸',
        currentText: '나'.repeat(80),
        headerContext: ['핵심'],
        rowAddr: 1,
        colAddr: 1
      }
    ]
    const tight = buildSystemPromptBundle(
      { ...index, formSlots: slots, paragraphs: [] },
      slots,
      { question: '핵심칸을 채워 주세요.', tokenBudget: 1020 }
    )
    const roomy = buildSystemPromptBundle(
      { ...index, formSlots: slots, paragraphs: [] },
      slots,
      { question: '핵심칸을 채워 주세요.', tokenBudget: 12000 }
    )
    expect(roomy.text).toContain('label="보조칸"')
    expect(roomy.text).toContain('label="핵심칸"')
    expect(estimateOllamaTokens(tight.text)).toBeLessThanOrEqual(1020)
    expect(tight.text).toContain('label="핵심칸"')
    expect(tight.text).not.toContain('label="보조칸"')
  })
})

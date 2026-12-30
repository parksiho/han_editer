import { describe, expect, it } from 'vitest'
import {
  DIFF_BLOCK_SIMILARITY_THRESHOLD,
  diffText,
  shouldUseBlockDiff,
  textSimilarity
} from '../src/shared/diff/text-diff'

describe('proposal diff block replacement', () => {
  it('keeps character-level diff when before and after stay similar', () => {
    const parts = diffText('샘플 기관', '샘플 기업')
    expect(textSimilarity('샘플 기관', '샘플 기업')).toBeGreaterThanOrEqual(DIFF_BLOCK_SIMILARITY_THRESHOLD)
    expect(shouldUseBlockDiff('샘플 기관', '샘플 기업')).toBe(false)
    expect(parts.some((part) => part.type === 'equal' && part.text.includes('샘플 '))).toBe(true)
    expect(parts.some((part) => part.type === 'delete' && part.text.includes('관'))).toBe(true)
    expect(parts.some((part) => part.type === 'insert' && part.text.includes('업'))).toBe(true)
  })

  it('uses whole delete plus whole insert when similarity is below the threshold', () => {
    const before = '기존 구축 범위와 일정은 1단계로 한정함'
    const after = '로그인 화면에서 아이디와 비밀번호를 입력함'
    expect(textSimilarity(before, after)).toBeLessThan(DIFF_BLOCK_SIMILARITY_THRESHOLD)
    expect(shouldUseBlockDiff(before, after)).toBe(true)
    expect(diffText(before, after)).toEqual([
      { type: 'delete', text: before },
      { type: 'insert', text: after }
    ])
  })

  it('uses block diff for guide-text replacement even if some characters overlap', () => {
    const before = '※ 작성 방법: 항목을 기재하십시오'
    const after = '- 항목을 설명함.\n- 조회 조건을 입력함.'
    expect(shouldUseBlockDiff(before, after)).toBe(true)
    expect(diffText(before, after)).toEqual([
      { type: 'delete', text: before },
      { type: 'insert', text: after }
    ])
  })

  it('keeps multiline guide replacement as one deleted block and one inserted block', () => {
    const before = '※ 작성 방법: 항목을 기재하십시오\n※ 작성 방법: 체크 항목을 기재하십시오'
    const after = '① 아이디(필수 입력): 등록된 사용자 ID를 입력함\n② 비밀번호(필수 입력): 최소 8자 이상'
    const parts = diffText(before, after)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toEqual({ type: 'delete', text: before })
    expect(parts[1]).toEqual({ type: 'insert', text: after })
    expect(parts.some((part) => part.type === 'equal')).toBe(false)
  })
})

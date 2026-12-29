import { describe, expect, it } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import {
  assistantBubbleText,
  emptyChatUsageLabel,
  hasRequiredAiCredentials,
  markAssistantProposalNotice,
  shouldSubmitComposerKey,
  toProviderChatMessages
} from '../src/shared/ai/chat-ui'

describe('AI chat UI helpers', () => {
  it('sends on Enter and keeps Shift+Enter as a newline', () => {
    expect(shouldSubmitComposerKey({ key: 'Enter', shiftKey: false })).toBe(true)
    expect(shouldSubmitComposerKey({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(shouldSubmitComposerKey({ key: 'a', shiftKey: false })).toBe(false)
  })

  it('does not send while a Korean IME composition is active', () => {
    expect(shouldSubmitComposerKey({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false)
    expect(shouldSubmitComposerKey({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe(false)
  })

  it('replaces empty assistant bubbles with streaming or proposal guidance', () => {
    expect(assistantBubbleText({ content: '', streaming: true, isLast: true })).toEqual({
      text: '응답 중…',
      placeholder: true
    })
    expect(assistantBubbleText({ content: '  ', streaming: false, isLast: true, notice: 'proposal-created' })).toEqual({
      text: '패치 제안을 생성했습니다. 아래 카드에서 확인하세요.',
      placeholder: true
    })
    expect(assistantBubbleText({ content: '채워 두었습니다.', streaming: false, isLast: true, notice: 'proposal-created' })).toEqual({
      text: '채워 두었습니다.',
      placeholder: false
    })
  })

  it('keeps a proposal notice on the originating message after the card is gone', () => {
    const marked = markAssistantProposalNotice([
      { role: 'user', content: '과제명 칸을 채워 주세요.' },
      { role: 'assistant', content: '' }
    ])
    expect(marked[1]?.notice).toBe('proposal-created')
    expect(assistantBubbleText({
      content: marked[1]?.content ?? '',
      streaming: false,
      isLast: false,
      notice: marked[1]?.notice
    })).toEqual({
      text: '패치 제안을 생성했습니다. 아래 카드에서 확인하세요.',
      placeholder: true
    })
    expect(assistantBubbleText({ content: '', streaming: false, isLast: true })).toEqual({
      text: '응답 내용이 없습니다.',
      placeholder: true
    })
  })

  it('strips display-only notice fields from the next AI request history', () => {
    expect(toProviderChatMessages([
      { role: 'user', content: '과제명 칸을 채워 주세요.' },
      { role: 'assistant', content: '', notice: 'proposal-created' }
    ])).toEqual([
      { role: 'user', content: '과제명 칸을 채워 주세요.' },
      { role: 'assistant', content: '' }
    ])
  })

  it('labels the selected provider without claiming a live connection', () => {
    expect(emptyChatUsageLabel(DEFAULT_AI_SETTINGS)).toBe('사용할 AI: Ollama · llama3.2')
    expect(emptyChatUsageLabel(DEFAULT_AI_SETTINGS)).not.toMatch(/연결됨/)
    expect(
      hasRequiredAiCredentials({
        settings: DEFAULT_AI_SETTINGS,
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(true)
    expect(
      hasRequiredAiCredentials({
        settings: { ...DEFAULT_AI_SETTINGS, provider: 'openai' },
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(false)
    expect(
      hasRequiredAiCredentials({
        settings: { ...DEFAULT_AI_SETTINGS, provider: 'chatgpt' },
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(false)
  })
})

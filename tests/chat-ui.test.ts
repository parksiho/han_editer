import { describe, expect, it } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import {
  assistantBubbleText,
  connectionSummary,
  isAiProviderConnected,
  shouldSubmitComposerKey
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
    expect(assistantBubbleText({ content: '', streaming: true, isLast: true, hasProposal: false })).toEqual({
      text: '응답 중…',
      placeholder: true
    })
    expect(assistantBubbleText({ content: '  ', streaming: false, isLast: true, hasProposal: true })).toEqual({
      text: '패치 제안을 생성했습니다. 아래 카드에서 확인하세요.',
      placeholder: true
    })
    expect(assistantBubbleText({ content: '채워 두었습니다.', streaming: false, isLast: true, hasProposal: true })).toEqual({
      text: '채워 두었습니다.',
      placeholder: false
    })
  })

  it('reports whether the current provider is configured', () => {
    expect(
      isAiProviderConnected({
        settings: DEFAULT_AI_SETTINGS,
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(true)
    expect(connectionSummary(DEFAULT_AI_SETTINGS)).toBe('Ollama · llama3.2')
    expect(
      isAiProviderConnected({
        settings: { ...DEFAULT_AI_SETTINGS, provider: 'openai' },
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(false)
    expect(
      isAiProviderConnected({
        settings: { ...DEFAULT_AI_SETTINGS, provider: 'openai-compat', customBaseUrl: 'http://127.0.0.1:8787/v1', customModel: 'mock' },
        keysPresent: {},
        chatgpt: { signedIn: false, planUsageEnabled: false },
        openrouter: { connected: false }
      })
    ).toBe(true)
  })
})

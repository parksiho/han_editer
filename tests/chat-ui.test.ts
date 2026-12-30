import { describe, expect, it } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import {
  appendAssistantText,
  assistantBubbleText,
  beginChatTurn,
  emptyChatUsageLabel,
  hasRequiredAiCredentials,
  markAssistantProposalNotice,
  rollbackChatTurn,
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

  it('appends streamed assistant text without mutating previous state', () => {
    const original = [
      { role: 'user' as const, content: '칸을 채워 주세요.' },
      { role: 'assistant' as const, content: '' }
    ]
    const first = appendAssistantText(original, '참고')
    const second = appendAssistantText(first, ' 자료의')
    expect(original[1]?.content).toBe('')
    expect(first[1]?.content).toBe('참고')
    expect(second[1]?.content).toBe('참고 자료의')
    expect(second[1]).not.toBe(original[1])
    expect(appendAssistantText(second, '참고 자료의')).toEqual([
      { role: 'user', content: '칸을 채워 주세요.' },
      { role: 'assistant', content: '참고 자료의참고 자료의' }
    ])
  })

  it('does not double streamed text when a React updater is invoked twice', () => {
    const original = [
      { role: 'user' as const, content: '칸을 채워 주세요.' },
      { role: 'assistant' as const, content: '참' }
    ]
    const updater = (prev: typeof original) => appendAssistantText(prev, '고')
    const once = updater(original)
    const twice = updater(original)
    expect(once[1]?.content).toBe('참고')
    expect(twice[1]?.content).toBe('참고')
    expect(original[1]?.content).toBe('참')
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

  it('keeps previous proposal notices on screen for the next send and retry', () => {
    const previous: Array<{ role: 'user' | 'assistant'; content: string; notice?: 'proposal-created' }> = [
      { role: 'user', content: '과제명 칸을 채워 주세요.' },
      { role: 'assistant', content: '', notice: 'proposal-created' }
    ]
    const next = beginChatTurn({
      screenChat: previous,
      userText: '수행기관도 채워 주세요.',
      retry: false
    })
    expect(next.screenChat[1]?.notice).toBe('proposal-created')
    expect(next.screenChat.map((item) => item.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(next.screenChat.filter((item) => item.role === 'user').map((item) => item.content)).toEqual([
      '과제명 칸을 채워 주세요.',
      '수행기관도 채워 주세요.'
    ])
    expect(next.requestMessages).toEqual([
      { role: 'user', content: '과제명 칸을 채워 주세요.' },
      { role: 'assistant', content: '' },
      { role: 'user', content: '수행기관도 채워 주세요.' }
    ])
    expect(next.requestMessages.every((item) => !('notice' in item))).toBe(true)

    const failed = rollbackChatTurn(next.screenChat)
    expect(failed[1]?.notice).toBe('proposal-created')
    expect(failed.map((item) => item.role)).toEqual(['user', 'assistant', 'user'])

    const retried = beginChatTurn({
      screenChat: failed,
      userText: '수행기관도 채워 주세요.',
      retry: true,
      retryRequestMessages: next.requestMessages
    })
    expect(retried.screenChat[1]?.notice).toBe('proposal-created')
    expect(retried.screenChat.filter((item) => item.role === 'user')).toHaveLength(2)
    expect(retried.screenChat.map((item) => item.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(retried.requestMessages).toEqual(next.requestMessages)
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

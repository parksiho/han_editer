import type { AiSettings, ChatGptPublicStatus, OpenRouterPublicStatus } from '../types'

export type ComposerKeyEvent = {
  key: string
  shiftKey: boolean
  isComposing?: boolean
  keyCode?: number
}

export function shouldSubmitComposerKey(event: ComposerKeyEvent): boolean {
  if (event.key !== 'Enter' || event.shiftKey) return false
  if (event.isComposing || event.keyCode === 229) return false
  return true
}

export function assistantBubbleText(options: {
  content: string
  streaming: boolean
  isLast: boolean
  hasProposal: boolean
}): { text: string; placeholder: boolean } {
  if (options.content.trim()) return { text: options.content, placeholder: false }
  if (options.streaming && options.isLast) return { text: '응답 중…', placeholder: true }
  if (options.hasProposal) {
    return { text: '패치 제안을 생성했습니다. 아래 카드에서 확인하세요.', placeholder: true }
  }
  return { text: '응답 내용이 없습니다.', placeholder: true }
}

const PROVIDER_LABELS: Record<AiSettings['provider'], string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  xai: 'xAI',
  gemini: 'Gemini',
  ollama: 'Ollama',
  'openai-compat': 'OpenAI 호환',
  chatgpt: 'ChatGPT',
  openrouter: 'OpenRouter'
}

export function providerLabel(provider: AiSettings['provider']): string {
  return PROVIDER_LABELS[provider] ?? provider
}

export function currentProviderModel(settings: AiSettings): string {
  if (settings.provider === 'anthropic') return settings.anthropicModel.trim()
  if (settings.provider === 'xai') return settings.xaiModel.trim()
  if (settings.provider === 'gemini') return settings.geminiModel.trim()
  if (settings.provider === 'ollama') return settings.ollamaModel.trim()
  if (settings.provider === 'openai-compat') return settings.customModel.trim()
  if (settings.provider === 'chatgpt') return settings.chatgptModel.trim()
  if (settings.provider === 'openrouter') return settings.openrouterModel.trim()
  return settings.openaiModel.trim()
}

export function isAiProviderConnected(input: {
  settings: AiSettings
  keysPresent: Record<string, boolean>
  chatgpt: Pick<ChatGptPublicStatus, 'signedIn' | 'planUsageEnabled'>
  openrouter: Pick<OpenRouterPublicStatus, 'connected'>
}): boolean {
  const { settings, keysPresent, chatgpt, openrouter } = input
  if (settings.provider === 'ollama') return Boolean(settings.ollamaBaseUrl.trim() && settings.ollamaModel.trim())
  if (settings.provider === 'openai-compat') {
    return Boolean(settings.customBaseUrl.trim() && settings.customModel.trim())
  }
  if (settings.provider === 'chatgpt') return Boolean(chatgpt.signedIn && chatgpt.planUsageEnabled)
  if (settings.provider === 'openrouter') return Boolean(openrouter.connected)
  if (settings.provider === 'openai') return Boolean(keysPresent.openai)
  if (settings.provider === 'anthropic') return Boolean(keysPresent.anthropic)
  if (settings.provider === 'xai') return Boolean(keysPresent.xai)
  if (settings.provider === 'gemini') return Boolean(keysPresent.gemini)
  return false
}

export function connectionSummary(settings: AiSettings): string {
  const model = currentProviderModel(settings)
  return model ? `${providerLabel(settings.provider)} · ${model}` : providerLabel(settings.provider)
}

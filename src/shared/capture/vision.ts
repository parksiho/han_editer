import type { AiProviderId, AiSettings } from '../types'

const VISION_MODEL_HINTS = [
  'vision',
  'llava',
  'bakllava',
  'moondream',
  'minicpm-v',
  'qwen2-vl',
  'qwen2.5-vl',
  'qwen-vl',
  'gpt-4o',
  'gpt-4.1',
  'gpt-4-turbo',
  'gpt-4-vision',
  'gpt-5',
  'o1',
  'o3',
  'o4',
  'claude-3',
  'claude-4',
  'claude-sonnet',
  'claude-opus',
  'claude-haiku',
  'gemini',
  'grok-2-vision',
  'grok-4',
  'pixtral',
  'llama3.2-vision',
  'llama-3.2-vision'
]

export function currentModelName(settings: AiSettings): string {
  if (settings.provider === 'anthropic') return settings.anthropicModel
  if (settings.provider === 'xai') return settings.xaiModel
  if (settings.provider === 'gemini') return settings.geminiModel
  if (settings.provider === 'ollama') return settings.ollamaModel
  if (settings.provider === 'openai-compat') return settings.customModel
  if (settings.provider === 'chatgpt') return settings.chatgptModel
  if (settings.provider === 'openrouter') return settings.openrouterModel
  return settings.openaiModel
}

export function modelNameLooksVisionCapable(model: string): boolean {
  const lower = model.trim().toLowerCase()
  if (!lower) return false
  return VISION_MODEL_HINTS.some((hint) => lower.includes(hint))
}

export function providerDefaultsToVision(provider: AiProviderId): boolean {
  return provider === 'gemini' || provider === 'anthropic' || provider === 'openai' || provider === 'chatgpt'
}

export function inferVisionSupport(settings: AiSettings, ollamaCapabilities?: string[]): boolean {
  if (settings.provider === 'ollama') {
    if (Array.isArray(ollamaCapabilities)) return ollamaCapabilities.includes('vision')
    return modelNameLooksVisionCapable(settings.ollamaModel)
  }
  if (providerDefaultsToVision(settings.provider) && !currentModelName(settings).trim()) return true
  return modelNameLooksVisionCapable(currentModelName(settings)) || providerDefaultsToVision(settings.provider)
}

export const MARKER_SUGGEST_PROMPT = [
  '화면 캡처 이미지에서 사용자가 조작하거나 읽는 주요 UI 요소를 찾으십시오.',
  '응답은 JSON 객체 하나만 반환하십시오. HTML, 스크립트, 설명 문장, 코드 펜스를 넣지 마십시오.',
  '스키마: {"markers":[{"number":1,"x":0.0,"y":0.0,"name":"요소 이름"}]}',
  'n은 1부터 빠짐없는 정수, x와 y는 이미지 왼쪽 위를 0, 오른쪽 아래를 1로 하는 비율 좌표입니다.',
  'name은 짧은 한국어 요소 이름입니다. 최대 20개입니다.',
  '이미지에 없는 요소를 만들지 마십시오.'
].join('\n')

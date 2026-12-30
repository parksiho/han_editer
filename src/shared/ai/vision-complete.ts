import type { AiSettings } from '../types'
import { currentModelName } from '../capture/vision'
import { MARKER_SUGGEST_PROMPT } from '../capture/vision'
import { createTimeoutController } from './abort'
import { CHATGPT_RESPONSES_URL } from './chatgpt-constants'
import { normalizeOpenAiCompatBaseUrl } from './http-url'
import { fetchOllamaShow, normalizeOllamaModelName } from './ollama'
import { ollamaEndpoint, validateOllamaBaseUrl } from './ollama-url'
import { OPENROUTER_API_BASE, OPENROUTER_ORIGIN } from './openrouter-constants'
import { ProviderHttpError, toKoreanProviderError } from './provider-errors'
import type { ProviderKeys } from './providers'
import { safeFetch } from './safe-fetch'
import { inferVisionSupport } from '../capture/vision'

export interface VisionImageInput {
  mimeType: string
  base64: string
}

export interface VisionSupportResult {
  supported: boolean
  confirmed: boolean
  reason: string
}

function stripDataUrl(base64: string): string {
  const comma = base64.indexOf(',')
  return base64.startsWith('data:') && comma >= 0 ? base64.slice(comma + 1) : base64
}

function dataUrl(image: VisionImageInput): string {
  return `data:${image.mimeType || 'image/png'};base64,${stripDataUrl(image.base64)}`
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { raw: text }
  }
}

function textFromUnknown(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const rec = value as Record<string, unknown>
  if (typeof rec.content === 'string') return rec.content
  if (typeof rec.text === 'string') return rec.text
  return ''
}

export async function detectVisionSupport(settings: AiSettings, signal?: AbortSignal): Promise<VisionSupportResult> {
  if (settings.provider === 'ollama') {
    const model = normalizeOllamaModelName(settings.ollamaModel)
    if (!model) return { supported: false, confirmed: false, reason: 'Ollama 모델이 선택되지 않았습니다.' }
    const show = await fetchOllamaShow(settings.ollamaBaseUrl, model, signal)
    if (show?.capabilities) {
      const supported = show.capabilities.includes('vision')
      return {
        supported,
        confirmed: true,
        reason: supported ? '현재 Ollama 모델이 비전을 지원합니다.' : '현재 Ollama 모델은 비전을 지원하지 않습니다. 미리보기에서 직접 마커를 찍으십시오.'
      }
    }
    const guessed = inferVisionSupport(settings)
    return {
      supported: guessed,
      confirmed: guessed,
      reason: guessed
        ? '모델 이름으로 비전 지원을 추정했습니다.'
        : '비전 지원을 확인하지 못했습니다. 미리보기에서 직접 마커를 찍으십시오.'
    }
  }
  const supported = inferVisionSupport(settings)
  return {
    supported,
    confirmed: true,
    reason: supported ? '현재 모델이 비전을 지원합니다.' : '현재 모델은 비전을 지원하지 않습니다. 미리보기에서 직접 마커를 찍으십시오.'
  }
}

async function completeOllama(settings: AiSettings, image: VisionImageInput, signal: AbortSignal): Promise<string> {
  const model = normalizeOllamaModelName(settings.ollamaModel)
  if (!model) throw new Error('Ollama 모델 이름이 비어 있습니다.')
  const response = await safeFetch(ollamaEndpoint(validateOllamaBaseUrl(settings.ollamaBaseUrl), '/api/chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model,
      stream: false,
      format: 'json',
      messages: [{ role: 'user', content: MARKER_SUGGEST_PROMPT, images: [stripDataUrl(image.base64)] }]
    })
  })
  if (!response.ok) throw new ProviderHttpError(response.status, 'ollama', `Ollama 비전 요청이 실패했습니다. (${response.status})`)
  const json = (await readJson(response)) as { message?: { content?: string }; error?: string }
  if (json.error) throw new Error(json.error)
  return json.message?.content ?? ''
}

async function completeOpenAiCompat(
  base: string,
  apiKey: string,
  model: string,
  image: VisionImageInput,
  signal: AbortSignal,
  requireKey: boolean
): Promise<string> {
  if (requireKey && !apiKey) throw new Error('API 키가 설정되지 않았습니다.')
  if (!model.trim()) throw new Error('모델 이름이 설정되지 않았습니다.')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const response = await safeFetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      stream: false,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: MARKER_SUGGEST_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl(image) } }
          ]
        }
      ]
    })
  })
  if (!response.ok) throw new ProviderHttpError(response.status, 'openai', `비전 요청이 실패했습니다. (${response.status})`)
  const json = (await readJson(response)) as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = json.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((part) => textFromUnknown(part)).join('\n')
  return ''
}

async function completeAnthropic(settings: AiSettings, apiKey: string, image: VisionImageInput, signal: AbortSignal): Promise<string> {
  if (!apiKey) throw new Error('Anthropic API 키가 설정되지 않았습니다.')
  const response = await safeFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    signal,
    body: JSON.stringify({
      model: settings.anthropicModel,
      max_tokens: 2048,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: image.mimeType || 'image/png', data: stripDataUrl(image.base64) }
            },
            { type: 'text', text: MARKER_SUGGEST_PROMPT }
          ]
        }
      ]
    })
  })
  if (!response.ok) throw new ProviderHttpError(response.status, 'anthropic', `비전 요청이 실패했습니다. (${response.status})`)
  const json = (await readJson(response)) as { content?: Array<{ type?: string; text?: string }> }
  return (json.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n')
}

async function completeGemini(settings: AiSettings, apiKey: string, image: VisionImageInput, signal: AbortSignal): Promise<string> {
  if (!apiKey) throw new Error('Gemini API 키가 설정되지 않았습니다.')
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${settings.geminiModel}:generateContent?key=${encodeURIComponent(apiKey)}`
  const response = await safeFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: image.mimeType || 'image/png', data: stripDataUrl(image.base64) } },
            { text: MARKER_SUGGEST_PROMPT }
          ]
        }
      ]
    })
  })
  if (!response.ok) throw new ProviderHttpError(response.status, 'gemini', `비전 요청이 실패했습니다. (${response.status})`)
  const json = (await readJson(response)) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  return (json.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('\n')
}

async function completeChatGpt(accessToken: string, model: string, image: VisionImageInput, signal: AbortSignal): Promise<string> {
  if (!accessToken) throw new Error('ChatGPT 로그인이 필요합니다.')
  if (!model.trim()) throw new Error('모델 이름이 설정되지 않았습니다.')
  const response = await safeFetch(CHATGPT_RESPONSES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    signal,
    body: JSON.stringify({
      model,
      store: false,
      stream: false,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: MARKER_SUGGEST_PROMPT },
            { type: 'input_image', image_url: dataUrl(image) }
          ]
        }
      ]
    })
  })
  if (!response.ok) throw new ProviderHttpError(response.status, 'chatgpt', `비전 요청이 실패했습니다. (${response.status})`)
  const json = (await readJson(response)) as {
    output_text?: string
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>
  }
  if (json.output_text) return json.output_text
  return (json.output ?? [])
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? '')
    .join('\n')
}

export async function completeVisionMarkerJson(
  settings: AiSettings,
  keys: ProviderKeys,
  image: VisionImageInput,
  options?: { signal?: AbortSignal; chatgptAccessToken?: string }
): Promise<string> {
  const timeout = createTimeoutController(60_000, options?.signal)
  try {
    if (settings.provider === 'ollama') return await completeOllama(settings, image, timeout.signal)
    if (settings.provider === 'anthropic') return await completeAnthropic(settings, keys.anthropic ?? '', image, timeout.signal)
    if (settings.provider === 'gemini') return await completeGemini(settings, keys.gemini ?? '', image, timeout.signal)
    if (settings.provider === 'chatgpt') {
      return await completeChatGpt(options?.chatgptAccessToken ?? '', settings.chatgptModel, image, timeout.signal)
    }
    if (settings.provider === 'openai-compat') {
      return await completeOpenAiCompat(
        normalizeOpenAiCompatBaseUrl(settings.customBaseUrl),
        keys.custom ?? '',
        settings.customModel,
        image,
        timeout.signal,
        false
      )
    }
    if (settings.provider === 'openrouter') {
      if (new URL(OPENROUTER_API_BASE).origin !== OPENROUTER_ORIGIN) {
        throw new Error('OpenRouter origin이 https://openrouter.ai 이 아닙니다.')
      }
      return await completeOpenAiCompat(OPENROUTER_API_BASE, keys.openrouter ?? '', settings.openrouterModel, image, timeout.signal, true)
    }
    const key = settings.provider === 'xai' ? keys.xai : keys.openai
    const base = settings.provider === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1'
    return await completeOpenAiCompat(base, key ?? '', currentModelName(settings), image, timeout.signal, true)
  } catch (error) {
    throw new Error(toKoreanProviderError(error, settings.provider, { timedOut: timeout.timedOut() }))
  } finally {
    timeout.cleanup()
  }
}

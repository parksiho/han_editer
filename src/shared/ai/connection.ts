import type { AiProviderId, AiSettings } from '../types'
import { CONNECTION_TIMEOUT_MS, MODEL_LIST_TIMEOUT_MS, createTimeoutController } from './abort'
import { normalizeOpenAiCompatBaseUrl } from './http-url'
import { validateOllamaBaseUrl } from './ollama-url'
import { assertOllamaChatModel, listChatCapableOllamaModels } from './ollama'
import { ProviderHttpError, toKoreanProviderError } from './provider-errors'
import { safeFetch } from './safe-fetch'
import type { ProviderKeys } from './providers'
import { listChatGptModels } from './chatgpt-responses'
import { OPENROUTER_KEY_URL, OPENROUTER_MODELS_URL } from './openrouter-constants'
import { listOpenRouterModelInfos } from './openrouter-models'
import { assertOpenRouterUrl } from './openrouter-oauth'

export interface ConnectionTestResult {
  ok: boolean
  latencyMs?: number
  status?: number
  message: string
}

export interface ModelListResult {
  ok: boolean
  models: string[]
  error?: string
}

interface ProviderRequest {
  url: string
  headers: Record<string, string>
}

function requireKey(key: string | undefined, label: string): string {
  if (!key?.trim()) throw new Error(`${label} API 키가 설정되지 않았습니다.`)
  return key.trim()
}

function resolveProviderRequest(settings: AiSettings, keys: ProviderKeys, kind: 'test' | 'models'): ProviderRequest {
  const provider = settings.provider
  if (provider === 'ollama') {
    const base = validateOllamaBaseUrl(settings.ollamaBaseUrl)
    return { url: `${base}/api/tags`, headers: {} }
  }
  if (provider === 'openai') {
    return {
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: `Bearer ${requireKey(keys.openai, 'OpenAI')}` }
    }
  }
  if (provider === 'xai') {
    return {
      url: 'https://api.x.ai/v1/models',
      headers: { Authorization: `Bearer ${requireKey(keys.xai, 'xAI')}` }
    }
  }
  if (provider === 'openai-compat') {
    const base = normalizeOpenAiCompatBaseUrl(settings.customBaseUrl)
    const headers: Record<string, string> = {}
    if (keys.custom?.trim()) headers.Authorization = `Bearer ${keys.custom.trim()}`
    return { url: `${base}/models`, headers }
  }
  if (provider === 'openrouter') {
    return {
      url: assertOpenRouterUrl(kind === 'test' ? OPENROUTER_KEY_URL : OPENROUTER_MODELS_URL, kind === 'test' ? 'key' : 'models'),
      headers: { Authorization: `Bearer ${requireKey(keys.openrouter, 'OpenRouter')}` }
    }
  }
  if (provider === 'anthropic') {
    return {
      url: 'https://api.anthropic.com/v1/models',
      headers: {
        'x-api-key': requireKey(keys.anthropic, 'Anthropic'),
        'anthropic-version': '2023-06-01'
      }
    }
  }
  if (provider === 'gemini') {
    const key = requireKey(keys.gemini, 'Gemini')
    const path = kind === 'models' ? 'models' : 'models'
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/${path}?key=${encodeURIComponent(key)}`,
      headers: {}
    }
  }
  throw new Error('지원하지 않는 AI 제공자입니다.')
}

async function fetchProvider(
  settings: AiSettings,
  keys: ProviderKeys,
  timeoutMs: number,
  kind: 'test' | 'models',
  signal?: AbortSignal
): Promise<Response> {
  const request = resolveProviderRequest(settings, keys, kind)
  const timeout = createTimeoutController(timeoutMs, signal)
  try {
    const response = await safeFetch(request.url, { method: 'GET', headers: request.headers, signal: timeout.signal })
    if (!response.ok) throw new ProviderHttpError(response.status, settings.provider)
    return response
  } catch (error) {
    if (timeout.timedOut()) {
      throw new Error(toKoreanProviderError(error, settings.provider, { timedOut: true }))
    }
    throw new Error(toKoreanProviderError(error, settings.provider))
  } finally {
    timeout.cleanup()
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
}

function parseModels(provider: AiProviderId, json: unknown): string[] {
  if (provider === 'ollama') {
    const models = (json as { models?: Array<{ name?: string }> }).models ?? []
    return unique(models.map((model) => model.name ?? ''))
  }
  if (provider === 'gemini') {
    const models = (json as { models?: Array<{ name?: string }> }).models ?? []
    return unique(models.map((model) => (model.name ?? '').replace(/^models\//, '')))
  }
  const data = (json as { data?: Array<{ id?: string }> }).data ?? []
  return unique(data.map((model) => model.id ?? ''))
}

export async function testProviderConnection(
  settings: AiSettings,
  keys: ProviderKeys,
  signal?: AbortSignal,
  chatgptAccessToken?: string
): Promise<ConnectionTestResult> {
  const started = Date.now()
  try {
    if (settings.provider === 'chatgpt') {
      if (!chatgptAccessToken) throw new Error('ChatGPT 계정으로 로그인해 주세요.')
      const timeout = createTimeoutController(CONNECTION_TIMEOUT_MS, signal)
      try {
        const models = await listChatGptModels(chatgptAccessToken, timeout.signal)
        const latencyMs = Date.now() - started
        return {
          ok: true,
          latencyMs,
          status: 200,
          message: `연결 성공 (${latencyMs}ms, 모델 ${models.length}개)`
        }
      } finally {
        timeout.cleanup()
      }
    }
    if (settings.provider === 'ollama') {
      const timeout = createTimeoutController(CONNECTION_TIMEOUT_MS, signal)
      try {
        validateOllamaBaseUrl(settings.ollamaBaseUrl)
        await assertOllamaChatModel(settings.ollamaBaseUrl, settings.ollamaModel, timeout.signal)
        const latencyMs = Date.now() - started
        return {
          ok: true,
          latencyMs,
          status: 200,
          message: `연결 성공 (${latencyMs}ms)`
        }
      } catch (error) {
        if (timeout.timedOut()) {
          throw new Error(toKoreanProviderError(error, settings.provider, { timedOut: true }))
        }
        throw new Error(toKoreanProviderError(error, settings.provider))
      } finally {
        timeout.cleanup()
      }
    }
    const response = await fetchProvider(settings, keys, CONNECTION_TIMEOUT_MS, 'test', signal)
    const latencyMs = Date.now() - started
    return {
      ok: true,
      latencyMs,
      status: response.status,
      message: `연결 성공 (${latencyMs}ms)`
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: error instanceof Error ? error.message : toKoreanProviderError(error, settings.provider)
    }
  }
}

export async function listProviderModels(
  settings: AiSettings,
  keys: ProviderKeys,
  signal?: AbortSignal,
  chatgptAccessToken?: string
): Promise<ModelListResult> {
  try {
    if (settings.provider === 'chatgpt') {
      if (!chatgptAccessToken) throw new Error('ChatGPT 계정으로 로그인해 주세요.')
      const timeout = createTimeoutController(MODEL_LIST_TIMEOUT_MS, signal)
      try {
        const models = await listChatGptModels(chatgptAccessToken, timeout.signal)
        return { ok: true, models: models.map((model) => model.slug) }
      } finally {
        timeout.cleanup()
      }
    }
    if (settings.provider === 'openrouter') {
      const models = await listOpenRouterModelInfos(requireKey(keys.openrouter, 'OpenRouter'), signal)
      return { ok: true, models: models.map((model) => model.id) }
    }
    if (settings.provider === 'ollama') {
      const timeout = createTimeoutController(MODEL_LIST_TIMEOUT_MS, signal)
      try {
        const models = await listChatCapableOllamaModels(settings.ollamaBaseUrl, timeout.signal)
        return { ok: true, models }
      } catch (error) {
        throw new Error(toKoreanProviderError(error, 'ollama', { timedOut: timeout.timedOut() }))
      } finally {
        timeout.cleanup()
      }
    }
    const response = await fetchProvider(settings, keys, MODEL_LIST_TIMEOUT_MS, 'models', signal)
    const json = (await response.json()) as unknown
    return { ok: true, models: parseModels(settings.provider, json) }
  } catch (error) {
    return {
      ok: false,
      models: [],
      error: error instanceof Error ? error.message : toKoreanProviderError(error, settings.provider)
    }
  }
}

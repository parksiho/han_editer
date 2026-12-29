import type { AiSettings } from '../types'
import { MODEL_LIST_TIMEOUT_MS, createTimeoutController } from './abort'
import { OPENROUTER_MODELS_URL } from './openrouter-constants'
import { assertOpenRouterUrl } from './openrouter-oauth'
import { ProviderHttpError, toKoreanProviderError } from './provider-errors'
import { safeFetch } from './safe-fetch'

export interface OpenRouterModelInfo {
  id: string
  supportsTools: boolean
}

function uniqueModels(models: OpenRouterModelInfo[]): OpenRouterModelInfo[] {
  const seen = new Set<string>()
  const out: OpenRouterModelInfo[] = []
  for (const model of models) {
    const id = model.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, supportsTools: model.supportsTools })
  }
  return out
}

export function parseOpenRouterModels(json: unknown): OpenRouterModelInfo[] {
  const data = (json as { data?: Array<{ id?: string; supported_parameters?: unknown }> }).data ?? []
  return uniqueModels(
    data.map((model) => ({
      id: model.id ?? '',
      supportsTools: Array.isArray(model.supported_parameters) && model.supported_parameters.includes('tools')
    }))
  )
}

export function pickDefaultOpenRouterToolModel(models: OpenRouterModelInfo[]): string {
  return models.find((model) => model.supportsTools)?.id ?? ''
}

export function resolveOpenRouterModel(current: string, models: OpenRouterModelInfo[]): string {
  if (current.trim()) return current
  return pickDefaultOpenRouterToolModel(models)
}

export async function assignDefaultOpenRouterModel(options: {
  loadSettings: () => AiSettings
  saveSettings: (settings: AiSettings) => void
  listModels: () => Promise<OpenRouterModelInfo[]>
}): Promise<AiSettings> {
  const initial = options.loadSettings()
  if (initial.openrouterModel.trim()) return initial
  try {
    const models = await options.listModels()
    const latest = options.loadSettings()
    if (latest.openrouterModel.trim()) return latest
    const picked = resolveOpenRouterModel(latest.openrouterModel, models)
    if (!picked) return latest
    options.saveSettings({ ...latest, openrouterModel: picked })
    return options.loadSettings()
  } catch {
    return options.loadSettings()
  }
}

export async function listOpenRouterModelInfos(
  apiKey: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): Promise<OpenRouterModelInfo[]> {
  if (!apiKey.trim()) throw new Error('OpenRouter에 로그인해 주세요.')
  const timeout = createTimeoutController(MODEL_LIST_TIMEOUT_MS, signal)
  try {
    const url = assertOpenRouterUrl(OPENROUTER_MODELS_URL, 'models')
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      signal: timeout.signal
    })
    if (!response.ok) throw new ProviderHttpError(response.status, 'openrouter')
    return parseOpenRouterModels(await response.json())
  } catch (error) {
    throw new Error(toKoreanProviderError(error, 'openrouter', { timedOut: timeout.timedOut() }))
  } finally {
    timeout.cleanup()
  }
}

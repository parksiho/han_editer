import type { OllamaInputLimit } from '../types'
import { PATCH_TOOLS } from './prompt'
import { ollamaEndpoint } from './ollama-url'
import { ProviderHttpError } from './provider-errors'
import { safeFetch } from './safe-fetch'

export const OLLAMA_ERROR_DETAIL_LIMIT = 180
export const OLLAMA_SHOW_CONCURRENCY = 4
export const OLLAMA_NUM_CTX_MIN = 4096
export const OLLAMA_NUM_CTX_CAP = 32768
export const OLLAMA_AUTO_NUM_CTX_CAP = 32768
export const OLLAMA_NUM_CTX_STEPS = [4096, 8192, 16384, 32768, 65536, 131072] as const
export const OLLAMA_CONTEXT_BASELINE = 32768
export const OLLAMA_INPUT_BUDGET_BASELINE = 20000
export const OLLAMA_OUTPUT_RESERVE_TOKENS = OLLAMA_CONTEXT_BASELINE - OLLAMA_INPUT_BUDGET_BASELINE
export const OLLAMA_KOREAN_TOKENS_PER_CHAR = 0.8
export const OLLAMA_ASCII_TOKENS_PER_CHAR = 0.35
export const OLLAMA_DIGIT_SYMBOL_TOKENS_PER_CHAR = 1
export const OLLAMA_RETRY_REFERENCE_RATIO = 0.5

const autoNumCtxByModel = new Map<string, number>()

export interface OllamaTagModel {
  name: string
  model?: string
  capabilities?: string[]
}

export interface OllamaShowInfo {
  capabilities?: string[]
  contextLength?: number
}

export interface OllamaChatMessage {
  role: string
  content: string
}

export function clipOllamaErrorDetail(detail: string, limit = OLLAMA_ERROR_DETAIL_LIMIT): string {
  const compact = detail.replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) return compact
  return `${compact.slice(0, Math.max(0, limit - 1))}…`
}

export function extractOllamaErrorDetail(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return typeof payload === 'string' ? payload : ''
  const error = (payload as { error?: unknown }).error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return ''
}

export async function readOllamaErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text()
    if (!text.trim()) return ''
    try {
      return extractOllamaErrorDetail(JSON.parse(text) as unknown) || text
    } catch {
      return text
    }
  } catch {
    return ''
  }
}

export function koreanOllamaFailure(status: number, detail: string): string {
  const clipped = clipOllamaErrorDetail(detail)
  const lower = clipped.toLowerCase()
  if (/does not support chat/.test(lower)) {
    return '선택한 Ollama 모델은 채팅을 지원하지 않습니다. 대화형 모델을 선택해 주세요.'
  }
  if (/model is required/.test(lower) || /모델 이름이 비어/.test(clipped)) {
    return 'Ollama 모델 이름이 비어 있습니다. 채팅 가능한 모델을 선택해 주세요.'
  }
  if (/invalid model name/.test(lower)) {
    return 'Ollama 모델 이름이 올바르지 않습니다. 앞뒤 공백 없이 정확한 모델 이름을 입력해 주세요.'
  }
  if (/not found/.test(lower) || status === 404) {
    return clipped
      ? `Ollama 모델을 서버에서 찾을 수 없습니다. 모델이 설치되어 있는지 확인해 주세요. (${clipped})`
      : 'Ollama 모델을 서버에서 찾을 수 없습니다. 모델이 설치되어 있는지 확인해 주세요.'
  }
  if (/does not support tools/.test(lower)) {
    return '선택한 Ollama 모델은 도구 호출을 지원하지 않습니다.'
  }
  if (isOllamaContextOverflowError(clipped)) {
    return '입력이 모델 컨텍스트 길이를 넘었습니다. 참고 자료나 대화 기록을 줄인 뒤 다시 시도해 주세요.'
  }
  if (status === 400) {
    return clipped ? `Ollama 요청이 실패했습니다 (400). ${clipped}` : 'Ollama 요청이 실패했습니다 (400).'
  }
  if (status >= 500) {
    return clipped
      ? `Ollama 서버 오류가 발생했습니다 (${status}). ${clipped}`
      : `Ollama 서버 오류가 발생했습니다 (${status}). 잠시 후 다시 시도해 주세요.`
  }
  return clipped ? `Ollama 요청이 실패했습니다 (${status}). ${clipped}` : `Ollama 요청이 실패했습니다 (${status}).`
}

export function koreanOllamaStreamError(detail: string): string {
  const clipped = clipOllamaErrorDetail(detail)
  if (!clipped) return 'Ollama 스트리밍 중 오류가 발생했습니다.'
  const mapped = koreanOllamaFailure(400, clipped)
  if (mapped !== `Ollama 요청이 실패했습니다 (400). ${clipped}` && mapped !== 'Ollama 요청이 실패했습니다 (400).') {
    return mapped
  }
  return `Ollama 스트리밍 중 오류가 발생했습니다. ${clipped}`
}

export function isOllamaToolsUnsupportedError(detail: string): boolean {
  return /does not support tools/i.test(detail)
}

export function isOllamaContextOverflowError(detail: string): boolean {
  return /prompt is longer than the context|exceeds the available context|input length exceeds the context|longer than the context length/i.test(
    detail
  )
}

export function normalizeOllamaModelName(raw: string | undefined | null): string {
  return (raw ?? '').trim()
}

export function canonicalOllamaModelName(name: string): string {
  const trimmed = normalizeOllamaModelName(name)
  return trimmed.toLowerCase().endsWith(':latest') ? trimmed.slice(0, -':latest'.length) : trimmed
}

export function ollamaModelsMatch(left: string, right: string): boolean {
  const a = canonicalOllamaModelName(left)
  const b = canonicalOllamaModelName(right)
  return Boolean(a) && a === b
}

export function capabilitiesKnown(capabilities: unknown): capabilities is string[] {
  return Array.isArray(capabilities)
}

export function modelSupportsChat(capabilities: string[] | undefined): boolean | undefined {
  if (!capabilitiesKnown(capabilities)) return undefined
  return capabilities.includes('completion')
}

export function modelSupportsTools(capabilities: string[] | undefined): boolean | undefined {
  if (!capabilitiesKnown(capabilities)) return undefined
  return capabilities.includes('tools')
}

export function parseOllamaContextLength(modelInfo: unknown): number | undefined {
  if (!modelInfo || typeof modelInfo !== 'object') return undefined
  let max = 0
  for (const [key, value] of Object.entries(modelInfo as Record<string, unknown>)) {
    if (!key.endsWith('context_length') && key !== 'context_length') continue
    const n = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(n) && n > max) max = n
  }
  return max > 0 ? max : undefined
}

function isAsciiLetterOrSpace(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  )
}

export function estimateOllamaTokens(text: string): number {
  if (!text) return 0
  let wide = 0
  let lettersOrSpace = 0
  let digitsOrSymbols = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code > 0x7f) wide += 1
    else if (isAsciiLetterOrSpace(code)) lettersOrSpace += 1
    else digitsOrSymbols += 1
  }
  return Math.max(1, Math.ceil((wide * 16 + lettersOrSpace * 7 + digitsOrSymbols * 20) / 20))
}

export function ollamaInputBudgetTokens(numCtx: number): number {
  const ctx = Math.max(1, numCtx)
  return Math.max(512, Math.floor((ctx * OLLAMA_INPUT_BUDGET_BASELINE) / OLLAMA_CONTEXT_BASELINE))
}

export function estimateOllamaInputTokens(messages: OllamaChatMessage[], toolsJson = ''): number {
  let total = 16
  for (const message of messages) {
    total += 8 + estimateOllamaTokens(message.role) + estimateOllamaTokens(message.content)
  }
  if (toolsJson) total += estimateOllamaTokens(toolsJson)
  return total
}

export function snapOllamaNumCtx(needed: number, cap: number): number {
  const limit = Math.max(1, Math.floor(cap))
  const target = Math.max(Math.ceil(needed), Math.min(OLLAMA_NUM_CTX_MIN, limit))
  let lastStep = 0
  for (const step of OLLAMA_NUM_CTX_STEPS) {
    if (step > limit) break
    lastStep = step
    if (step >= target) return step
  }
  return Math.min(limit, Math.max(lastStep, target, Math.min(OLLAMA_NUM_CTX_MIN, limit)))
}

export function rememberOllamaAutoNumCtx(model: string, numCtx: number): void {
  const key = canonicalOllamaModelName(model)
  if (!key || !(numCtx > 0)) return
  const previous = autoNumCtxByModel.get(key) ?? 0
  if (numCtx > previous) autoNumCtxByModel.set(key, numCtx)
}

export function rememberedOllamaAutoNumCtx(model: string): number {
  return autoNumCtxByModel.get(canonicalOllamaModelName(model)) ?? 0
}

export function resetOllamaAutoNumCtxMemory(): void {
  autoNumCtxByModel.clear()
}

export function chooseOllamaNumCtx(
  inputTokens: number,
  modelMaxContext?: number,
  loadedContext?: number,
  options?: { inputLimit?: OllamaInputLimit; rememberedNumCtx?: number }
): number {
  const modelCap = modelMaxContext && modelMaxContext > 0 ? modelMaxContext : undefined
  const loaded = loadedContext && loadedContext > 0 ? loadedContext : 0
  const inputLimit = options?.inputLimit ?? 'auto'

  if (inputLimit !== 'auto') {
    const selected = modelCap ? Math.min(inputLimit, modelCap) : inputLimit
    return Math.max(1, selected)
  }

  const needed = Math.ceil((Math.max(0, inputTokens) * OLLAMA_CONTEXT_BASELINE) / OLLAMA_INPUT_BUDGET_BASELINE)
  const autoCap = modelCap ? Math.min(OLLAMA_AUTO_NUM_CTX_CAP, modelCap) : OLLAMA_AUTO_NUM_CTX_CAP
  let fitted = snapOllamaNumCtx(needed, autoCap)
  const remembered = options?.rememberedNumCtx && options.rememberedNumCtx > 0 ? options.rememberedNumCtx : 0
  if (remembered > fitted) fitted = Math.max(fitted, snapOllamaNumCtx(remembered, autoCap))
  if (loaded > fitted) return modelCap ? Math.min(loaded, modelCap) : loaded
  return fitted
}

export function ollamaPatchTools() {
  return PATCH_TOOLS.map((tool) => ({ type: 'function' as const, function: tool }))
}

export function parseOllamaToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return {}
}

export function normalizeOllamaMessages(messages: OllamaChatMessage[]): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  return messages
    .map((message) => ({
      role: message.role,
      content: typeof message.content === 'string' ? message.content : String(message.content ?? '')
    }))
    .filter((message): message is { role: 'system' | 'user' | 'assistant'; content: string } =>
      message.role === 'system' || message.role === 'user' || message.role === 'assistant'
    )
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let next = 0
  const workerCount = Math.max(1, Math.min(limit, items.length))
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < items.length) {
        if (signal?.aborted) {
          const error = new Error('Aborted')
          error.name = 'AbortError'
          throw error
        }
        const index = next++
        results[index] = await mapper(items[index] as T, index)
      }
    })
  )
  return results
}

export async function fetchOllamaTags(baseUrl: string, signal?: AbortSignal): Promise<OllamaTagModel[]> {
  const response = await safeFetch(ollamaEndpoint(baseUrl, '/api/tags'), { signal })
  if (!response.ok) {
    const detail = await readOllamaErrorDetail(response)
    throw new ProviderHttpError(response.status, 'ollama', koreanOllamaFailure(response.status, detail))
  }
  const json = (await response.json()) as { models?: OllamaTagModel[] }
  return json.models ?? []
}

export async function fetchOllamaLoadedContext(baseUrl: string, model: string, signal?: AbortSignal): Promise<number | undefined> {
  try {
    const response = await safeFetch(ollamaEndpoint(baseUrl, '/api/ps'), { signal })
    if (!response.ok) return undefined
    const json = (await response.json()) as { models?: Array<{ name?: string; model?: string; context_length?: number }> }
    const found = (json.models ?? []).find(
      (item) => ollamaModelsMatch(item.name ?? '', model) || ollamaModelsMatch(item.model ?? '', model)
    )
    const ctx = found?.context_length
    return typeof ctx === 'number' && ctx > 0 ? ctx : undefined
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    return undefined
  }
}

export async function fetchOllamaShow(baseUrl: string, model: string, signal?: AbortSignal): Promise<OllamaShowInfo | null> {
  try {
    const response = await safeFetch(ollamaEndpoint(baseUrl, '/api/show'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ model })
    })
    if (!response.ok) return null
    const json = (await response.json()) as { capabilities?: unknown; model_info?: unknown }
    return {
      capabilities: capabilitiesKnown(json.capabilities) ? json.capabilities.map(String) : undefined,
      contextLength: parseOllamaContextLength(json.model_info)
    }
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    return null
  }
}

export async function resolveOllamaModelCapabilities(
  baseUrl: string,
  model: OllamaTagModel,
  signal?: AbortSignal
): Promise<string[] | undefined> {
  if (capabilitiesKnown(model.capabilities)) return model.capabilities.map(String)
  const shown = await fetchOllamaShow(baseUrl, model.name || model.model || '', signal)
  return shown?.capabilities
}

export async function listChatCapableOllamaModels(baseUrl: string, signal?: AbortSignal): Promise<string[]> {
  const models = await fetchOllamaTags(baseUrl, signal)
  const resolved = await mapWithConcurrency(
    models,
    OLLAMA_SHOW_CONCURRENCY,
    async (model) => {
      const capabilities = await resolveOllamaModelCapabilities(baseUrl, model, signal)
      return { name: model.name, capabilities }
    },
    signal
  )
  return resolved
    .filter((model) => {
      const chat = modelSupportsChat(model.capabilities)
      return chat !== false
    })
    .map((model) => model.name)
    .filter(Boolean)
}

export function findOllamaTagModel(models: OllamaTagModel[], selected: string): OllamaTagModel | undefined {
  return models.find((model) => ollamaModelsMatch(model.name, selected) || ollamaModelsMatch(model.model ?? '', selected))
}

export async function assertOllamaChatModel(baseUrl: string, selectedModel: string, signal?: AbortSignal): Promise<void> {
  const model = normalizeOllamaModelName(selectedModel)
  if (!model) throw new Error('Ollama 모델 이름이 비어 있습니다. 채팅 가능한 모델을 선택해 주세요.')
  const models = await fetchOllamaTags(baseUrl, signal)
  const found = findOllamaTagModel(models, model)
  if (!found) {
    throw new Error(`선택한 Ollama 모델 '${model}'이 서버에 없습니다. 모델이 설치되어 있는지 확인해 주세요.`)
  }
  const capabilities = await resolveOllamaModelCapabilities(baseUrl, found, signal)
  if (modelSupportsChat(capabilities) === false) {
    throw new Error('선택한 Ollama 모델은 채팅을 지원하지 않습니다. 대화형 모델을 선택해 주세요.')
  }
}

import type { AiProviderId, AiSettings } from '../types'
import { PATCH_TOOLS } from './prompt'
import { STREAM_IDLE_TIMEOUT_MS, createIdleTimeoutController, createTimeoutController } from './abort'
import { normalizeOpenAiCompatBaseUrl } from './http-url'
import { validateOllamaBaseUrl } from './ollama-url'
import { ProviderHttpError, toKoreanProviderError } from './provider-errors'
import { safeFetch } from './safe-fetch'
import { streamChatGptResponses } from './chatgpt-responses'
import { OPENROUTER_API_BASE, OPENROUTER_ORIGIN } from './openrouter-constants'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface StreamChunk {
  type: 'text' | 'tool' | 'done' | 'error'
  text?: string
  toolName?: string
  toolArgs?: Record<string, unknown>
  error?: string
}

export interface ProviderKeys {
  openai?: string
  anthropic?: string
  xai?: string
  gemini?: string
  custom?: string
  openrouter?: string
}

export interface StreamChatOptions {
  signal?: AbortSignal
  timeoutMs?: number
  chatgptAccessToken?: string
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

async function* iterateSse(response: Response, signal?: AbortSignal, onChunk?: () => void): AsyncGenerator<string> {
  if (!response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const onAbort = () => {
    void reader.cancel().catch(() => undefined)
  }
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined)
      throw abortError()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    while (true) {
      if (signal?.aborted) throw abortError()
      const { done, value } = await reader.read()
      if (signal?.aborted) throw abortError()
      if (done) break
      onChunk?.()
      buf += decoder.decode(value, { stream: true })
      const parts = buf.split('\n')
      buf = parts.pop() ?? ''
      for (const line of parts) {
        const trimmed = line.trim()
        if (trimmed.startsWith('data:')) yield trimmed.slice(5).trim()
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // reader may already be cancelled
    }
  }
}

async function* iterateNdjson(response: Response, signal?: AbortSignal, onChunk?: () => void): AsyncGenerator<string> {
  if (!response.body) throw new Error('Ollama 응답 본문이 없습니다.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const onAbort = () => {
    void reader.cancel().catch(() => undefined)
  }
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined)
      throw abortError()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    while (true) {
      if (signal?.aborted) throw abortError()
      const { done, value } = await reader.read()
      if (signal?.aborted) throw abortError()
      if (done) break
      onChunk?.()
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.trim()) yield line
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      reader.releaseLock()
    } catch {
      // reader may already be cancelled
    }
  }
}

function throwIfHttpError(response: Response, provider: AiProviderId): void {
  if (!response.ok) throw new ProviderHttpError(response.status, provider)
}

export async function* streamChat(
  settings: AiSettings,
  keys: ProviderKeys,
  messages: ChatMessage[],
  options?: StreamChatOptions
): AsyncGenerator<StreamChunk> {
  const timeout = createIdleTimeoutController(options?.timeoutMs ?? STREAM_IDLE_TIMEOUT_MS, options?.signal)
  try {
    if (settings.provider === 'ollama') {
      yield* streamOllama(settings, messages, timeout.signal, timeout.reset)
      return
    }
    if (settings.provider === 'anthropic') {
      yield* streamAnthropic(settings, keys.anthropic ?? '', messages, timeout.signal, timeout.reset)
      return
    }
    if (settings.provider === 'gemini') {
      yield* streamGemini(settings, keys.gemini ?? '', messages, timeout.signal, timeout.reset)
      return
    }
    if (settings.provider === 'openai-compat') {
      const base = normalizeOpenAiCompatBaseUrl(settings.customBaseUrl)
      yield* streamOpenAiCompat(base, keys.custom ?? '', settings.customModel, messages, timeout.signal, 'openai-compat', false, timeout.reset)
      return
    }
    if (settings.provider === 'chatgpt') {
      yield* streamChatGptResponses(options?.chatgptAccessToken ?? '', settings.chatgptModel, messages, timeout.signal, timeout.reset)
      return
    }
    if (settings.provider === 'openrouter') {
      if (new URL(OPENROUTER_API_BASE).origin !== OPENROUTER_ORIGIN) {
        throw new Error('OpenRouter origin이 https://openrouter.ai 이 아닙니다.')
      }
      yield* streamOpenAiCompat(OPENROUTER_API_BASE, keys.openrouter ?? '', settings.openrouterModel, messages, timeout.signal, 'openrouter', true, timeout.reset)
      return
    }
    const key = settings.provider === 'xai' ? keys.xai : keys.openai
    const base = settings.provider === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1'
    const model = settings.provider === 'xai' ? settings.xaiModel : settings.openaiModel
    yield* streamOpenAiCompat(base, key ?? '', model, messages, timeout.signal, settings.provider, true, timeout.reset)
  } catch (error) {
    yield {
      type: 'error',
      error: toKoreanProviderError(error, settings.provider, {
        timedOut: timeout.timedOut(),
        cancelled: Boolean(options?.signal?.aborted) && !timeout.timedOut()
      })
    }
  } finally {
    timeout.cleanup()
  }
}

async function* streamOpenAiCompat(
  base: string,
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  provider: AiProviderId,
  requireApiKey: boolean,
  onChunk?: () => void
): AsyncGenerator<StreamChunk> {
  if (requireApiKey && !apiKey) throw new Error('API 키가 설정되지 않았습니다.')
  if (!model.trim()) throw new Error('모델 이름이 설정되지 않았습니다.')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const response = await safeFetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      stream: true,
      messages,
      tools: PATCH_TOOLS.map((t) => ({ type: 'function', function: t }))
    })
  })
  onChunk?.()
  throwIfHttpError(response, provider)
  const assembler = createOpenAiToolCallAssembler()
  for await (const data of iterateSse(response, signal, onChunk)) {
    if (data === '[DONE]') break
    const json = JSON.parse(data) as {
      choices?: Array<{
        delta?: { content?: string; tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }> }
        finish_reason?: string | null
      }>
    }
    const delta = json.choices?.[0]?.delta
    if (delta?.content) yield { type: 'text', text: delta.content }
    assembler.push(delta?.tool_calls ?? [])
  }
  for (const tool of assembler.finish()) {
    yield { type: 'tool', toolName: tool.name, toolArgs: tool.args }
  }
  yield { type: 'done' }
}

export interface AssembledToolCall {
  name: string
  args: Record<string, unknown>
}

export function createOpenAiToolCallAssembler() {
  const buffers = new Map<number, { name: string; args: string }>()
  return {
    push(calls: Array<{ index?: number; function?: { name?: string; arguments?: string } }>) {
      for (const call of calls) {
        const index = call.index ?? 0
        const current = buffers.get(index) ?? { name: '', args: '' }
        if (call.function?.name) current.name = call.function.name
        if (call.function?.arguments) current.args += call.function.arguments
        buffers.set(index, current)
      }
    },
    finish(): AssembledToolCall[] {
      return [...buffers.entries()]
        .sort((a, b) => a[0] - b[0])
        .filter(([, value]) => value.name)
        .map(([, value]) => ({ name: value.name, args: safeJson(value.args || '{}') }))
    }
  }
}

export interface AnthropicSseEvent {
  type?: string
  index?: number
  content_block?: { type?: string; name?: string; id?: string }
  delta?: { type?: string; text?: string; partial_json?: string }
}

export function createAnthropicToolUseAssembler() {
  const buffers = new Map<number, { name: string; args: string }>()
  return {
    push(event: AnthropicSseEvent): AssembledToolCall | null {
      const index = event.index ?? 0
      if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        buffers.set(index, { name: event.content_block.name ?? '', args: '' })
        return null
      }
      if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
        const current = buffers.get(index) ?? { name: '', args: '' }
        current.args += event.delta.partial_json ?? ''
        buffers.set(index, current)
        return null
      }
      if (event.type === 'content_block_stop') {
        const current = buffers.get(index)
        if (!current?.name) return null
        buffers.delete(index)
        return { name: current.name, args: safeJson(current.args || '{}') }
      }
      return null
    },
    finish(): AssembledToolCall[] {
      return [...buffers.entries()]
        .sort((a, b) => a[0] - b[0])
        .filter(([, value]) => value.name)
        .map(([, value]) => ({ name: value.name, args: safeJson(value.args || '{}') }))
    }
  }
}

async function* streamAnthropic(
  settings: AiSettings,
  apiKey: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onChunk?: () => void
): AsyncGenerator<StreamChunk> {
  if (!apiKey) throw new Error('Anthropic API 키가 설정되지 않았습니다.')
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n')
  const rest = messages.filter((m) => m.role !== 'system')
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
      max_tokens: 4096,
      stream: true,
      system,
      messages: rest,
      tools: PATCH_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
    })
  })
  onChunk?.()
  throwIfHttpError(response, 'anthropic')
  const assembler = createAnthropicToolUseAssembler()
  for await (const data of iterateSse(response, signal, onChunk)) {
    if (!data) continue
    const json = JSON.parse(data) as AnthropicSseEvent
    if (json.delta?.text) yield { type: 'text', text: json.delta.text }
    const tool = assembler.push(json)
    if (tool) yield { type: 'tool', toolName: tool.name, toolArgs: tool.args }
  }
  for (const tool of assembler.finish()) {
    yield { type: 'tool', toolName: tool.name, toolArgs: tool.args }
  }
  yield { type: 'done' }
}

async function* streamGemini(
  settings: AiSettings,
  apiKey: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onChunk?: () => void
): AsyncGenerator<StreamChunk> {
  if (!apiKey) throw new Error('Gemini API 키가 설정되지 않았습니다.')
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${settings.geminiModel}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`
  const response = await safeFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      contents: messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      systemInstruction: { parts: [{ text: messages.find((m) => m.role === 'system')?.content ?? '' }] },
      tools: [{ functionDeclarations: PATCH_TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
    })
  })
  onChunk?.()
  throwIfHttpError(response, 'gemini')
  for await (const data of iterateSse(response, signal, onChunk)) {
    if (!data) continue
    const json = JSON.parse(data) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }> } }>
    }
    for (const part of json.candidates?.[0]?.content?.parts ?? []) {
      if (part.text) yield { type: 'text', text: part.text }
      if (part.functionCall?.name) {
        yield { type: 'tool', toolName: part.functionCall.name, toolArgs: part.functionCall.args ?? {} }
      }
    }
  }
  yield { type: 'done' }
}

export function geminiToolsPayload() {
  return [{ functionDeclarations: PATCH_TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }]
}

async function* streamOllama(
  settings: AiSettings,
  messages: ChatMessage[],
  signal: AbortSignal,
  onChunk?: () => void
): AsyncGenerator<StreamChunk> {
  const base = validateOllamaBaseUrl(settings.ollamaBaseUrl)
  const response = await safeFetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: settings.ollamaModel,
      stream: true,
      messages
    })
  })
  onChunk?.()
  throwIfHttpError(response, 'ollama')
  for await (const line of iterateNdjson(response, signal, onChunk)) {
    const json = JSON.parse(line) as { message?: { content?: string }; done?: boolean }
    if (json.message?.content) yield { type: 'text', text: json.message.content }
  }
  yield { type: 'done' }
}

export async function listOllamaModels(baseUrl: string, signal?: AbortSignal): Promise<string[]> {
  const base = validateOllamaBaseUrl(baseUrl)
  const timeout = createTimeoutController(15_000, signal)
  try {
    const response = await safeFetch(`${base}/api/tags`, { signal: timeout.signal })
    if (!response.ok) throw new ProviderHttpError(response.status, 'ollama')
    const json = (await response.json()) as { models?: Array<{ name: string }> }
    return (json.models ?? []).map((m) => m.name)
  } catch (error) {
    throw new Error(toKoreanProviderError(error, 'ollama', { timedOut: timeout.timedOut() }))
  } finally {
    timeout.cleanup()
  }
}

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function extractPatchOpsFromText(text: string): Array<Record<string, unknown>> {
  const fenced = /```json\s*([\s\S]*?)```/i.exec(text)
  const raw = fenced?.[1] ?? text
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { ops?: unknown }).ops)) {
      return (parsed as { ops: Array<Record<string, unknown>> }).ops
    }
  } catch {
    return []
  }
  return []
}

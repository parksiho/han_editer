import type { ChatMessage, StreamChunk } from './providers'
import { PATCH_TOOLS } from './prompt'
import { CHATGPT_MODELS_URL, CHATGPT_RESPONSES_URL } from './chatgpt-constants'
import { ProviderHttpError } from './provider-errors'
import { redactSecrets } from './chatgpt-redact'
import { safeFetch } from './safe-fetch'

export interface ChatGptModelChoice {
  slug: string
  displayName: string
}

interface ResponsesSseEvent {
  type?: string
  delta?: string
  name?: string
  arguments?: string
  item?: { type?: string; name?: string; arguments?: string }
  response?: { error?: { code?: string; message?: string; param?: string } }
  error?: { code?: string; message?: string }
  code?: string
}

const UNSUPPORTED_RESPONSE_FIELDS = [
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  'previous_response_id'
] as const

export function chatgptPatchTools() {
  return PATCH_TOOLS.map((tool) => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters
  }))
}

export function buildChatGptResponsesBody(model: string, messages: ChatMessage[]): Record<string, unknown> {
  const instructions = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n')
  const input: Array<Record<string, unknown>> = [
    {
      type: 'additional_tools',
      role: 'developer',
      tools: chatgptPatchTools()
    }
  ]
  for (const message of messages) {
    if (message.role === 'system') continue
    input.push({ role: message.role, content: message.content })
  }
  const body: Record<string, unknown> = {
    model,
    input,
    store: false,
    stream: true
  }
  if (instructions.trim()) body.instructions = instructions
  for (const field of UNSUPPORTED_RESPONSE_FIELDS) {
    if (field in body) delete body[field]
  }
  return body
}

export function parseChatGptModels(json: unknown): ChatGptModelChoice[] {
  const models = (json as { models?: Array<{ slug?: string; display_name?: string; visibility?: string }> }).models ?? []
  return models
    .filter((model) => model.visibility === 'list' && model.slug)
    .map((model) => ({ slug: model.slug as string, displayName: model.display_name || (model.slug as string) }))
}

export async function listChatGptModels(accessToken: string, signal?: AbortSignal, fetchImpl: typeof fetch = safeFetch as typeof fetch): Promise<ChatGptModelChoice[]> {
  const response = await fetchImpl(CHATGPT_MODELS_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal
  })
  if (!response.ok) throw await chatgptHttpError(response)
  return parseChatGptModels(await response.json())
}

export async function* iterateChatGptSse(response: Response, signal?: AbortSignal, onChunk?: () => void): AsyncGenerator<ResponsesSseEvent> {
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
      const error = new Error('Aborted')
      error.name = 'AbortError'
      throw error
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    while (true) {
      if (signal?.aborted) {
        const error = new Error('Aborted')
        error.name = 'AbortError'
        throw error
      }
      const { done, value } = await reader.read()
      if (done) break
      onChunk?.()
      buf += decoder.decode(value, { stream: true })
      const parts = buf.split('\n')
      buf = parts.pop() ?? ''
      for (const line of parts) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === '[DONE]') continue
        yield JSON.parse(data) as ResponsesSseEvent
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

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function chatgptErrorMessage(code: string | undefined, status?: number, fallback?: string): string {
  if (code === 'subscription_sharing_usage_limit_exceeded') {
    return 'ChatGPT 사용량 한도에 도달했습니다. ChatGPT 설정 → Usage에서 한도를 확인해 주세요.'
  }
  if (code === 'subscription_sharing_user_not_eligible') {
    return '선택한 ChatGPT 계정, 워크스페이스 또는 정책에서 플랜 사용을 할 수 없습니다.'
  }
  if (code === 'subscription_sharing_usage_unavailable' || code === 'subscription_sharing_user_unavailable') {
    return 'ChatGPT 사용량 정보를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  }
  if (code === 'subscription_sharing_unsupported_capability') {
    return '이 ChatGPT 플랜 경로에서 지원하지 않는 요청입니다. 입력, 도구, 모델 설정을 확인해 주세요.'
  }
  if (code === 'subscription_sharing_route_not_supported') {
    return '지원되지 않는 ChatGPT 요청 경로입니다.'
  }
  if (code === 'subscription_sharing_invalid_user') {
    return 'ChatGPT 구독 컨텍스트를 확인하지 못했습니다. 다시 로그인해 주세요.'
  }
  if (code === 'chatpass_v2_scope_not_authorized' || code === 'chatpass_v2_invalid_authorization_context') {
    return 'ChatGPT 권한 컨텍스트가 이 작업을 허용하지 않습니다.'
  }
  if (status === 401) return 'ChatGPT 인증 또는 플랜 사용 권한이 확인되지 않았습니다. 계정과 허용된 권한을 확인해 주세요.'
  if (status === 403) return '정책 또는 권한 확인으로 ChatGPT 요청이 거부되었습니다.'
  if (status === 429) return 'ChatGPT 사용량 한도에 도달했습니다. ChatGPT 설정 → Usage에서 한도를 확인해 주세요.'
  if (status === 503) return 'ChatGPT 직접 연결을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  return fallback ? redactSecrets(fallback) : 'ChatGPT 요청이 실패했습니다.'
}

async function chatgptHttpError(response: Response): Promise<Error> {
  let code: string | undefined
  let detail: string | undefined
  try {
    const json = (await response.json()) as { error?: { code?: string; message?: string }; detail?: string }
    code = json.error?.code
    detail = json.error?.message ?? json.detail
  } catch {
    detail = undefined
  }
  return new ProviderHttpError(response.status, 'chatgpt', chatgptErrorMessage(code, response.status, detail))
}

export async function* streamChatGptResponses(
  accessToken: string,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onChunk?: () => void,
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): AsyncGenerator<StreamChunk> {
  if (!accessToken) throw new Error('ChatGPT 계정으로 로그인해 주세요.')
  if (!model.trim()) throw new Error('모델 이름이 설정되지 않았습니다.')
  const body = buildChatGptResponsesBody(model, messages)
  const response = await fetchImpl(CHATGPT_RESPONSES_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    signal,
    body: JSON.stringify(body)
  })
  onChunk?.()
  if (!response.ok) throw await chatgptHttpError(response)

  const pendingTools = new Map<string, { name: string; args: string }>()
  let completed = false
  for await (const event of iterateChatGptSse(response, signal, onChunk)) {
    if (event.type === 'response.output_text.delta' && event.delta) {
      yield { type: 'text', text: event.delta }
    }
    if (event.type === 'response.output_item.done' && event.item?.type === 'function_call' && event.item.name) {
      yield { type: 'tool', toolName: event.item.name, toolArgs: safeJson(event.item.arguments || '{}') }
    }
    if (event.type === 'response.function_call_arguments.done' && event.name) {
      pendingTools.set(event.name, { name: event.name, args: event.arguments ?? '' })
    }
    if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error') {
      const code = event.response?.error?.code ?? event.error?.code ?? event.code
      throw new Error(chatgptErrorMessage(code, undefined, event.response?.error?.message ?? event.error?.message))
    }
    if (event.type === 'response.completed') completed = true
  }
  if (!completed) throw new Error('ChatGPT 응답 스트림이 완료되기 전에 종료되었습니다.')
  yield { type: 'done' }
}

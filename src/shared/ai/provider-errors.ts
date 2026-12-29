import type { AiProviderId } from '../types'
import { HttpUrlError } from './http-url'
import { OllamaUrlError } from './ollama-url'
import { isAbortError } from './abort'
import { RedirectBlockedError } from './safe-fetch'

export class ProviderHttpError extends Error {
  readonly status: number
  readonly provider: AiProviderId

  constructor(status: number, provider: AiProviderId, message?: string) {
    super(message ?? koreanHttpError(status, provider))
    this.name = 'ProviderHttpError'
    this.status = status
    this.provider = provider
  }
}

export function koreanHttpError(status: number, provider: AiProviderId): string {
  if (provider === 'chatgpt') {
    if (status === 401) return 'ChatGPT 인증 또는 플랜 사용 권한이 확인되지 않았습니다. 계정과 허용된 권한을 확인해 주세요.'
    if (status === 403) return '정책 또는 권한 확인으로 ChatGPT 요청이 거부되었습니다.'
    if (status === 429) return 'ChatGPT 사용량 한도에 도달했습니다. ChatGPT 설정 → Usage에서 한도를 확인해 주세요.'
    if (status === 503) return 'ChatGPT 직접 연결을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  }
  if (provider === 'openrouter') {
    if (status === 401) return 'OpenRouter 인증에 실패했습니다. 다시 로그인해 주세요.'
    if (status === 403) return 'OpenRouter 요청이 거부되었습니다. 계정 권한과 키 상태를 확인해 주세요.'
    if (status === 429) return 'OpenRouter 요청 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.'
  }
  if (status === 401) return 'API 키가 올바르지 않거나 인증에 실패했습니다 (401). 키를 다시 확인해 주세요.'
  if (status === 403) return '이 API 키로는 해당 모델이나 엔드포인트에 접근할 권한이 없습니다 (403).'
  if (status === 404) return '모델 또는 엔드포인트를 찾을 수 없습니다 (404). 주소와 모델 이름을 확인해 주세요.'
  if (status === 429) return '요청 한도를 초과했습니다 (429). 잠시 후 다시 시도해 주세요.'
  if (status >= 500) return `제공자 서버 오류가 발생했습니다 (${status}). 잠시 후 다시 시도해 주세요.`
  return `제공자 요청이 실패했습니다 (${status}).`
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const direct = (error as { code?: string }).code
  if (direct) return direct
  const cause = (error as { cause?: { code?: string } }).cause
  return cause?.code ?? ''
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.message} ${error.cause instanceof Error ? error.cause.message : ''}`
  return String(error)
}

export function toKoreanProviderError(
  error: unknown,
  provider: AiProviderId,
  options?: { timedOut?: boolean; cancelled?: boolean }
): string {
  if (options?.timedOut) return '요청 시간이 초과되었습니다. 네트워크 상태와 제공자 응답을 확인한 뒤 다시 시도해 주세요.'
  if (options?.cancelled) return '요청이 취소되었습니다.'
  if (error instanceof ProviderHttpError) return error.message
  if (error instanceof OllamaUrlError || error instanceof HttpUrlError || error instanceof RedirectBlockedError) return error.message
  if (error instanceof Error && /API 키|ChatGPT|OpenRouter/.test(error.message)) return error.message

  const code = errorCode(error)
  const text = errorText(error).toLowerCase()
  const refused = code === 'ECONNREFUSED' || text.includes('econnrefused') || text.includes('connection refused')
  if (refused && provider === 'ollama') {
    return 'Ollama 서버가 실행 중이 아니거나 연결이 거부되었습니다. Ollama를 시작한 뒤 주소와 포트를 확인해 주세요.'
  }
  if (refused) return '서버에 연결할 수 없습니다. 주소와 포트, 서버 실행 여부를 확인해 주세요.'
  if (code === 'ENOTFOUND' || text.includes('enotfound') || text.includes('getaddrinfo')) {
    return '호스트를 찾을 수 없습니다. Base URL의 주소를 확인해 주세요.'
  }
  if (isAbortError(error)) {
    return options?.timedOut
      ? '요청 시간이 초과되었습니다. 네트워크 상태와 제공자 응답을 확인한 뒤 다시 시도해 주세요.'
      : '요청이 취소되었거나 연결이 중단되었습니다.'
  }
  if (code === 'ECONNRESET' || code === 'ETIMEDOUT' || text.includes('network') || text.includes('fetch failed') || text.includes('failed to fetch')) {
    if (code === 'ETIMEDOUT' || text.includes('etimedout')) {
      return '요청 시간이 초과되었습니다. 네트워크 상태와 제공자 응답을 확인한 뒤 다시 시도해 주세요.'
    }
    return '네트워크 오류로 연결이 끊어졌습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.'
  }
  if (error instanceof Error && error.message) return error.message
  return '알 수 없는 오류가 발생했습니다.'
}

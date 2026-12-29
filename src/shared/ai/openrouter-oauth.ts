import { createHash, randomBytes } from 'node:crypto'
import {
  OPENROUTER_API_BASE,
  OPENROUTER_AUTH_URL,
  OPENROUTER_KEYS_URL,
  OPENROUTER_ORIGIN
} from './openrouter-constants'
import { redactOpenRouterSecrets } from './openrouter-redact'
import { safeFetch } from './safe-fetch'
import { timingSafeEqualText } from './chatgpt-pkce'

export interface OpenRouterPkcePair {
  verifier: string
  challenge: string
}

export class OpenRouterOAuthError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(redactOpenRouterSecrets(message))
    this.name = 'OpenRouterOAuthError'
    this.code = code
    this.status = status
  }
}

export function assertOpenRouterUrl(value: string, label = 'OpenRouter URL'): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new OpenRouterOAuthError(`${label}이 올바르지 않습니다.`, 'invalid_url', 400)
  }
  if (parsed.username || parsed.password) {
    throw new OpenRouterOAuthError(`${label}에 자격 증명을 포함할 수 없습니다.`, 'invalid_url', 400)
  }
  if (parsed.origin !== OPENROUTER_ORIGIN) {
    throw new OpenRouterOAuthError(`${label} origin이 ${OPENROUTER_ORIGIN} 이 아닙니다.`, 'invalid_origin', 400)
  }
  return parsed.toString()
}

export function createOpenRouterPkcePair(): OpenRouterPkcePair {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function createOpenRouterCsrfToken(): string {
  return randomBytes(24).toString('base64url')
}

export function buildOpenRouterAuthorizationUrl(input: {
  callbackUrl: string
  codeChallenge: string
  state: string
  keyLabel?: string
}): string {
  const url = new URL(assertOpenRouterUrl(OPENROUTER_AUTH_URL, 'authorization URL'))
  url.searchParams.set('callback_url', input.callbackUrl)
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', input.state)
  if (input.keyLabel) url.searchParams.set('key_label', input.keyLabel)
  return url.toString()
}

export function statesMatch(left: string | undefined, right: string): boolean {
  if (!left) return false
  return timingSafeEqualText(left, right)
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return { detail: redactOpenRouterSecrets(text) }
  }
}

function exchangeError(status: number, body: Record<string, unknown>): OpenRouterOAuthError {
  const nested = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : null
  const message =
    (typeof nested?.message === 'string' && nested.message) ||
    (typeof body.error === 'string' && body.error) ||
    (typeof body.detail === 'string' && body.detail) ||
    (status === 403 ? '인증 코드 또는 code_verifier가 올바르지 않거나 만료되었습니다.' : 'OpenRouter 키 교환에 실패했습니다.')
  const code = typeof nested?.code === 'number' ? `http_${nested.code}` : `http_${status}`
  return new OpenRouterOAuthError(message, code, status)
}

export async function exchangeOpenRouterCode(
  input: { code: string; codeVerifier: string; signal?: AbortSignal },
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): Promise<string> {
  const url = assertOpenRouterUrl(OPENROUTER_KEYS_URL, 'auth/keys')
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    signal: input.signal,
    body: JSON.stringify({
      code: input.code,
      code_verifier: input.codeVerifier,
      code_challenge_method: 'S256'
    })
  })
  const json = await readJson(response)
  if (!response.ok) throw exchangeError(response.status, json)
  const key = typeof json.key === 'string' ? json.key.trim() : ''
  if (!key) throw new OpenRouterOAuthError('OpenRouter가 API 키를 반환하지 않았습니다.', 'missing_key', 502)
  return key
}

export function openRouterApiUrl(path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`
  return assertOpenRouterUrl(`${OPENROUTER_API_BASE}${suffix}`, 'OpenRouter API')
}

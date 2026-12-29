import {
  CHATGPT_DISCOVERY_URL,
  CHATGPT_ISSUER,
  CHATGPT_RESOURCE,
  CHATGPT_TERMINAL_REFRESH_ERRORS,
  CHATGPT_TOKEN_ENDPOINT
} from './chatgpt-constants'
import { parseGrantedScopes } from './chatgpt-pkce'
import { redactSecrets } from './chatgpt-redact'
import { safeFetch } from './safe-fetch'

const CHATGPT_AUTH_ORIGIN = 'https://auth.openai.com'

export function assertOpenAiAuthEndpoint(value: string, label: string): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ChatGptOAuthError(`${label} URL이 올바르지 않습니다.`, 'invalid_discovery', 400)
  }
  if (parsed.username || parsed.password) {
    throw new ChatGptOAuthError(`${label} URL에 자격 증명을 포함할 수 없습니다.`, 'invalid_discovery', 400)
  }
  if (parsed.origin !== CHATGPT_AUTH_ORIGIN) {
    throw new ChatGptOAuthError(`${label} origin이 https://auth.openai.com 이 아닙니다.`, 'invalid_discovery', 400)
  }
  return parsed.toString()
}

export interface OpenIdConfiguration {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  revocation_endpoint?: string
}

export interface TokenResponse {
  access_token: string
  refresh_token?: string
  id_token?: string
  token_type?: string
  expires_in?: number
  scope?: string
  earliest_refresh_at?: string | number
}

export class ChatGptOAuthError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code: string, status: number) {
    super(redactSecrets(message))
    this.name = 'ChatGptOAuthError'
    this.code = code
    this.status = status
  }
}

export function isTerminalRefreshError(code: string): boolean {
  return (CHATGPT_TERMINAL_REFRESH_ERRORS as readonly string[]).includes(code)
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return { detail: redactSecrets(text) }
  }
}

function oauthErrorFromBody(status: number, body: Record<string, unknown>, fallback: string): ChatGptOAuthError {
  const code = typeof body.error === 'string' ? body.error : `http_${status}`
  const description =
    typeof body.error_description === 'string'
      ? body.error_description
      : typeof body.detail === 'string'
        ? body.detail
        : fallback
  return new ChatGptOAuthError(description, code, status)
}

export async function loadOpenIdConfiguration(fetchImpl: typeof fetch = safeFetch as typeof fetch): Promise<OpenIdConfiguration> {
  const response = await fetchImpl(CHATGPT_DISCOVERY_URL, { method: 'GET', headers: { Accept: 'application/json' } })
  if (!response.ok) {
    throw new ChatGptOAuthError('OpenAI OpenID 구성 문서를 불러오지 못했습니다.', `http_${response.status}`, response.status)
  }
  const json = (await response.json()) as Partial<OpenIdConfiguration>
  if (json.issuer !== CHATGPT_ISSUER) {
    throw new ChatGptOAuthError('OpenAI issuer가 예상과 다릅니다.', 'invalid_issuer', 400)
  }
  if (!json.authorization_endpoint || !json.token_endpoint || !json.jwks_uri) {
    throw new ChatGptOAuthError('OpenAI OpenID 구성 문서가 불완전합니다.', 'invalid_discovery', 400)
  }
  return {
    issuer: json.issuer,
    authorization_endpoint: assertOpenAiAuthEndpoint(json.authorization_endpoint, 'authorization_endpoint'),
    token_endpoint: assertOpenAiAuthEndpoint(json.token_endpoint, 'token_endpoint'),
    jwks_uri: assertOpenAiAuthEndpoint(json.jwks_uri, 'jwks_uri'),
    revocation_endpoint: json.revocation_endpoint
      ? assertOpenAiAuthEndpoint(json.revocation_endpoint, 'revocation_endpoint')
      : undefined
  }
}

async function postForm(url: string, body: URLSearchParams, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  })
}

export async function exchangeAuthorizationCode(
  input: {
    clientId: string
    code: string
    codeVerifier: string
    redirectUri: string
    tokenEndpoint?: string
  },
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    resource: CHATGPT_RESOURCE
  })
  const response = await postForm(input.tokenEndpoint ?? CHATGPT_TOKEN_ENDPOINT, body, fetchImpl)
  const json = await readJson(response)
  if (!response.ok) throw oauthErrorFromBody(response.status, json, '인증 코드 교환에 실패했습니다.')
  return json as unknown as TokenResponse
}

export async function refreshAccessToken(
  input: {
    clientId: string
    refreshToken: string
    tokenEndpoint?: string
  },
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: input.clientId,
    refresh_token: input.refreshToken,
    resource: CHATGPT_RESOURCE
  })
  const response = await postForm(input.tokenEndpoint ?? CHATGPT_TOKEN_ENDPOINT, body, fetchImpl)
  const json = await readJson(response)
  if (!response.ok) throw oauthErrorFromBody(response.status, json, '토큰 갱신에 실패했습니다.')
  return json as unknown as TokenResponse
}

export async function revokeRefreshToken(
  input: {
    clientId: string
    refreshToken: string
    revocationEndpoint: string
  },
  fetchImpl: typeof fetch = safeFetch as typeof fetch
): Promise<void> {
  const body = new URLSearchParams({
    token: input.refreshToken,
    token_type_hint: 'refresh_token',
    client_id: input.clientId
  })
  const response = await postForm(input.revocationEndpoint, body, fetchImpl)
  if (response.status === 200) return
  const json = await readJson(response)
  throw oauthErrorFromBody(response.status, json, '세션 종료 요청이 실패했습니다.')
}

export function tokenExpiryMs(tokens: TokenResponse, savedAtMs: number): number {
  const expiresIn = typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? tokens.expires_in : 3600
  return savedAtMs + expiresIn * 1000
}

export function parseEarliestRefreshAt(value: string | number | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string' && value.trim()) {
    const asNumber = Number(value)
    if (Number.isFinite(asNumber) && value.trim() === String(asNumber)) {
      return asNumber < 1e12 ? asNumber * 1000 : asNumber
    }
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function grantedScopesFromToken(tokens: TokenResponse): string[] {
  return parseGrantedScopes(tokens.scope)
}

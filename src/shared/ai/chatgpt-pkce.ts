import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  CHATGPT_AUTHORIZATION_ENDPOINT,
  CHATGPT_CALLBACK_HOST,
  CHATGPT_CALLBACK_PATH,
  CHATGPT_DYNAMIC_CLIENT_ID,
  CHATGPT_REQUESTED_SCOPE,
  CHATGPT_RESOURCE
} from './chatgpt-constants'

export interface PkcePair {
  verifier: string
  challenge: string
}

export interface AuthorizationAttempt {
  state: string
  nonce: string
  pkce: PkcePair
  redirectUri: string
  clientId: string
  hostId: string
  isNewRegistration: boolean
}

export function randomUrlSafe(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function createPkcePair(): PkcePair {
  const verifier = randomUrlSafe(64)
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function createAuthorizationAttempt(input: {
  redirectUri: string
  clientId: string
  hostId: string
  isNewRegistration: boolean
}): AuthorizationAttempt {
  return {
    state: randomUrlSafe(32),
    nonce: randomUrlSafe(32),
    pkce: createPkcePair(),
    redirectUri: input.redirectUri,
    clientId: input.clientId,
    hostId: input.hostId,
    isNewRegistration: input.isNewRegistration
  }
}

export function loopbackRedirectUri(port: number): string {
  return `http://${CHATGPT_CALLBACK_HOST}:${port}${CHATGPT_CALLBACK_PATH}`
}

export function buildAuthorizationUrl(input: {
  attempt: AuthorizationAttempt
  appName: string
  idTokenHint?: string
  loginHint?: string
  promptConsent?: boolean
}): string {
  const url = new URL(CHATGPT_AUTHORIZATION_ENDPOINT)
  const params = url.searchParams
  params.set('client_id', input.attempt.clientId)
  params.set('ext_agent_host_id', input.attempt.hostId)
  params.set('response_type', 'code')
  params.set('redirect_uri', input.attempt.redirectUri)
  params.set('scope', CHATGPT_REQUESTED_SCOPE)
  params.set('resource', CHATGPT_RESOURCE)
  params.set('state', input.attempt.state)
  params.set('nonce', input.attempt.nonce)
  params.set('code_challenge_method', 'S256')
  params.set('code_challenge', input.attempt.pkce.challenge)
  if (input.attempt.isNewRegistration) {
    params.set('agent_name_hint', input.appName)
  } else {
    if (input.idTokenHint) params.set('id_token_hint', input.idTokenHint)
    if (input.loginHint) params.set('login_hint', input.loginHint)
  }
  if (input.promptConsent) params.set('prompt', 'consent')
  return url.toString()
}

export function timingSafeEqualText(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function parseGrantedScopes(scope: string | undefined): string[] {
  return (scope ?? '')
    .split(/[+\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function hasPlanUsageScope(scopes: string[]): boolean {
  return scopes.includes('chatgpt.tokens.use.direct')
}

export function isIssuedClientId(clientId: string): boolean {
  return Boolean(clientId) && clientId !== CHATGPT_DYNAMIC_CLIENT_ID
}

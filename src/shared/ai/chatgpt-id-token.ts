import { createLocalJWKSet, createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose'
import { CHATGPT_ISSUER, CHATGPT_JWKS_URI } from './chatgpt-constants'
import { timingSafeEqualText } from './chatgpt-pkce'
import { redactSecrets } from './chatgpt-redact'

export interface VerifiedChatGptIdentity {
  issuer: string
  subject: string
  audience: string
  email?: string
  emailVerified: boolean
  name?: string
  nonce: string
}

export interface IdTokenVerifyOptions {
  clientId: string
  nonce: string
  issuer?: string
  jwks?: JSONWebKeySet
  jwksUri?: string
  fetchJwks?: typeof fetch
}

function audienceMatches(aud: JWTPayload['aud'], clientId: string): boolean {
  if (typeof aud === 'string') return aud === clientId
  if (Array.isArray(aud)) return aud.includes(clientId)
  return false
}

export async function verifyChatGptIdToken(idToken: string, options: IdTokenVerifyOptions): Promise<VerifiedChatGptIdentity> {
  const issuer = options.issuer ?? CHATGPT_ISSUER
  let headerAlg = ''
  try {
    headerAlg = decodeProtectedHeader(idToken).alg ?? ''
  } catch {
    throw new Error('ChatGPT ID 토큰 형식이 올바르지 않습니다.')
  }
  if (headerAlg !== 'RS256') {
    throw new Error('ChatGPT ID 토큰 서명 알고리즘이 허용되지 않습니다.')
  }

  const keySet = options.jwks
    ? createLocalJWKSet(options.jwks)
    : createRemoteJWKSet(new URL(options.jwksUri ?? CHATGPT_JWKS_URI), {
        timeoutDuration: 10_000
      })

  let payload: JWTPayload
  try {
    const verified = await jwtVerify(idToken, keySet, {
      issuer,
      audience: options.clientId,
      requiredClaims: ['sub', 'exp', 'iat'],
      clockTolerance: 5
    })
    payload = verified.payload
  } catch (error) {
    throw new Error(redactSecrets(`ChatGPT ID 토큰 검증에 실패했습니다. ${error instanceof Error ? error.message : ''}`.trim()))
  }

  if (!audienceMatches(payload.aud, options.clientId)) {
    throw new Error('ChatGPT ID 토큰 audience가 발급된 client_id와 일치하지 않습니다.')
  }
  if (typeof payload.nonce !== 'string' || !payload.nonce || !timingSafeEqualText(payload.nonce, options.nonce)) {
    throw new Error('ChatGPT ID 토큰 nonce가 일치하지 않습니다.')
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new Error('ChatGPT ID 토큰에 subject가 없습니다.')
  }
  if (payload.sid !== undefined && (typeof payload.sid !== 'string' || !payload.sid.trim())) {
    throw new Error('ChatGPT ID 토큰 session identifier가 올바르지 않습니다.')
  }

  const email = typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim() : undefined
  const emailVerified = Boolean(email) && payload.email_verified === true
  const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : undefined

  return {
    issuer,
    subject: payload.sub,
    audience: options.clientId,
    email,
    emailVerified,
    name,
    nonce: payload.nonce
  }
}

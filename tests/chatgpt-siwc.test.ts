import { createServer } from 'node:http'
import { connect } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from 'jose'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import {
  CHATGPT_AUTHORIZATION_ENDPOINT,
  CHATGPT_CALLBACK_PATH,
  CHATGPT_DISCOVERY_URL,
  CHATGPT_DYNAMIC_CLIENT_ID,
  CHATGPT_ISSUER,
  CHATGPT_JWKS_URI,
  CHATGPT_MODELS_URL,
  CHATGPT_REQUESTED_SCOPE,
  CHATGPT_RESOURCE,
  CHATGPT_RESPONSES_URL,
  CHATGPT_TOKEN_ENDPOINT
} from '../src/shared/ai/chatgpt-constants'
import { verifyChatGptIdToken } from '../src/shared/ai/chatgpt-id-token'
import { startLoopbackListener } from '../src/shared/ai/chatgpt-loopback'
import { buildAuthorizationUrl, createAuthorizationAttempt, createPkcePair } from '../src/shared/ai/chatgpt-pkce'
import { containsSecretMaterial, redactSecrets } from '../src/shared/ai/chatgpt-redact'
import { buildChatGptResponsesBody } from '../src/shared/ai/chatgpt-responses'
import { loadOpenIdConfiguration } from '../src/shared/ai/chatgpt-oauth'
import { ChatGptSession } from '../src/shared/ai/chatgpt-session'
import { ChatGptCredentialStore, type SecretBox, type TextFileStore } from '../src/shared/ai/chatgpt-store'
import { listProviderModels, testProviderConnection } from '../src/shared/ai/connection'
import { streamChat } from '../src/shared/ai/providers'

const ACCESS = 'access-token-secret-value-aaa'
const REFRESH = 'refresh-token-secret-value-bbb'
const AUTH_CODE = 'auth-code-secret-value-ccc'
const ISSUED_CLIENT = 'oaiapp_test_client_123'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function memoryFiles(): TextFileStore & { dump: () => string } {
  const files = new Map<string, string>()
  return {
    read: (path) => files.get(path) ?? null,
    write: (path, contents) => {
      files.set(path, contents)
    },
    dump: () => [...files.values()].join('\n')
  }
}

function xorBox(available = true): SecretBox {
  return {
    isAvailable: () => available,
    encrypt(plain) {
      if (!available) throw new Error('safeStorage unavailable')
      return Buffer.from([...plain].map((ch) => ch.charCodeAt(0) ^ 0x5a)).toString('base64')
    },
    decrypt(cipher) {
      const bytes = Buffer.from(cipher, 'base64')
      return Buffer.from([...bytes].map((value) => value ^ 0x5a)).toString('utf8')
    }
  }
}

async function rsaFixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  jwk.kid = 'test-kid'
  jwk.alg = 'RS256'
  jwk.use = 'sig'
  const jwks: JSONWebKeySet = { keys: [jwk] }
  return { privateKey, jwks }
}

async function signIdToken(
  privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'],
  claims: Record<string, unknown>,
  expiresIn = '1h'
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-kid' })
    .setIssuer(CHATGPT_ISSUER)
    .setAudience(String(claims.aud ?? ISSUED_CLIENT))
    .setSubject(String(claims.sub ?? 'subject-1'))
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey)
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function sseResponse(events: unknown[]): Response {
  const payload = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(payload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

async function collect(gen: AsyncGenerator<{ type: string; text?: string; toolName?: string; toolArgs?: Record<string, unknown>; error?: string }>) {
  const out: Array<{ type: string; text?: string; toolName?: string; toolArgs?: Record<string, unknown>; error?: string }> = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

async function waitForPortClosed(port: number): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < 1_000) {
    const closed = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port }, () => {
        socket.end()
        resolve(false)
      })
      socket.on('error', () => resolve(true))
    })
    if (closed) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`loopback port ${port} is still open`)
}

function discoveryDoc() {
  return {
    issuer: CHATGPT_ISSUER,
    authorization_endpoint: CHATGPT_AUTHORIZATION_ENDPOINT,
    token_endpoint: CHATGPT_TOKEN_ENDPOINT,
    jwks_uri: CHATGPT_JWKS_URI,
    revocation_endpoint: 'https://auth.openai.com/oauth/revoke'
  }
}

describe('Sign in with ChatGPT OAuth, tokens, and Responses', () => {
  it('builds an authorization URL with PKCE, state, nonce, and documented scopes', () => {
    const pkce = createPkcePair()
    expect(pkce.verifier.length).toBeGreaterThan(40)
    expect(pkce.challenge).toMatch(/^[A-Za-z0-9_-]+$/)
    const attempt = createAuthorizationAttempt({
      redirectUri: 'http://127.0.0.1:1455/auth/callback',
      clientId: CHATGPT_DYNAMIC_CLIENT_ID,
      hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111',
      isNewRegistration: true
    })
    const url = new URL(buildAuthorizationUrl({ attempt, appName: 'HWP/HWPX AI Editor' }))
    expect(url.origin + url.pathname).toBe(CHATGPT_AUTHORIZATION_ENDPOINT)
    expect(url.searchParams.get('client_id')).toBe(CHATGPT_DYNAMIC_CLIENT_ID)
    expect(url.searchParams.get('agent_name_hint')).toBe('HWP/HWPX AI Editor')
    expect(url.searchParams.get('ext_agent_host_id')).toBe(attempt.hostId)
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:1455/auth/callback')
    expect(url.searchParams.get('scope')).toBe(CHATGPT_REQUESTED_SCOPE)
    expect(url.searchParams.get('resource')).toBe(CHATGPT_RESOURCE)
    expect(url.searchParams.get('state')).toBe(attempt.state)
    expect(url.searchParams.get('nonce')).toBe(attempt.nonce)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(attempt.pkce.challenge)
    expect(url.searchParams.get('redirect_uri')).not.toContain('localhost')
  })

  it('omits agent_name_hint and reuses saved client_id on reauthorization', () => {
    const attempt = createAuthorizationAttempt({
      redirectUri: 'http://127.0.0.1:54321/auth/callback',
      clientId: ISSUED_CLIENT,
      hostId: 'urn:uuid:11111111-1111-4111-8111-111111111111',
      isNewRegistration: false
    })
    const url = new URL(
      buildAuthorizationUrl({
        attempt,
        appName: 'HWP/HWPX AI Editor',
        idTokenHint: 'retained-id-token',
        loginHint: 'user@example.com'
      })
    )
    expect(url.searchParams.get('client_id')).toBe(ISSUED_CLIENT)
    expect(url.searchParams.get('agent_name_hint')).toBeNull()
    expect(url.searchParams.get('id_token_hint')).toBe('retained-id-token')
    expect(url.searchParams.get('login_hint')).toBe('user@example.com')
  })

  it('binds the loopback callback to 127.0.0.1 and rejects a mismatched state', async () => {
    const listener = await startLoopbackListener({ timeoutMs: 5_000, preferredPort: 0 })
    expect(listener.redirectUri.startsWith('http://127.0.0.1:')).toBe(true)
    expect(listener.redirectUri.endsWith(CHATGPT_CALLBACK_PATH)).toBe(true)
    const address = new URL(listener.redirectUri)
    const probe = createServer()
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject)
      probe.listen(Number(address.port), '0.0.0.0', () => resolve())
    }).catch(() => undefined)
    probe.close()

    const pending = listener.result
    await fetch(`${listener.redirectUri}?code=${AUTH_CODE}&state=wrong-state&client_id=${ISSUED_CLIENT}`)
    const callback = await pending
    expect(callback.state).toBe('wrong-state')
    await listener.close()

    const files = memoryFiles()
    const store = new ChatGptCredentialStore(join(mkdtempSync(join(tmpdir(), 'chatgpt-')), 'auth.json'), files, xorBox())
    const session = new ChatGptSession({
      store,
      openExternal: async (url) => {
        const parsed = new URL(url)
        const redirect = parsed.searchParams.get('redirect_uri') ?? ''
        await fetch(`${redirect}?code=${AUTH_CODE}&state=tampered&client_id=${ISSUED_CLIENT}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 })
    })
    await expect(session.signIn({ timeoutMs: 5_000 })).rejects.toThrow(/state/)
    expect(JSON.stringify(session.getPublicStatus())).not.toContain(AUTH_CODE)
  })

  it('verifies ID token signature, issuer, audience, expiry, and nonce', async () => {
    const { privateKey, jwks } = await rsaFixture()
    const token = await signIdToken(privateKey, {
      nonce: 'nonce-1',
      email: 'user@example.com',
      email_verified: true,
      name: 'Example User',
      aud: ISSUED_CLIENT
    })
    const identity = await verifyChatGptIdToken(token, { clientId: ISSUED_CLIENT, nonce: 'nonce-1', jwks })
    expect(identity.subject).toBe('subject-1')
    expect(identity.email).toBe('user@example.com')

    await expect(verifyChatGptIdToken(token, { clientId: ISSUED_CLIENT, nonce: 'other', jwks })).rejects.toThrow(/nonce/)
    await expect(verifyChatGptIdToken(token, { clientId: 'oaiapp_other', nonce: 'nonce-1', jwks })).rejects.toThrow(/검증/)

    const expired = await signIdToken(privateKey, { nonce: 'nonce-1', aud: ISSUED_CLIENT }, '-10s')
    await expect(verifyChatGptIdToken(expired, { clientId: ISSUED_CLIENT, nonce: 'nonce-1', jwks })).rejects.toThrow(/검증/)
  })

  it('keeps sign-in when chatgpt.tokens.use.direct is missing and blocks inference', async () => {
    const { privateKey, jwks } = await rsaFixture()
    const files = memoryFiles()
    const store = new ChatGptCredentialStore('mem', files, xorBox())
    let nonce = ''
    const session = new ChatGptSession({
      store,
      openExternal: async (url) => {
        const parsed = new URL(url)
        nonce = parsed.searchParams.get('nonce') ?? ''
        const redirect = parsed.searchParams.get('redirect_uri') ?? ''
        const state = parsed.searchParams.get('state') ?? ''
        await fetch(`${redirect}?code=${AUTH_CODE}&state=${state}&client_id=${ISSUED_CLIENT}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 }),
      verifyIdToken: (idToken, options) => verifyChatGptIdToken(idToken, { ...options, jwks }),
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url === CHATGPT_DISCOVERY_URL) return jsonResponse(discoveryDoc())
        if (url === CHATGPT_TOKEN_ENDPOINT) {
          const idToken = await signIdToken(privateKey, { nonce, aud: ISSUED_CLIENT, email: 'user@example.com', email_verified: true })
          return jsonResponse({
            access_token: ACCESS,
            refresh_token: REFRESH,
            id_token: idToken,
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid profile email offline_access resource.invoke'
          })
        }
        throw new Error(`unexpected fetch ${url} ${init?.method ?? 'GET'}`)
      }
    })

    const status = await session.signIn({ timeoutMs: 5_000 })
    expect(status.signedIn).toBe(true)
    expect(status.planUsageEnabled).toBe(false)
    expect(status.email).toBe('user@example.com')
    await expect(session.getAccessToken()).rejects.toThrow(/플랜 사용 권한/)
    const dumped = JSON.stringify(status)
    expect(dumped).not.toContain(ACCESS)
    expect(dumped).not.toContain(REFRESH)
    expect(files.dump()).not.toContain(ACCESS)
  })

  it('refuses plaintext storage when safeStorage is unavailable', async () => {
    const files = memoryFiles()
    const store = new ChatGptCredentialStore('mem', files, xorBox(false))
    const session = new ChatGptSession({
      store,
      openExternal: async () => undefined
    })
    await expect(session.signIn()).rejects.toThrow(/safeStorage/)
    expect(files.dump()).not.toContain(ACCESS)
    expect(() =>
      store.saveCredentials(
        {
          issuer: CHATGPT_ISSUER,
          subject: 'subject-1',
          client_id: ISSUED_CLIENT,
          ext_agent_host_id: 'urn:uuid:11111111-1111-4111-8111-111111111111',
          id_token: 'id',
          access_token: ACCESS,
          refresh_token: REFRESH,
          token_type: 'Bearer',
          expires_in: 3600,
          expires_at: Date.now() + 3600_000,
          scopes: ['chatgpt.tokens.use.direct'],
          saved_at: new Date().toISOString()
        },
        true
      )
    ).toThrow(/safeStorage/)
  })

  it('reuses issued client_id and ext_agent_host_id, refreshes once, and signs out', async () => {
    const { privateKey, jwks } = await rsaFixture()
    const files = memoryFiles()
    const store = new ChatGptCredentialStore('mem', files, xorBox())
    const opened: string[] = []
    let nonce = ''
    let tokenCalls = 0
    let refreshCalls = 0
    let revokeCalls = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === CHATGPT_DISCOVERY_URL) return jsonResponse(discoveryDoc())
      if (url === CHATGPT_TOKEN_ENDPOINT) {
        const body = String(init?.body ?? '')
        if (body.includes('grant_type=refresh_token')) {
          refreshCalls += 1
          expect(body).toContain(`client_id=${ISSUED_CLIENT}`)
          expect(body).toContain(`resource=${encodeURIComponent(CHATGPT_RESOURCE)}`)
          expect(body).not.toContain('scope=')
          await new Promise((resolve) => setTimeout(resolve, 30))
          return jsonResponse({
            access_token: 'access-token-rotated',
            refresh_token: 'refresh-token-rotated',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
          })
        }
        tokenCalls += 1
        expect(body).toContain('grant_type=authorization_code')
        expect(body).toContain(`client_id=${ISSUED_CLIENT}`)
        expect(body).toContain('resource=')
        const idToken = await signIdToken(privateKey, { nonce, aud: ISSUED_CLIENT, email: 'user@example.com', email_verified: true })
        return jsonResponse({
          access_token: ACCESS,
          refresh_token: REFRESH,
          id_token: idToken,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
        })
      }
      if (url.includes('/oauth/revoke')) {
        revokeCalls += 1
        const body = String(init?.body ?? '')
        expect(body).toContain('token_type_hint=refresh_token')
        expect(body).toContain(`client_id=${ISSUED_CLIENT}`)
        return new Response('', { status: 200 })
      }
      throw new Error(`unexpected fetch ${url}`)
    }

    const session = new ChatGptSession({
      store,
      fetchImpl,
      openExternal: async (url) => {
        opened.push(url)
        const parsed = new URL(url)
        nonce = parsed.searchParams.get('nonce') ?? ''
        const redirect = parsed.searchParams.get('redirect_uri') ?? ''
        const state = parsed.searchParams.get('state') ?? ''
        const clientId = parsed.searchParams.get('client_id') ?? ''
        const suffix = clientId === CHATGPT_DYNAMIC_CLIENT_ID ? `&client_id=${ISSUED_CLIENT}` : ''
        await fetch(`${redirect}?code=${AUTH_CODE}&state=${state}${suffix}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 }),
      verifyIdToken: (idToken, options) => verifyChatGptIdToken(idToken, { ...options, jwks })
    })

    const first = await session.signIn({ timeoutMs: 5_000 })
    expect(first.signedIn).toBe(true)
    expect(first.planUsageEnabled).toBe(true)
    const hostId = store.loadHostId()
    expect(new URL(opened[0]).searchParams.get('client_id')).toBe(CHATGPT_DYNAMIC_CLIENT_ID)
    expect(new URL(opened[0]).searchParams.get('ext_agent_host_id')).toBe(hostId)

    await session.signOut()
    expect(revokeCalls).toBe(1)
    expect(session.getPublicStatus().signedIn).toBe(false)
    expect(store.findRegistration(ISSUED_CLIENT)?.clientId).toBe(ISSUED_CLIENT)

    const second = await session.signIn({ clientId: ISSUED_CLIENT, timeoutMs: 5_000 })
    expect(second.signedIn).toBe(true)
    const reused = new URL(opened[1])
    expect(reused.searchParams.get('client_id')).toBe(ISSUED_CLIENT)
    expect(reused.searchParams.get('ext_agent_host_id')).toBe(hostId)
    expect(reused.searchParams.get('agent_name_hint')).toBeNull()
    expect(tokenCalls).toBe(2)

    const current = store.getActiveCredentials()
    expect(current).toBeTruthy()
    store.replaceTokens(ISSUED_CLIENT, { expires_at: Date.now() - 1_000 })
    const [tokenA, tokenB] = await Promise.all([session.getAccessToken(), session.getAccessToken()])
    expect(tokenA).toBe('access-token-rotated')
    expect(tokenB).toBe('access-token-rotated')
    expect(refreshCalls).toBe(1)

    const statusJson = JSON.stringify(session.getPublicStatus())
    expect(statusJson).not.toContain(ACCESS)
    expect(statusJson).not.toContain('access-token-rotated')
    expect(statusJson).not.toContain(REFRESH)
    expect(files.dump()).not.toContain(ACCESS)
  })

  it('streams Responses tool calls and text, and keeps secrets out of errors', async () => {
    const bodies: unknown[] = []
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      if (url === CHATGPT_MODELS_URL) {
        expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${ACCESS}`)
        return jsonResponse({
          models: [
            { slug: 'gpt-6.1-sol', display_name: 'GPT 6.1 Sol', visibility: 'list' },
            { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' }
          ]
        })
      }
      if (url === CHATGPT_RESPONSES_URL) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        bodies.push(body)
        expect(body.store).toBe(false)
        expect(body.stream).toBe(true)
        expect(body.temperature).toBeUndefined()
        expect(body.previous_response_id).toBeUndefined()
        expect(body.max_output_tokens).toBeUndefined()
        expect(Array.isArray(body.input)).toBe(true)
        expect(body.instructions).toBe('시스템')
        return sseResponse([
          { type: 'response.output_text.delta', delta: '안녕' },
          {
            type: 'response.output_item.done',
            item: { type: 'function_call', name: 'replace_text', arguments: '{"nodeId":"n1","oldText":"a","newText":"b"}' }
          },
          { type: 'response.completed' }
        ])
      }
      return jsonResponse({ error: 'nope' }, 500)
    }) as typeof fetch

    const settings = { ...DEFAULT_AI_SETTINGS, provider: 'chatgpt' as const, chatgptModel: 'gpt-6.1-sol' }
    const listed = await listProviderModels(settings, {}, undefined, ACCESS)
    expect(listed.ok).toBe(true)
    expect(listed.models).toEqual(['gpt-6.1-sol'])
    const tested = await testProviderConnection(settings, {}, undefined, ACCESS)
    expect(tested.ok).toBe(true)

    const chunks = await collect(
      streamChat(settings, {}, [{ role: 'system', content: '시스템' }, { role: 'user', content: '고쳐줘' }], {
        chatgptAccessToken: ACCESS
      })
    )
    expect(chunks).toEqual([
      { type: 'text', text: '안녕' },
      { type: 'tool', toolName: 'replace_text', toolArgs: { nodeId: 'n1', oldText: 'a', newText: 'b' } },
      { type: 'done' }
    ])
    const request = bodies[0] as { input: Array<{ type?: string; role?: string }> }
    expect(request.input[0]).toMatchObject({ type: 'additional_tools', role: 'developer' })
    expect(request.input.some((item) => item.role === 'system')).toBe(false)

    const built = buildChatGptResponsesBody('gpt-6.1-sol', [{ role: 'user', content: 'hi' }])
    expect(built.store).toBe(false)
    expect(built.stream).toBe(true)

    globalThis.fetch = vi.fn(async () => jsonResponse({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: ACCESS } }, 429)) as typeof fetch
    const failed = await collect(streamChat(settings, {}, [{ role: 'user', content: 'hi' }], { chatgptAccessToken: ACCESS }))
    expect(failed.at(-1)?.error).toMatch(/사용량 한도/)
    expect(failed.at(-1)?.error ?? '').not.toContain(ACCESS)
    expect(redactSecrets(`Bearer ${ACCESS} code=${AUTH_CODE}`)).not.toContain(ACCESS)
    expect(containsSecretMaterial(JSON.stringify(failed), [ACCESS, AUTH_CODE])).toBe(false)
  })

  it('does not persist renderer-facing status with token fields', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatgpt-status-'))
    const path = join(dir, 'auth.json')
    writeFileSync(path, JSON.stringify({ hostId: '', activeClientId: null, welcomeSeen: false, registrations: [] }))
    const files: TextFileStore = {
      read: (file) => {
        try {
          return readFileSync(file, 'utf8')
        } catch {
          return null
        }
      },
      write: (file, contents) => writeFileSync(file, contents)
    }
    const store = new ChatGptCredentialStore(path, files, xorBox())
    store.saveCredentials(
      {
        email: 'user@example.com',
        issuer: CHATGPT_ISSUER,
        subject: 'subject-1',
        client_id: ISSUED_CLIENT,
        ext_agent_host_id: store.loadHostId(),
        id_token: 'id-token-secret',
        access_token: ACCESS,
        refresh_token: REFRESH,
        token_type: 'Bearer',
        expires_in: 3600,
        expires_at: Date.now() + 3600_000,
        scopes: ['chatgpt.tokens.use.direct', 'openid'],
        saved_at: new Date().toISOString()
      },
      true
    )
    const status = store.getPublicStatus()
    const json = JSON.stringify(status)
    expect(status.accountLabel).toBe('user@example.com')
    expect(json).not.toContain(ACCESS)
    expect(json).not.toContain(REFRESH)
    expect(json).not.toContain('id-token-secret')
    expect(readFileSync(path, 'utf8')).not.toContain(ACCESS)
  })

  it('closes the loopback server on cancel, timeout, and openExternal failure without unhandled rejection', async () => {
    const seen: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      seen.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const cancelled = await startLoopbackListener({ timeoutMs: 5_000, preferredPort: 0 })
      const cancelResult = cancelled.result
      await cancelled.close()
      await expect(cancelResult).rejects.toThrow(/취소/)
      await waitForPortClosed(cancelled.port)

      const timed = await startLoopbackListener({ timeoutMs: 40, preferredPort: 0 })
      await expect(timed.result).rejects.toThrow(/시간/)
      await waitForPortClosed(timed.port)

      const files = memoryFiles()
      const store = new ChatGptCredentialStore('mem', files, xorBox())
      let redirectUri = ''
      const session = new ChatGptSession({
        store,
        openExternal: async () => {
          throw new Error('browser failed')
        },
        startListener: async (options) => {
          const listener = await startLoopbackListener({ ...options, preferredPort: 0 })
          redirectUri = listener.redirectUri
          return listener
        }
      })
      await expect(session.signIn({ timeoutMs: 5_000 })).rejects.toThrow(/browser failed/)
      expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:/)
      await waitForPortClosed(Number(new URL(redirectUri).port))

      await new Promise((resolve) => setImmediate(resolve))
      expect(seen).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('rejects discovery endpoints whose origin is not https://auth.openai.com', async () => {
    const valid = discoveryDoc()
    await expect(
      loadOpenIdConfiguration(async () =>
        jsonResponse({
          ...valid,
          token_endpoint: 'https://evil.example/oauth/token'
        })
      )
    ).rejects.toThrow(/token_endpoint/)

    await expect(
      loadOpenIdConfiguration(async () =>
        jsonResponse({
          ...valid,
          jwks_uri: 'https://auth.openai.com.evil.example/.well-known/jwks.json'
        })
      )
    ).rejects.toThrow(/jwks_uri/)

    await expect(
      loadOpenIdConfiguration(async () =>
        jsonResponse({
          ...valid,
          authorization_endpoint: 'https://user:pass@auth.openai.com/api/accounts/authorize'
        })
      )
    ).rejects.toThrow(/authorization_endpoint|자격 증명/)

    await expect(
      loadOpenIdConfiguration(async () =>
        jsonResponse({
          ...valid,
          revocation_endpoint: 'http://auth.openai.com/oauth/revoke'
        })
      )
    ).rejects.toThrow(/revocation_endpoint/)

    const accepted = await loadOpenIdConfiguration(async () => jsonResponse(valid))
    expect(new URL(accepted.token_endpoint).origin).toBe('https://auth.openai.com')
    expect(new URL(accepted.jwks_uri).origin).toBe('https://auth.openai.com')
    expect(new URL(accepted.authorization_endpoint).origin).toBe('https://auth.openai.com')
    expect(new URL(accepted.revocation_endpoint ?? '').origin).toBe('https://auth.openai.com')
  })
})

import { connect } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../src/shared/types'
import { startLoopbackListener } from '../src/shared/ai/chatgpt-loopback'
import { listProviderModels, testProviderConnection } from '../src/shared/ai/connection'
import { streamChat } from '../src/shared/ai/providers'
import {
  OPENROUTER_API_BASE,
  OPENROUTER_AUTH_URL,
  OPENROUTER_CALLBACK_HOST,
  OPENROUTER_KEY_URL,
  OPENROUTER_KEYS_URL,
  OPENROUTER_MODELS_URL,
  OPENROUTER_ORIGIN
} from '../src/shared/ai/openrouter-constants'
import { assignDefaultOpenRouterModel, parseOpenRouterModels, pickDefaultOpenRouterToolModel, resolveOpenRouterModel } from '../src/shared/ai/openrouter-models'
import { mergeOpenRouterLoginSettings } from '../src/shared/ai/openrouter-settings'
import {
  assertOpenRouterUrl,
  buildOpenRouterAuthorizationUrl,
  createOpenRouterPkcePair,
  exchangeOpenRouterCode
} from '../src/shared/ai/openrouter-oauth'
import { containsOpenRouterSecret, redactOpenRouterSecrets } from '../src/shared/ai/openrouter-redact'
import { OpenRouterSession, type OpenRouterKeyStore } from '../src/shared/ai/openrouter-session'

const API_KEY = 'sk-or-v1-test-secret-key-aaa111'
const AUTH_CODE = 'openrouter-auth-code-secret-bbb222'
const VERIFIER_LEAK = 'pkce-verifier-should-never-leak-ccc333'
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function sseResponse(events: unknown[]): Response {
  const payload = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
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

function memoryStore(available = true): OpenRouterKeyStore & { dump: () => string } {
  let stored = ''
  return {
    encryptionAvailable: () => available,
    hasKey: () => Boolean(stored),
    getKey: () => stored,
    saveKey(key) {
      if (!available) throw new Error('safeStorage unavailable')
      stored = `enc:${Buffer.from(key).toString('base64')}`
    },
    clearKey() {
      stored = ''
    },
    dump: () => stored
  }
}

describe('OpenRouter OAuth PKCE login and OpenAI-compatible inference', () => {
  it('builds the documented authorization URL with S256 PKCE and a 127.0.0.1 callback', () => {
    const pkce = createOpenRouterPkcePair()
    expect(pkce.verifier.length).toBeGreaterThan(40)
    expect(pkce.challenge).toMatch(/^[A-Za-z0-9_-]+$/)
    const url = new URL(
      buildOpenRouterAuthorizationUrl({
        callbackUrl: 'http://127.0.0.1:51423/callback/csrf-token',
        codeChallenge: pkce.challenge,
        state: 'state-1',
        keyLabel: 'HWP/HWPX AI Editor'
      })
    )
    expect(url.origin + url.pathname).toBe(OPENROUTER_AUTH_URL)
    expect(url.searchParams.get('callback_url')).toBe('http://127.0.0.1:51423/callback/csrf-token')
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('state')).toBe('state-1')
    expect(url.searchParams.get('key_label')).toBe('HWP/HWPX AI Editor')
    expect(url.searchParams.get('callback_url')).toContain(OPENROUTER_CALLBACK_HOST)
  })

  it('exchanges the code with the documented JSON body and pins the OpenRouter origin', async () => {
    const bodies: unknown[] = []
    const key = await exchangeOpenRouterCode(
      { code: AUTH_CODE, codeVerifier: VERIFIER_LEAK },
      async (input, init) => {
        expect(String(input)).toBe(OPENROUTER_KEYS_URL)
        expect(new URL(String(input)).origin).toBe(OPENROUTER_ORIGIN)
        expect(init?.method).toBe('POST')
        bodies.push(JSON.parse(String(init?.body ?? '{}')))
        return jsonResponse({ key: API_KEY })
      }
    )
    expect(key).toBe(API_KEY)
    expect(bodies[0]).toEqual({
      code: AUTH_CODE,
      code_verifier: VERIFIER_LEAK,
      code_challenge_method: 'S256'
    })
    expect(() => assertOpenRouterUrl('https://evil.example/api/v1/auth/keys')).toThrow(/origin/)
    expect(() => assertOpenRouterUrl('https://user:pass@openrouter.ai/api/v1/models')).toThrow(/자격 증명/)
  })

  it('completes loopback login, stores the key privately, and keeps secrets out of status', async () => {
    const store = memoryStore()
    const opened: string[] = []
    let exchangedVerifier = ''
    const session = new OpenRouterSession({
      store,
      openExternal: async (url) => {
        opened.push(url)
        const parsed = new URL(url)
        const redirect = parsed.searchParams.get('callback_url') ?? ''
        const state = parsed.searchParams.get('state') ?? ''
        expect(redirect.startsWith('http://127.0.0.1:')).toBe(true)
        expect(redirect).toMatch(/\/callback\/[A-Za-z0-9_-]+$/)
        await fetch(`${redirect}?code=${AUTH_CODE}&state=${state}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 }),
      fetchImpl: async (input, init) => {
        expect(String(input)).toBe(OPENROUTER_KEYS_URL)
        const exchanged = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        expect(exchanged.code).toBe(AUTH_CODE)
        expect(exchanged.code_challenge_method).toBe('S256')
        expect(typeof exchanged.code_verifier).toBe('string')
        exchangedVerifier = String(exchanged.code_verifier)
        return jsonResponse({ key: API_KEY })
      }
    })

    const status = await session.signIn({ timeoutMs: 5_000 })
    expect(status).toEqual({ connected: true, encryptionAvailable: true })
    expect(session.getApiKey()).toBeTruthy()
    const publicJson = JSON.stringify(status)
    expect(publicJson).not.toContain(API_KEY)
    expect(publicJson).not.toContain(AUTH_CODE)
    expect(store.dump()).not.toContain(API_KEY)
    expect(JSON.stringify(opened)).not.toContain(API_KEY)
    expect(containsOpenRouterSecret(publicJson, [API_KEY, AUTH_CODE, exchangedVerifier])).toBe(false)

    const disconnected = session.disconnect()
    expect(disconnected.connected).toBe(false)
    expect(session.getApiKey()).toBe('')
  })

  it('rejects a mismatched state and ignores callbacks that miss the CSRF path token', async () => {
    const store = memoryStore()
    const session = new OpenRouterSession({
      store,
      openExternal: async (url) => {
        const parsed = new URL(url)
        const redirect = parsed.searchParams.get('callback_url') ?? ''
        const wrongPath = redirect.replace(/\/callback\/[^/]+$/, '/callback/wrong-token')
        const missed = await fetch(`${wrongPath}?code=${AUTH_CODE}&state=nope`)
        expect(missed.status).toBe(404)
        await fetch(`${redirect}?code=${AUTH_CODE}&state=tampered`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 }),
      fetchImpl: async () => {
        throw new Error('exchange should not run')
      }
    })
    await expect(session.signIn({ timeoutMs: 5_000 })).rejects.toThrow(/state/)
    expect(store.hasKey()).toBe(false)
    expect(JSON.stringify(session.getPublicStatus())).not.toContain(AUTH_CODE)
  })

  it('refuses plaintext storage when safeStorage is unavailable', async () => {
    const store = memoryStore(false)
    const session = new OpenRouterSession({
      store,
      openExternal: async () => undefined
    })
    await expect(session.signIn()).rejects.toThrow(/safeStorage/)
    expect(store.dump()).toBe('')
  })

  it('closes the loopback server on cancel, timeout, and openExternal failure without unhandled rejection', async () => {
    const seen: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      seen.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const cancelled = await startLoopbackListener({
        timeoutMs: 5_000,
        preferredPort: 0,
        bindHost: '127.0.0.1',
        callbackHost: '127.0.0.1',
        callbackPath: '/callback/cancel-token',
        cancelMessage: 'OpenRouter 로그인이 취소되었습니다.',
        timeoutMessage: 'OpenRouter 로그인 시간이 초과되었습니다. 다시 시도해 주세요.'
      })
      const cancelResult = cancelled.result
      await cancelled.close()
      await expect(cancelResult).rejects.toThrow(/취소/)
      await waitForPortClosed(cancelled.port)

      const timed = await startLoopbackListener({
        timeoutMs: 40,
        preferredPort: 0,
        callbackPath: '/callback/timeout-token',
        timeoutMessage: 'OpenRouter 로그인 시간이 초과되었습니다. 다시 시도해 주세요.'
      })
      await expect(timed.result).rejects.toThrow(/시간/)
      await waitForPortClosed(timed.port)

      const store = memoryStore()
      let redirectUri = ''
      const session = new OpenRouterSession({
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

      const cancelStore = memoryStore()
      const cancelSession = new OpenRouterSession({
        store: cancelStore,
        openExternal: async () => undefined,
        startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 })
      })
      const pending = cancelSession.signIn({ timeoutMs: 5_000 })
      await new Promise((resolve) => setTimeout(resolve, 30))
      cancelSession.cancelSignIn()
      await expect(pending).rejects.toThrow(/취소/)
      expect(cancelStore.hasKey()).toBe(false)

      await new Promise((resolve) => setImmediate(resolve))
      expect(seen).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('lists models, keeps a selected model, and picks a tools-capable default when empty', () => {
    const models = parseOpenRouterModels({
      data: [
        { id: 'no-tools/model', supported_parameters: ['temperature'] },
        { id: 'openai/gpt-4o-mini', supported_parameters: ['tools', 'temperature'] },
        { id: 'anthropic/claude-3.5-sonnet', supported_parameters: ['tools'] }
      ]
    })
    expect(models.map((model) => model.id)).toEqual(['no-tools/model', 'openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet'])
    expect(pickDefaultOpenRouterToolModel(models)).toBe('openai/gpt-4o-mini')
    expect(resolveOpenRouterModel('', models)).toBe('openai/gpt-4o-mini')
    expect(resolveOpenRouterModel('kept/model', models)).toBe('kept/model')
  })

  it('reuses the OpenAI-compatible path against the pinned OpenRouter origin', async () => {
    const seen: string[] = []
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      seen.push(url)
      expect(new URL(url).origin).toBe(OPENROUTER_ORIGIN)
      expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`)
      if (url === OPENROUTER_KEY_URL) {
        return jsonResponse({
          data: {
            label: 'sk-or-v1-au7...890',
            creator_user_id: 'user_secret_should_not_leak',
            usage: 25.5
          }
        })
      }
      if (url === OPENROUTER_MODELS_URL) {
        return jsonResponse({
          data: [
            { id: 'plain/model', supported_parameters: ['temperature'] },
            { id: 'openai/gpt-4o-mini', supported_parameters: ['tools'] }
          ]
        })
      }
      if (url === `${OPENROUTER_API_BASE}/chat/completions`) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[]; stream?: boolean; model?: string }
        expect(body.stream).toBe(true)
        expect(body.model).toBe('openai/gpt-4o-mini')
        expect(Array.isArray(body.tools)).toBe(true)
        return sseResponse([
          { choices: [{ delta: { content: '안녕' } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { name: 'replace_text', arguments: '{"nodeId":"n1","oldText":"a","newText":"b"}' } }]
                }
              }
            ]
          }
        ])
      }
      return jsonResponse({ error: 'nope' }, 500)
    }) as typeof fetch

    const settings = { ...DEFAULT_AI_SETTINGS, provider: 'openrouter' as const, openrouterModel: 'openai/gpt-4o-mini', customBaseUrl: 'https://evil.example/v1' }
    const listed = await listProviderModels(settings, { openrouter: API_KEY, custom: 'should-not-be-used' })
    expect(listed.ok).toBe(true)
    expect(listed.models).toEqual(['plain/model', 'openai/gpt-4o-mini'])
    const tested = await testProviderConnection(settings, { openrouter: API_KEY })
    expect(tested.ok).toBe(true)

    const chunks = await collect(
      streamChat(settings, { openrouter: API_KEY, custom: 'custom-secret' }, [{ role: 'user', content: '고쳐줘' }])
    )
    expect(chunks).toEqual([
      { type: 'text', text: '안녕' },
      { type: 'tool', toolName: 'replace_text', toolArgs: { nodeId: 'n1', oldText: 'a', newText: 'b' } },
      { type: 'done' }
    ])
    expect(seen.every((url) => url.startsWith(OPENROUTER_ORIGIN))).toBe(true)
    expect(seen.some((url) => url.includes('evil.example'))).toBe(false)
  })

  it('does not send the OpenRouter key to a custom OpenAI-compatible URL', async () => {
    const seen: Array<{ url: string; auth?: string }> = []
    globalThis.fetch = vi.fn(async (input, init) => {
      seen.push({
        url: String(input),
        auth: (init?.headers as Record<string, string> | undefined)?.Authorization
      })
      return jsonResponse({ data: [{ id: 'custom-a' }] })
    }) as typeof fetch

    const listed = await listProviderModels(
      { ...DEFAULT_AI_SETTINGS, provider: 'openai-compat', customBaseUrl: 'https://llm.example.com/v1' },
      { custom: 'compat-test', openrouter: API_KEY }
    )
    expect(listed.ok).toBe(true)
    expect(seen[0]?.url).toBe('https://llm.example.com/v1/models')
    expect(seen[0]?.auth).toBe('Bearer compat-test')
    expect(JSON.stringify(seen)).not.toContain(API_KEY)
  })

  it('redacts keys, codes, and verifiers from error text', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: { message: API_KEY } }, 401)) as typeof fetch
    const failed = await collect(
      streamChat(
        { ...DEFAULT_AI_SETTINGS, provider: 'openrouter', openrouterModel: 'openai/gpt-4o-mini' },
        { openrouter: API_KEY },
        [{ role: 'user', content: 'hi' }]
      )
    )
    expect(failed.at(-1)?.error).toMatch(/OpenRouter|인증/)
    expect(failed.at(-1)?.error ?? '').not.toContain(API_KEY)
    expect(redactOpenRouterSecrets(`Bearer ${API_KEY} code=${AUTH_CODE} code_verifier=${VERIFIER_LEAK}`)).not.toContain(API_KEY)
    expect(redactOpenRouterSecrets(`https://openrouter.ai/auth?callback_url=http://127.0.0.1:1/callback/tok&code=${AUTH_CODE}`)).not.toContain(AUTH_CODE)
  })

  it('keeps the current provider and only applies openrouterModel after login', () => {
    const current: AiSettings = {
      ...DEFAULT_AI_SETTINGS,
      provider: 'openai',
      openaiModel: 'gpt-4o-mini',
      openrouterModel: ''
    }
    const incoming: AiSettings = {
      ...DEFAULT_AI_SETTINGS,
      provider: 'openrouter',
      openaiModel: 'saved-openai',
      openrouterModel: 'openai/gpt-4o-mini'
    }
    const merged = mergeOpenRouterLoginSettings(current, incoming)
    expect(merged.provider).toBe('openai')
    expect(merged.openaiModel).toBe('gpt-4o-mini')
    expect(merged.openrouterModel).toBe('openai/gpt-4o-mini')

    const app = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')
    expect(app).toContain('mergeOpenRouterLoginSettings(current, result.settings)')
    expect(app).not.toMatch(/setSettings\(result\.settings\)/)
  })

  it('reloads settings after model listing and does not overwrite a model chosen meanwhile', async () => {
    let stored: AiSettings = { ...DEFAULT_AI_SETTINGS, provider: 'openrouter', openrouterModel: '' }
    const assigned = await assignDefaultOpenRouterModel({
      loadSettings: () => stored,
      saveSettings: (settings) => {
        stored = settings
      },
      listModels: async () => {
        stored = { ...stored, provider: 'openai', openrouterModel: 'user/kept-model' }
        return [
          { id: 'plain/model', supportsTools: false },
          { id: 'openai/gpt-4o-mini', supportsTools: true }
        ]
      }
    })
    expect(assigned.openrouterModel).toBe('user/kept-model')
    expect(assigned.provider).toBe('openai')
    expect(stored.openrouterModel).toBe('user/kept-model')

    stored = { ...DEFAULT_AI_SETTINGS, provider: 'openrouter', openaiModel: 'keep-openai', openrouterModel: '' }
    const picked = await assignDefaultOpenRouterModel({
      loadSettings: () => stored,
      saveSettings: (settings) => {
        stored = settings
      },
      listModels: async () => [{ id: 'openai/gpt-4o-mini', supportsTools: true }]
    })
    expect(picked.openrouterModel).toBe('openai/gpt-4o-mini')
    expect(picked.openaiModel).toBe('keep-openai')
    expect(picked.provider).toBe('openrouter')
  })

  it('tests OpenRouter keys against /api/v1/key and keeps model listing on /api/v1/models', async () => {
    const seen: string[] = []
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input)
      seen.push(url)
      expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`)
      if (url === OPENROUTER_KEY_URL) {
        return jsonResponse({
          data: {
            label: 'sk-or-v1-au7...890',
            creator_user_id: 'user_secret_should_not_leak',
            limit_remaining: 74.5
          }
        })
      }
      if (url === OPENROUTER_MODELS_URL) {
        return jsonResponse({ data: [{ id: 'openai/gpt-4o-mini', supported_parameters: ['tools'] }] })
      }
      return jsonResponse({ error: 'unexpected' }, 500)
    }) as typeof fetch

    const settings = { ...DEFAULT_AI_SETTINGS, provider: 'openrouter' as const, openrouterModel: 'openai/gpt-4o-mini' }
    const tested = await testProviderConnection(settings, { openrouter: API_KEY })
    expect(tested.ok).toBe(true)
    expect(tested.message).toMatch(/연결 성공/)
    expect(JSON.stringify(tested)).not.toContain(API_KEY)
    expect(JSON.stringify(tested)).not.toContain('user_secret_should_not_leak')
    expect(JSON.stringify(tested)).not.toContain('limit_remaining')
    expect(seen).toContain(OPENROUTER_KEY_URL)
    expect(seen).not.toContain(OPENROUTER_MODELS_URL)

    const listed = await listProviderModels(settings, { openrouter: API_KEY })
    expect(listed.ok).toBe(true)
    expect(listed.models).toEqual(['openai/gpt-4o-mini'])
    expect(seen).toContain(OPENROUTER_MODELS_URL)

    globalThis.fetch = vi.fn(async (input) => {
      expect(String(input)).toBe(OPENROUTER_KEY_URL)
      return jsonResponse({ error: { message: API_KEY } }, 401)
    }) as typeof fetch
    const failed = await testProviderConnection(settings, { openrouter: API_KEY })
    expect(failed.ok).toBe(false)
    expect(failed.message).toMatch(/OpenRouter 인증|다시 로그인/)
    expect(failed.message).not.toContain(API_KEY)
  })

  it('does not save a key when code exchange is cancelled, disconnected, or superseded', async () => {
    const startHangingExchange = () => {
      let release: ((value: Response) => void) | undefined
      let started: (() => void) | undefined
      const began = new Promise<void>((resolve) => {
        started = resolve
      })
      const fetchImpl: typeof fetch = async (_input, init) => {
        started?.()
        return await new Promise<Response>((resolve, reject) => {
          release = resolve
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
      }
      return {
        fetchImpl,
        began,
        finish: () => release?.(jsonResponse({ key: API_KEY }))
      }
    }

    const completeLogin = async (session: OpenRouterSession) => {
      const pending = session.signIn({ timeoutMs: 5_000, exchangeTimeoutMs: 5_000 })
      return pending
    }

    const cancelledStore = memoryStore()
    const cancelledExchange = startHangingExchange()
    const cancelled = new OpenRouterSession({
      store: cancelledStore,
      fetchImpl: cancelledExchange.fetchImpl,
      openExternal: async (url) => {
        const parsed = new URL(url)
        await fetch(`${parsed.searchParams.get('callback_url')}?code=${AUTH_CODE}&state=${parsed.searchParams.get('state')}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 })
    })
    const cancelledPending = completeLogin(cancelled)
    await cancelledExchange.began
    cancelled.cancelSignIn()
    cancelledExchange.finish()
    await expect(cancelledPending).rejects.toThrow(/취소|중단/)
    expect(cancelledStore.hasKey()).toBe(false)

    const disconnectedStore = memoryStore()
    const disconnectedExchange = startHangingExchange()
    const disconnected = new OpenRouterSession({
      store: disconnectedStore,
      fetchImpl: disconnectedExchange.fetchImpl,
      openExternal: async (url) => {
        const parsed = new URL(url)
        await fetch(`${parsed.searchParams.get('callback_url')}?code=${AUTH_CODE}&state=${parsed.searchParams.get('state')}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 })
    })
    const disconnectedPending = completeLogin(disconnected)
    await disconnectedExchange.began
    disconnected.disconnect()
    disconnectedExchange.finish()
    await expect(disconnectedPending).rejects.toThrow(/취소|중단/)
    expect(disconnectedStore.hasKey()).toBe(false)

    const supersededStore = memoryStore()
    let exchangeCount = 0
    let releaseFirst: ((value: Response) => void) | undefined
    let firstStarted: (() => void) | undefined
    const firstBegan = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    const superseded = new OpenRouterSession({
      store: supersededStore,
      fetchImpl: async () => {
        exchangeCount += 1
        if (exchangeCount === 1) {
          firstStarted?.()
          return await new Promise<Response>((resolve) => {
            releaseFirst = resolve
          })
        }
        return jsonResponse({ key: `${API_KEY}-second` })
      },
      openExternal: async (url) => {
        const parsed = new URL(url)
        await fetch(`${parsed.searchParams.get('callback_url')}?code=${AUTH_CODE}&state=${parsed.searchParams.get('state')}`)
      },
      startListener: (options) => startLoopbackListener({ ...options, preferredPort: 0 })
    })
    const firstPending = superseded.signIn({ timeoutMs: 5_000, exchangeTimeoutMs: 5_000 })
    await firstBegan
    const second = await superseded.signIn({ timeoutMs: 5_000, exchangeTimeoutMs: 5_000 })
    expect(second.connected).toBe(true)
    releaseFirst?.(jsonResponse({ key: API_KEY }))
    await expect(firstPending).rejects.toThrow(/취소|중단/)
    expect(supersededStore.getKey()).toContain('enc:')
    expect(Buffer.from(supersededStore.getKey().slice(4), 'base64').toString('utf8')).toBe(`${API_KEY}-second`)
  })
})

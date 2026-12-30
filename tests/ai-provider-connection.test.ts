import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../src/shared/types'
import { listProviderModels, testProviderConnection } from '../src/shared/ai/connection'
import { createTimeoutController } from '../src/shared/ai/abort'
import { streamChat } from '../src/shared/ai/providers'
import { validateOllamaBaseUrl } from '../src/shared/ai/ollama-url'
import { normalizeOpenAiCompatBaseUrl } from '../src/shared/ai/http-url'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function settings(patch: Partial<AiSettings>): AiSettings {
  return { ...DEFAULT_AI_SETTINGS, ...patch }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function mockFetch(impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = vi.fn(async (input, init) => impl(input, init)) as typeof fetch
}

function sseResponse(chunks: string[], hang = false): { response: Response; cancelled: () => boolean } {
  let cancelled = false
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      if (!hang) controller.close()
    },
    cancel() {
      cancelled = true
    }
  })
  return {
    response: new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    cancelled: () => cancelled
  }
}

async function collect(gen: AsyncGenerator<{ type: string; text?: string; error?: string }>) {
  const out: Array<{ type: string; text?: string; error?: string }> = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

describe('AI provider connection, models, and SSE recovery', () => {
  it('tests all five required providers successfully and reports latency', async () => {
    mockFetch(async (input) => {
      const url = String(input)
      if (url.includes('/api/tags')) return jsonResponse({ models: [{ name: 'llama3.2' }] })
      if (url.includes('generativelanguage.googleapis.com')) return jsonResponse({ models: [{ name: 'models/gemini-2.0-flash' }] })
      return jsonResponse({ data: [{ id: 'ok-model' }] })
    })

    const cases: Array<{ settings: AiSettings; keys: Record<string, string> }> = [
      { settings: settings({ provider: 'openai' }), keys: { openai: 'sk-test' } },
      { settings: settings({ provider: 'anthropic' }), keys: { anthropic: 'anth-test' } },
      { settings: settings({ provider: 'gemini' }), keys: { gemini: 'gem-test' } },
      { settings: settings({ provider: 'ollama', ollamaBaseUrl: 'http://localhost:11434' }), keys: {} },
      { settings: settings({ provider: 'openai-compat', customBaseUrl: 'https://llm.example.com/v1' }), keys: { custom: 'compat-test' } }
    ]

    for (const item of cases) {
      const result = await testProviderConnection(item.settings, item.keys)
      expect(result.ok).toBe(true)
      expect(result.latencyMs).toBeGreaterThanOrEqual(0)
      expect(result.message).toMatch(/연결 성공 \(\d+ms\)/)
    }
  })

  it('maps provider HTTP failures to Korean messages', async () => {
    const cases: Array<[number, RegExp]> = [
      [401, /API 키/],
      [403, /권한/],
      [404, /모델 또는 엔드포인트/],
      [429, /요청 한도/]
    ]
    for (const [status, pattern] of cases) {
      mockFetch(async () => jsonResponse({ error: 'nope' }, status))
      const result = await testProviderConnection(settings({ provider: 'openai' }), { openai: 'bad' })
      expect(result.ok).toBe(false)
      expect(result.message).toMatch(pattern)
    }
  })

  it('reports Ollama connection refused and timeout in Korean', async () => {
    mockFetch(async () => {
      const error = new TypeError('fetch failed')
      ;(error as { cause?: { code: string } }).cause = { code: 'ECONNREFUSED' }
      throw error
    })
    const refused = await testProviderConnection(settings({ provider: 'ollama' }), {})
    expect(refused.ok).toBe(false)
    expect(refused.message).toMatch(/Ollama 서버가 실행 중이 아니거나 연결이 거부/)

    mockFetch((_input, init) => {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    vi.useFakeTimers()
    const pending = testProviderConnection(settings({ provider: 'openai' }), { openai: 'sk-test' })
    await vi.advanceTimersByTimeAsync(10_000)
    const timedOut = await pending
    expect(timedOut.ok).toBe(false)
    expect(timedOut.message).toMatch(/시간/)
  })

  it('blocks non-http schemes and metadata IPs for Ollama and Custom Base URL', async () => {
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    expect(() => validateOllamaBaseUrl('file:///etc/passwd')).toThrow(/http/)
    expect(() => validateOllamaBaseUrl('http://169.254.169.254/latest')).toThrow(/169\.254/)
    expect(() => normalizeOpenAiCompatBaseUrl('javascript:alert(1)')).toThrow(/http/)
    expect(() => normalizeOpenAiCompatBaseUrl('http://169.254.169.254/v1')).toThrow(/169\.254/)

    const ollama = await testProviderConnection(settings({ provider: 'ollama', ollamaBaseUrl: 'http://169.254.169.254:11434' }), {})
    const custom = await testProviderConnection(
      settings({ provider: 'openai-compat', customBaseUrl: 'https://169.254.1.1/v1' }),
      { custom: 'k' }
    )
    expect(ollama.ok).toBe(false)
    expect(custom.ok).toBe(false)
    expect(ollama.message).toMatch(/169\.254/)
    expect(custom.message).toMatch(/169\.254/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('lists Ollama /api/tags and OpenAI-compatible /v1/models, with manual fallback on failure', async () => {
    mockFetch(async (input) => {
      const url = String(input)
      if (url === 'http://localhost:11434/api/tags') return jsonResponse({ models: [{ name: 'llama3.2' }, { name: 'qwen2.5' }] })
      if (url === 'https://llm.example.com/v1/models') return jsonResponse({ data: [{ id: 'custom-a' }, { id: 'custom-b' }] })
      return jsonResponse({ error: 'missing' }, 500)
    })

    const ollama = await listProviderModels(settings({ provider: 'ollama' }), {})
    expect(ollama.ok).toBe(true)
    expect(ollama.models).toEqual(['llama3.2', 'qwen2.5'])

    const compat = await listProviderModels(
      settings({ provider: 'openai-compat', customBaseUrl: 'https://llm.example.com' }),
      { custom: 'k' }
    )
    expect(compat.ok).toBe(true)
    expect(compat.models).toEqual(['custom-a', 'custom-b'])

    const failed = await listProviderModels(settings({ provider: 'openai' }), { openai: 'sk-test' })
    expect(failed.ok).toBe(false)
    expect(failed.models).toEqual([])
    expect(failed.error).toBeTruthy()
  })

  it('yields each OpenAI-compatible SSE text delta once', async () => {
    mockFetch(async () => {
      const { response } = sseResponse([
        'data: {"choices":[{"delta":{"content":"참"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"고"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" 자료의"}}]}\n\n',
        'data: [DONE]\n\n'
      ])
      return response
    })
    const chunks = await collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }])
    )
    expect(chunks.filter((chunk) => chunk.type === 'text').map((chunk) => chunk.text)).toEqual(['참', '고', ' 자료의'])
  })

  it('rolls back SSE cancel, timeout, and 429 while cleaning AbortController resources', async () => {
    const hanging = sseResponse(['data: {"choices":[{"delta":{"content":"부분"}}]}\n\n'], true)
    mockFetch(async () => hanging.response)
    const controller = new AbortController()
    const iterator = streamChat(
      settings({ provider: 'openai', openaiModel: 'gpt-4o-mini' }),
      { openai: 'sk-test' },
      [{ role: 'user', content: '안녕' }],
      { signal: controller.signal, timeoutMs: 5_000 }
    )
    const first = await iterator.next()
    expect(first.value).toMatchObject({ type: 'text', text: '부분' })
    controller.abort()
    const rest: Array<{ type: string; error?: string }> = []
    for await (const chunk of iterator) rest.push(chunk)
    expect(rest.at(-1)).toMatchObject({ type: 'error' })
    expect(rest.at(-1)?.error).toMatch(/취소/)
    expect(hanging.cancelled()).toBe(true)
    expect(controller.signal.aborted).toBe(true)

    mockFetch((_input, init) => {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    vi.useFakeTimers()
    const timeoutPending = collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }], { timeoutMs: 40 })
    )
    await vi.advanceTimersByTimeAsync(40)
    const timedOut = await timeoutPending
    expect(timedOut.at(-1)?.error).toMatch(/시간/)
    vi.useRealTimers()

    mockFetch(async () => jsonResponse({ error: 'rate' }, 429))
    const limited = await collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }])
    )
    expect(limited).toEqual([{ type: 'error', error: expect.stringMatching(/요청 한도/) }])

    const timeout = createTimeoutController(20)
    const parent = new AbortController()
    const nested = createTimeoutController(1_000, parent.signal)
    nested.cleanup()
    timeout.cleanup()
    parent.abort()
    expect(nested.signal.aborted).toBe(false)
  })
})

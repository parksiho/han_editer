import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../src/shared/types'
import { listProviderModels, testProviderConnection } from '../src/shared/ai/connection'
import { streamChat } from '../src/shared/ai/providers'
import { ollamaEndpoint, validateOllamaBaseUrl } from '../src/shared/ai/ollama-url'
import {
  OLLAMA_NUM_CTX_CAP,
  OLLAMA_SHOW_CONCURRENCY,
  chooseOllamaNumCtx,
  clipOllamaErrorDetail,
  estimateOllamaInputTokens,
  koreanOllamaFailure,
  ollamaModelsMatch,
  parseOllamaToolArguments
} from '../src/shared/ai/ollama'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

function settings(patch: Partial<AiSettings> = {}): AiSettings {
  return { ...DEFAULT_AI_SETTINGS, provider: 'ollama', ollamaBaseUrl: 'http://localhost:11434', ollamaModel: 'llama3.2', ...patch }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function ndjsonResponse(lines: string[], status = 200): Response {
  return new Response(lines.join(''), { status, headers: { 'Content-Type': 'application/x-ndjson' } })
}

function mockFetch(impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = vi.fn(async (input, init) => impl(input, init)) as typeof fetch
}

async function collect(gen: AsyncGenerator<{ type: string; text?: string; error?: string; toolName?: string; toolArgs?: Record<string, unknown> }>) {
  const out: Array<{ type: string; text?: string; error?: string; toolName?: string; toolArgs?: Record<string, unknown> }> = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

describe('Ollama chat 400 investigation and recovery', () => {
  it('strips a duplicated /api suffix and treats model and model:latest as the same', () => {
    expect(validateOllamaBaseUrl('http://localhost:11434/api')).toBe('http://localhost:11434/api')
    expect(ollamaEndpoint('http://localhost:11434/api', '/api/chat')).toBe('http://localhost:11434/api/chat')
    expect(ollamaEndpoint('http://localhost:11434', '/api/tags')).toBe('http://localhost:11434/api/tags')
    expect(ollamaModelsMatch('llama3.2', 'llama3.2:latest')).toBe(true)
    expect(ollamaModelsMatch('qwen2.5:7b', 'qwen2.5')).toBe(false)
  })

  it('sends trimmed model, string roles/content, tools, and a fitted num_ctx', async () => {
    const bodies: unknown[] = []
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url === 'http://localhost:11434/api/show') {
        return jsonResponse({
          capabilities: ['completion', 'tools'],
          model_info: { 'llama.context_length': 131072 }
        })
      }
      if (url === 'http://localhost:11434/api/chat') {
        bodies.push(JSON.parse(String(init?.body)))
        return ndjsonResponse([
          '{"message":{"role":"assistant","thinking":"속으로 생각","content":""},"done":false}\n',
          '{"message":{"role":"assistant","content":"안녕하세요"},"done":false}\n',
          '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"replace_text","arguments":{"nodeId":"n1","oldText":"a","newText":"b"}}}]},"done":true}\n'
        ])
      }
      return jsonResponse({ error: 'missing' }, 500)
    })

    const chunks = await collect(
      streamChat(settings({ ollamaModel: '  llama3.2  ' }), {}, [
        { role: 'system', content: '시스템' },
        { role: 'user', content: '안녕' }
      ])
    )

    expect(bodies).toHaveLength(1)
    const body = bodies[0] as {
      model: string
      stream: boolean
      messages: Array<{ role: string; content: unknown; images?: unknown }>
      tools?: unknown[]
      options?: { num_ctx?: number }
    }
    expect(body.model).toBe('llama3.2')
    expect(body.stream).toBe(true)
    expect(body.messages).toEqual([
      { role: 'system', content: '시스템' },
      { role: 'user', content: '안녕' }
    ])
    expect(body.messages.every((message) => typeof message.content === 'string' && !('images' in message))).toBe(true)
    expect(body.tools?.length).toBeGreaterThan(0)
    expect(body.options?.num_ctx).toBeGreaterThanOrEqual(4096)
    expect(body.options?.num_ctx).toBeLessThanOrEqual(OLLAMA_NUM_CTX_CAP)
    expect(chunks.some((chunk) => chunk.type === 'text' && chunk.text === '안녕하세요')).toBe(true)
    expect(chunks.some((chunk) => chunk.type === 'text' && chunk.text === '속으로 생각')).toBe(false)
    expect(chunks).toContainEqual({
      type: 'tool',
      toolName: 'replace_text',
      toolArgs: { nodeId: 'n1', oldText: 'a', newText: 'b' }
    })
    expect(chunks.at(-1)?.type).toBe('done')
  })

  it('parses string tool arguments and retries without tools after a tools 400', async () => {
    expect(parseOllamaToolArguments('{"nodeId":"n2"}')).toEqual({ nodeId: 'n2' })
    const bodies: Array<{ tools?: unknown }> = []
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/show')) return jsonResponse({ error: 'legacy show' }, 500)
      if (url.endsWith('/api/chat')) {
        const body = JSON.parse(String(init?.body)) as { tools?: unknown }
        bodies.push(body)
        if (body.tools) {
          return jsonResponse({ error: 'registry.ollama.ai/library/llama3.2:latest does not support tools' }, 400)
        }
        return ndjsonResponse(['{"message":{"role":"assistant","content":"텍스트만"},"done":true}\n'])
      }
      return jsonResponse({ error: 'missing' }, 500)
    })

    const chunks = await collect(streamChat(settings(), {}, [{ role: 'user', content: '수정해줘' }]))
    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.tools).toBeTruthy()
    expect(bodies[1]?.tools).toBeUndefined()
    expect(chunks.some((chunk) => chunk.type === 'text' && chunk.text === '텍스트만')).toBe(true)

    bodies.length = 0
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/show')) return jsonResponse({ capabilities: ['completion'] })
      if (url.endsWith('/api/chat')) {
        bodies.push(JSON.parse(String(init?.body)) as { tools?: unknown })
        return ndjsonResponse(['{"message":{"role":"assistant","content":"도구 없이"},"done":true}\n'])
      }
      return jsonResponse({ error: 'missing' }, 500)
    })
    const skipped = await collect(streamChat(settings(), {}, [{ role: 'user', content: '수정해줘' }]))
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.tools).toBeUndefined()
    expect(skipped.some((chunk) => chunk.type === 'text' && chunk.text === '도구 없이')).toBe(true)
  })

  it('shows clipped Ollama error details and Korean guidance for chat, empty, and missing models', async () => {
    expect(clipOllamaErrorDetail('x'.repeat(400)).length).toBeLessThanOrEqual(180)
    expect(koreanOllamaFailure(400, '"nomic-embed" does not support chat')).toMatch(/채팅을 지원하지 않습니다/)
    expect(koreanOllamaFailure(400, 'model is required')).toMatch(/모델 이름이 비어/)
    expect(koreanOllamaFailure(404, "model 'missing' not found")).toMatch(/찾을 수 없습니다/)

    mockFetch(async (input) => {
      const url = String(input)
      if (url.endsWith('/api/show')) return jsonResponse({ error: 'nope' }, 404)
      return jsonResponse({ error: '"bert" does not support chat' }, 400)
    })
    const chatUnsupported = await collect(streamChat(settings({ ollamaModel: 'bert' }), {}, [{ role: 'user', content: '안녕' }]))
    expect(chatUnsupported.at(-1)?.error).toMatch(/채팅을 지원하지 않습니다/)

    const emptyModel = await collect(streamChat(settings({ ollamaModel: '   ' }), {}, [{ role: 'user', content: '안녕' }]))
    expect(emptyModel.at(-1)?.error).toMatch(/모델 이름이 비어/)

    mockFetch(async (input) => {
      if (String(input).endsWith('/api/show')) return jsonResponse({ error: 'missing' }, 404)
      return jsonResponse({ error: "model 'ghost' not found" }, 404)
    })
    const missing = await collect(streamChat(settings({ ollamaModel: 'ghost' }), {}, [{ role: 'user', content: '안녕' }]))
    expect(missing.at(-1)?.error).toMatch(/찾을 수 없습니다/)
    expect(missing.at(-1)?.error).toMatch(/ghost/)
  })

  it('surfaces a mid-stream Ollama error field', async () => {
    mockFetch(async (input) => {
      if (String(input).endsWith('/api/show')) return jsonResponse({ capabilities: ['completion'] })
      return ndjsonResponse([
        '{"message":{"role":"assistant","content":"부분"},"done":false}\n',
        '{"error":"an error was encountered while running the model"}\n'
      ])
    })
    const chunks = await collect(streamChat(settings(), {}, [{ role: 'user', content: '안녕' }]))
    expect(chunks.some((chunk) => chunk.type === 'text' && chunk.text === '부분')).toBe(true)
    expect(chunks.at(-1)?.type).toBe('error')
    expect(chunks.at(-1)?.error).toMatch(/스트리밍 중 오류/)
    expect(chunks.at(-1)?.error).toMatch(/error was encountered/)
  })

  it('filters embedding models when capabilities are known and keeps the old list otherwise', async () => {
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url === 'http://localhost:11434/api/tags') {
        return jsonResponse({
          models: [
            { name: 'llama3.2', capabilities: ['completion'] },
            { name: 'nomic-embed', capabilities: ['embedding'] }
          ]
        })
      }
      return jsonResponse({ error: `unexpected ${url} ${init?.method}` }, 500)
    })
    const filtered = await listProviderModels(settings(), {})
    expect(filtered.ok).toBe(true)
    expect(filtered.models).toEqual(['llama3.2'])

    let inFlight = 0
    let maxInFlight = 0
    mockFetch(async (input) => {
      const url = String(input)
      if (url === 'http://localhost:11434/api/tags') {
        return jsonResponse({
          models: Array.from({ length: 8 }, (_, i) => ({ name: `model-${i}` }))
        })
      }
      if (url === 'http://localhost:11434/api/show') {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 20))
        inFlight -= 1
        return jsonResponse({ capabilities: ['completion'] })
      }
      return jsonResponse({ error: 'missing' }, 500)
    })
    const shown = await listProviderModels(settings(), {})
    expect(shown.models).toHaveLength(8)
    expect(maxInFlight).toBeLessThanOrEqual(OLLAMA_SHOW_CONCURRENCY)

    mockFetch(async (input) => {
      if (String(input) === 'http://localhost:11434/api/tags') {
        return jsonResponse({ models: [{ name: 'llama3.2' }, { name: 'legacy-embed' }] })
      }
      return jsonResponse({ error: 'show failed' }, 500)
    })
    const legacy = await listProviderModels(settings(), {})
    expect(legacy.ok).toBe(true)
    expect(legacy.models).toEqual(['llama3.2', 'legacy-embed'])
  })

  it('checks the selected model exists and can chat during the connection test', async () => {
    mockFetch(async (input) => {
      const url = String(input)
      if (url === 'http://localhost:11434/api/tags') {
        return jsonResponse({ models: [{ name: 'llama3.2:latest' }, { name: 'nomic-embed' }] })
      }
      if (url === 'http://localhost:11434/api/show') {
        return jsonResponse({ capabilities: ['completion'] })
      }
      return jsonResponse({ error: 'missing' }, 500)
    })
    const ok = await testProviderConnection(settings({ ollamaModel: 'llama3.2' }), {})
    expect(ok.ok).toBe(true)

    mockFetch(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'llama3.2:latest' }] })
      if (url.endsWith('/api/show')) {
        const body = JSON.parse(String(init?.body)) as { model: string }
        if (body.model.includes('nomic')) return jsonResponse({ capabilities: ['embedding'] })
        return jsonResponse({ capabilities: ['completion'] })
      }
      return jsonResponse({ error: 'missing' }, 500)
    })
    const missing = await testProviderConnection(settings({ ollamaModel: 'ghost' }), {})
    expect(missing.ok).toBe(false)
    expect(missing.message).toMatch(/서버에 없습니다/)

    const embedMissing = await testProviderConnection(settings({ ollamaModel: 'nomic-embed' }), {})
    expect(embedMissing.ok).toBe(false)
    expect(embedMissing.message).toMatch(/서버에 없습니다/)

    mockFetch(async (input) => {
      if (String(input).endsWith('/api/tags')) {
        return jsonResponse({ models: [{ name: 'nomic-embed', capabilities: ['embedding'] }] })
      }
      return jsonResponse({ error: 'missing' }, 500)
    })
    const embedKnown = await testProviderConnection(settings({ ollamaModel: 'nomic-embed' }), {})
    expect(embedKnown.ok).toBe(false)
    expect(embedKnown.message).toMatch(/채팅을 지원하지 않습니다/)
  })

  it('sizes num_ctx from input length without exceeding the model max or the cap', () => {
    const small = chooseOllamaNumCtx(estimateOllamaInputTokens([{ role: 'user', content: '안녕' }]), 131072)
    expect(small).toBe(4096)
    const long = '가'.repeat(20_000)
    const fitted = chooseOllamaNumCtx(estimateOllamaInputTokens([{ role: 'user', content: long }]), 131072)
    expect(fitted).toBeGreaterThan(4096)
    expect(fitted).toBeLessThanOrEqual(OLLAMA_NUM_CTX_CAP)
    expect(chooseOllamaNumCtx(100_000, 8192)).toBe(8192)
    expect(chooseOllamaNumCtx(100_000, 262144)).toBe(OLLAMA_NUM_CTX_CAP)
  })
})

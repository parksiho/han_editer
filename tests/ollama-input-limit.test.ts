import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../src/shared/types'
import { wrapReferenceData } from '../src/shared/ai/prompt'
import { streamChat } from '../src/shared/ai/providers'
import { mergeAiSettings, normalizeAiSettings, normalizeOllamaInputLimit } from '../src/shared/ai/settings'
import {
  fitOllamaChatMessages,
  includedOllamaReferenceText,
  reduceOllamaReferencesForRetry
} from '../src/shared/ai/ollama-budget'
import {
  OLLAMA_ASCII_TOKENS_PER_CHAR,
  OLLAMA_AUTO_NUM_CTX_CAP,
  OLLAMA_DIGIT_SYMBOL_TOKENS_PER_CHAR,
  OLLAMA_KOREAN_TOKENS_PER_CHAR,
  OLLAMA_NUM_CTX_STEPS,
  chooseOllamaNumCtx,
  estimateOllamaTokens,
  ollamaInputBudgetTokens,
  rememberOllamaAutoNumCtx,
  rememberedOllamaAutoNumCtx,
  resetOllamaAutoNumCtxMemory
} from '../src/shared/ai/ollama'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  resetOllamaAutoNumCtxMemory()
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

async function collect(gen: AsyncGenerator<{ type: string; text?: string; error?: string }>) {
  const out: Array<{ type: string; text?: string; error?: string }> = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

describe('Ollama input limit and token estimate', () => {
  it('estimates Korean and ASCII tokens close to measured rates with a small margin', () => {
    expect(OLLAMA_KOREAN_TOKENS_PER_CHAR).toBeGreaterThanOrEqual(0.7)
    expect(OLLAMA_KOREAN_TOKENS_PER_CHAR).toBeLessThanOrEqual(1)
    expect(OLLAMA_ASCII_TOKENS_PER_CHAR).toBeGreaterThanOrEqual(0.3)
    expect(OLLAMA_ASCII_TOKENS_PER_CHAR).toBeLessThanOrEqual(0.4)

    const korean = '가'.repeat(50_000)
    const koreanEstimate = estimateOllamaTokens(korean)
    expect(koreanEstimate / korean.length).toBeGreaterThanOrEqual(0.7)
    expect(koreanEstimate / korean.length).toBeLessThanOrEqual(1)
    expect(koreanEstimate).toBeGreaterThan(24_000)
    expect(koreanEstimate).toBeLessThan(50_000)

    const ascii = 'a'.repeat(10_000)
    const asciiEstimate = estimateOllamaTokens(ascii)
    expect(asciiEstimate / ascii.length).toBeGreaterThanOrEqual(0.3)
    expect(asciiEstimate / ascii.length).toBeLessThanOrEqual(0.4)

    const spaced = 'hello world '.repeat(500)
    expect(estimateOllamaTokens(spaced) / spaced.length).toBeGreaterThanOrEqual(0.3)
    expect(estimateOllamaTokens(spaced) / spaced.length).toBeLessThanOrEqual(0.4)
  })

  it('counts digits and table punctuation near one token each so numeric CSV/xlsx estimates stay conservative', () => {
    expect(OLLAMA_DIGIT_SYMBOL_TOKENS_PER_CHAR).toBe(1)
    expect(estimateOllamaTokens('0123456789')).toBe(10)
    expect(estimateOllamaTokens('|,;:+-/%()[]{}')).toBe(14)

    const csv = [
      '항목,1월,2월,3월,합계',
      ...Array.from({ length: 200 }, (_, i) => `행${i + 1},${1000 + i},${2000 + i},${3000 + i},${6000 + i * 3}`)
    ].join('\n')
    const markdownTable = [
      '| 구분 | 값1 | 값2 | 비율 |',
      '| --- | --- | --- | --- |',
      ...Array.from({ length: 120 }, (_, i) => `| 지표${i + 1} | ${10_000 + i} | ${20_000 + i} | ${((i % 90) + 10) / 100} |`)
    ].join('\n')

    for (const table of [csv, markdownTable]) {
      let lettersOrSpace = 0
      let digitsOrSymbols = 0
      let wide = 0
      for (const char of table) {
        const code = char.codePointAt(0) ?? 0
        if (code > 0x7f) wide += 1
        else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
          lettersOrSpace += 1
        } else digitsOrSymbols += 1
      }
      const conservativeFloor = Math.ceil(wide * 0.7 + lettersOrSpace * 0.3 + digitsOrSymbols * 1)
      const estimate = estimateOllamaTokens(table)
      const oldAsciiEstimate = Math.ceil(table.length * 0.35)
      expect(estimate).toBeGreaterThanOrEqual(conservativeFloor)
      expect(estimate).toBeGreaterThanOrEqual(digitsOrSymbols)
      expect(estimate / oldAsciiEstimate).toBeGreaterThan(1.8)
    }
  })

  it('normalizes missing or invalid input limits to auto and keeps other settings', () => {
    expect(normalizeOllamaInputLimit(undefined)).toBe('auto')
    expect(normalizeOllamaInputLimit('')).toBe('auto')
    expect(normalizeOllamaInputLimit('256k')).toBe('auto')
    expect(normalizeOllamaInputLimit(123)).toBe('auto')
    expect(normalizeOllamaInputLimit(65536)).toBe(65536)
    expect(normalizeOllamaInputLimit('131072')).toBe(131072)

    const missing = normalizeAiSettings({ provider: 'ollama', ollamaModel: 'llama3.2', openaiModel: 'keep-openai' })
    expect(missing.ollamaInputLimit).toBe('auto')
    expect(missing.openaiModel).toBe('keep-openai')
    expect(missing.ollamaModel).toBe('llama3.2')

    const invalid = normalizeAiSettings({ ollamaInputLimit: 'huge' as unknown as AiSettings['ollamaInputLimit'], anthropicModel: 'keep-claude' })
    expect(invalid.ollamaInputLimit).toBe('auto')
    expect(invalid.anthropicModel).toBe('keep-claude')

    const merged = mergeAiSettings(
      { ...DEFAULT_AI_SETTINGS, openaiModel: 'keep-openai', ollamaInputLimit: 65536, customModel: 'keep-custom' },
      { ollamaInputLimit: 131072 }
    )
    expect(merged.ollamaInputLimit).toBe(131072)
    expect(merged.openaiModel).toBe('keep-openai')
    expect(merged.customModel).toBe('keep-custom')
  })

  it('pins auto num_ctx to steps, remembers a raised step, and caps a 1M model', () => {
    expect(chooseOllamaNumCtx(100, 1_048_576)).toBe(4096)
    expect(OLLAMA_NUM_CTX_STEPS).toContain(chooseOllamaNumCtx(12_000, 1_048_576))
    expect(chooseOllamaNumCtx(80_000, 1_048_576)).toBe(OLLAMA_AUTO_NUM_CTX_CAP)

    rememberOllamaAutoNumCtx('llama3.2', 16384)
    expect(rememberedOllamaAutoNumCtx('llama3.2:latest')).toBe(16384)
    expect(chooseOllamaNumCtx(100, 131072, undefined, { inputLimit: 'auto', rememberedNumCtx: 16384 })).toBe(16384)
    expect(chooseOllamaNumCtx(100, 131072, undefined, { inputLimit: 65536 })).toBe(65536)
    expect(chooseOllamaNumCtx(100, 32768, undefined, { inputLimit: 131072 })).toBe(32768)
    expect(ollamaInputBudgetTokens(65536)).toBeGreaterThan(ollamaInputBudgetTokens(32768))
    expect(ollamaInputBudgetTokens(131072)).toBeGreaterThan(ollamaInputBudgetTokens(65536))
  })

  it('applies a saved 64K limit to num_ctx and the input budget', async () => {
    const bodies: Array<{ options?: { num_ctx?: number }; messages: Array<{ role: string; content: string }> }> = []
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/show')) {
        return jsonResponse({ capabilities: ['completion', 'tools'], model_info: { 'llama.context_length': 131072 } })
      }
      if (url.endsWith('/api/ps')) return jsonResponse({ models: [] })
      if (url.endsWith('/api/chat')) {
        bodies.push(JSON.parse(String(init?.body)) as (typeof bodies)[number])
        return ndjsonResponse(['{"message":{"role":"assistant","content":"ok"},"done":true}\n'])
      }
      return jsonResponse({ error: 'missing' }, 500)
    })

    const longRef = Array.from({ length: 900 }, (_, i) => `관련 참고 문단 ${i + 1}입니다. 과제 수행 배경과 범위를 설명합니다.`).join('\n\n')
    await collect(
      streamChat(settings({ ollamaInputLimit: 'auto' }), {}, [
        { role: 'system', content: '시스템' },
        { role: 'user', content: `과제명을 채워 주세요\n\n${wrapReferenceData(longRef)}` }
      ])
    )
    const autoChars = includedOllamaReferenceText(bodies[0]?.messages ?? []).length
    bodies.length = 0
    await collect(
      streamChat(settings({ ollamaInputLimit: 65536 }), {}, [
        { role: 'system', content: '시스템' },
        { role: 'user', content: `과제명을 채워 주세요\n\n${wrapReferenceData(longRef)}` }
      ])
    )
    expect(bodies[0]?.options?.num_ctx).toBe(65536)
    const wideChars = includedOllamaReferenceText(bodies[0]?.messages ?? []).length
    expect(wideChars).toBeGreaterThan(autoChars)
  })

  it('retries once with shorter references after a context overflow and skips retry when cancelled or irreducible', async () => {
    const overflow = 'the prompt is longer than the context length currently available to the model'
    const bodies: Array<{ messages: Array<{ role: string; content: string }> }> = []
    mockFetch(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/show')) {
        return jsonResponse({ capabilities: ['completion', 'tools'], model_info: { 'llama.context_length': 32768 } })
      }
      if (url.endsWith('/api/ps')) return jsonResponse({ models: [] })
      if (url.endsWith('/api/chat')) {
        bodies.push(JSON.parse(String(init?.body)) as (typeof bodies)[number])
        if (bodies.length === 1) return jsonResponse({ error: overflow }, 400)
        return ndjsonResponse(['{"message":{"role":"assistant","content":"재시도 성공"},"done":true}\n'])
      }
      return jsonResponse({ error: 'missing' }, 500)
    })

    const reference = `과제명 샘플 EMS 구축 과제\n\n${'관련 참고 문장입니다. '.repeat(400)}`
    const chunks = await collect(
      streamChat(settings(), {}, [
        { role: 'system', content: '시스템' },
        { role: 'user', content: `과제명을 채워 주세요\n\n${wrapReferenceData(reference)}` }
      ])
    )
    expect(bodies).toHaveLength(2)
    const firstRef = includedOllamaReferenceText(bodies[0]?.messages ?? [])
    const secondRef = includedOllamaReferenceText(bodies[1]?.messages ?? [])
    expect(secondRef.length).toBeLessThan(firstRef.length)
    expect(chunks.filter((chunk) => chunk.type === 'text' && chunk.text === '재시도 성공')).toHaveLength(1)
    expect(chunks.at(-1)?.type).toBe('done')

    bodies.length = 0
    mockFetch(async (input) => {
      if (String(input).endsWith('/api/show')) return jsonResponse({ capabilities: ['completion'] })
      if (String(input).endsWith('/api/chat')) {
        bodies.push({ messages: [] })
        return jsonResponse({ error: overflow }, 400)
      }
      return jsonResponse({ models: [] })
    })
    const noRef = await collect(streamChat(settings(), {}, [{ role: 'user', content: '안녕' }]))
    expect(bodies).toHaveLength(1)
    expect(noRef.at(-1)?.error).toMatch(/컨텍스트 길이/)

    const fitted = fitOllamaChatMessages([{ role: 'user', content: '안녕' }], 2000)
    expect(reduceOllamaReferencesForRetry([{ role: 'user', content: '안녕' }], fitted, 2000)).toBeNull()

    bodies.length = 0
    const controller = new AbortController()
    mockFetch(async (input) => {
      if (String(input).endsWith('/api/show')) return jsonResponse({ capabilities: ['completion', 'tools'] })
      if (String(input).endsWith('/api/chat')) {
        bodies.push({ messages: [] })
        controller.abort()
        return jsonResponse({ error: overflow }, 400)
      }
      return jsonResponse({ models: [] })
    })
    const cancelled = await collect(
      streamChat(
        settings(),
        {},
        [{ role: 'user', content: `과제명을 채워 주세요\n\n${wrapReferenceData(reference)}` }],
        { signal: controller.signal }
      )
    )
    expect(bodies).toHaveLength(1)
    expect(cancelled.at(-1)?.type).toBe('error')
  })

  it('does not send a second chat after a streamed reply', async () => {
    let chats = 0
    mockFetch(async (input) => {
      if (String(input).endsWith('/api/show')) return jsonResponse({ capabilities: ['completion'] })
      if (String(input).endsWith('/api/chat')) {
        chats += 1
        return ndjsonResponse([
          '{"message":{"role":"assistant","content":"부분"},"done":false}\n',
          '{"error":"the prompt is longer than the context length currently available to the model"}\n'
        ])
      }
      return jsonResponse({ models: [] })
    })
    const chunks = await collect(streamChat(settings(), {}, [{ role: 'user', content: `질문\n\n${wrapReferenceData('참고 자료 본문')}` }]))
    expect(chats).toBe(1)
    expect(chunks.filter((chunk) => chunk.type === 'text')).toHaveLength(1)
    expect(chunks.at(-1)?.type).toBe('error')
  })
})

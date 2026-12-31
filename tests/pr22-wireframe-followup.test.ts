import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS } from '../src/shared/types'
import {
  applyDefaultWireframeChrome,
  isBusinessWireframeScreen,
  isStandaloneWireframeScreen,
  wireframeScreenHasChrome
} from '../src/shared/wireframe/chrome'
import {
  completeWireframeJson,
  isWireframeOutputLimitError,
  sanitizeWireframeValidationFeedback,
  WIREFRAME_FALLBACK_OUTPUT_TOKENS,
  WIREFRAME_MAX_ATTEMPTS,
  WIREFRAME_MAX_OUTPUT_TOKENS
} from '../src/shared/wireframe/complete'
import { sampleLoginWireframeDocument, sampleWireframeDocument } from '../src/shared/wireframe/sample'
import { parseWireframeJson, validateWireframeDocument } from '../src/shared/wireframe/schema'
import { renderWireframeSvg } from '../src/shared/wireframe/svg'
import type { WireframeDocument, WireframeScreen } from '../src/shared/wireframe/schema'

function dashboardWithoutChrome(): WireframeDocument {
  const sample = sampleWireframeDocument()
  const strip = (screen: WireframeScreen): WireframeScreen => {
    const { sidebar: _sidebar, topBar: _topBar, ...rest } = screen
    return rest
  }
  return { existing: strip(sample.existing), changed: strip(sample.changed) }
}

describe('wireframe follow-up chrome, link, and retries', () => {
  it('fills default sidebar and top bar for business screens and leaves standalone login alone', () => {
    const bare = dashboardWithoutChrome()
    expect(isBusinessWireframeScreen(bare.changed)).toBe(true)
    expect(wireframeScreenHasChrome(bare.changed)).toBe(false)
    const filled = applyDefaultWireframeChrome(bare)
    expect(wireframeScreenHasChrome(filled.existing)).toBe(true)
    expect(wireframeScreenHasChrome(filled.changed)).toBe(true)
    expect(filled.changed.sidebar?.logo).toBe('로고')
    expect(filled.changed.topBar?.temperature).toBe(true)
    expect(filled.changed.topBar?.alarm).toBe('알람 0')
    const svg = renderWireframeSvg(filled.changed)
    expect(svg).toContain('사용자명')
    expect(svg).toContain('온도 -')

    const query: WireframeScreen = {
      title: '사용량 조회',
      grid: { cols: 1, rows: 2 },
      cards: [
        { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
        { type: 'table', title: '목록', col: 0, row: 1, colSpan: 1, rowSpan: 1, headers: ['항목'], rows: [['값']] }
      ]
    }
    expect(isBusinessWireframeScreen(query)).toBe(true)
    expect(applyDefaultWireframeChrome({ existing: query, changed: query }).changed.sidebar).toBeTruthy()

    const login = sampleLoginWireframeDocument()
    expect(isStandaloneWireframeScreen(login.changed)).toBe(true)
    const kept = applyDefaultWireframeChrome(login)
    expect(kept.changed.sidebar).toBeUndefined()
    expect(kept.changed.topBar).toBeUndefined()
    expect(renderWireframeSvg(kept.changed)).not.toContain('사용자명')
  })

  it('accepts link parts, rejects HTML link labels, and draws underlined text instead of a button', () => {
    const login = sampleLoginWireframeDocument()
    expect(validateWireframeDocument(login).ok).toBe(true)
    expect(login.changed.cards[0].fields?.some((field) => field.type === 'link' && field.label === '비밀번호 찾기')).toBe(true)

    const html = structuredClone(login)
    html.changed.cards[0].fields![4].label = '<script>alert(1)</script>'
    expect(validateWireframeDocument(html).ok).toBe(false)

    const svg = renderWireframeSvg(login.changed)
    expect(svg).toContain('비밀번호 찾기')
    expect(svg).toContain('text-decoration="underline"')
    expect(svg).not.toMatch(/비밀번호 찾기[\s\S]{0,80}fill="#d9d9d9"/)

    const escaped = structuredClone(login)
    escaped.changed.cards[0].fields![4].label = '비밀번호 & 찾기'
    const parsed = validateWireframeDocument(escaped)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const rendered = renderWireframeSvg(parsed.document.changed)
      expect(rendered).toContain('비밀번호 &amp; 찾기')
      expect(rendered).not.toContain('비밀번호 & 찾기')
    }
  })

  it('strips leftover angle brackets from validation feedback', () => {
    const sanitized = sanitizeWireframeValidationFeedback('기존화면 카드 1 제목 <script>alert(1)</script> 그리고 <미완성')
    expect(sanitized).not.toContain('<')
    expect(sanitized).not.toContain('>')
    expect(sanitized).toContain('기존화면 카드 1 제목')
  })
})

describe('wireframe 400 retry variants', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  function ollamaSettings() {
    return { ...DEFAULT_AI_SETTINGS, provider: 'ollama' as const, ollamaBaseUrl: 'http://localhost:11434', ollamaModel: 'sample-model' }
  }

  it('retries an Ollama 400 without think and lowers num_predict when the limit is exceeded', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let calls = 0
    globalThis.fetch = vi.fn(async (input, init) => {
      if (!String(input).endsWith('/api/chat')) return new Response('{}', { status: 404 })
      calls += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (calls === 1) return new Response('invalid format', { status: 400 })
      if (calls === 2) return new Response('num_predict exceeds maximum', { status: 400 })
      return new Response(JSON.stringify({ message: { content: JSON.stringify(sampleWireframeDocument()) }, done: true, done_reason: 'stop' }), { status: 200 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(result.ok).toBe(true)
    expect(calls).toBe(3)
    expect(bodies[0]?.think).toBe(false)
    expect(bodies[1]?.think).toBeUndefined()
    expect((bodies[1]?.options as { num_predict?: number }).num_predict).toBe(WIREFRAME_MAX_OUTPUT_TOKENS)
    expect(bodies[2]?.think).toBeUndefined()
    expect((bodies[2]?.options as { num_predict?: number }).num_predict).toBe(WIREFRAME_FALLBACK_OUTPUT_TOKENS)
  })

  it('lowers OpenAI max_tokens after a 400 output-limit error and keeps the attempt cap', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let calls = 0
    globalThis.fetch = vi.fn(async (_input, init) => {
      calls += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (calls === 1) return new Response(JSON.stringify({ error: { message: 'max_tokens is too large' } }), { status: 400 })
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(sampleWireframeDocument()) }, finish_reason: 'stop' }]
      }), { status: 200 })
    }) as typeof fetch

    const result = await completeWireframeJson(
      { ...DEFAULT_AI_SETTINGS, provider: 'openai', openaiModel: 'gpt-4o-mini' },
      { openai: 'test-key' },
      '대시보드'
    )
    expect(result.ok).toBe(true)
    expect(calls).toBe(2)
    expect(bodies[0]?.max_tokens).toBe(WIREFRAME_MAX_OUTPUT_TOKENS)
    expect(bodies[1]?.max_tokens).toBe(WIREFRAME_FALLBACK_OUTPUT_TOKENS)
    expect(WIREFRAME_MAX_ATTEMPTS).toBe(3)
  })

  it('detects output-limit 400 bodies', () => {
    expect(isWireframeOutputLimitError(400, 'max_tokens is too large')).toBe(true)
    expect(isWireframeOutputLimitError(400, 'invalid format')).toBe(false)
    expect(isWireframeOutputLimitError(500, 'max_tokens is too large')).toBe(false)
  })

  it('still fills chrome after a successful model response that omitted the frame', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({
        message: { content: JSON.stringify(dashboardWithoutChrome()) },
        done: true,
        done_reason: 'stop'
      }), { status: 200 })
    }) as typeof fetch
    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(parseWireframeJson(result.raw).ok).toBe(true)
      const rawParsed = parseWireframeJson(result.raw)
      if (rawParsed.ok) expect(wireframeScreenHasChrome(rawParsed.document.changed)).toBe(false)
      expect(wireframeScreenHasChrome(result.document.changed)).toBe(true)
    }
  })
})

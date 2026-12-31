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
  isWireframeOllamaRetryable400,
  isWireframeOutputLimitError,
  sanitizeWireframeValidationFeedback,
  WIREFRAME_FALLBACK_OUTPUT_TOKENS,
  WIREFRAME_MAX_ATTEMPTS,
  WIREFRAME_MAX_OUTPUT_TOKENS
} from '../src/shared/wireframe/complete'
import { WIREFRAME_SUGGEST_PROMPT } from '../src/shared/wireframe/prompt'
import { sampleLoginWireframeDocument, sampleWireframeDocument } from '../src/shared/wireframe/sample'
import { matchMarkersToDescription } from '../src/shared/capture/description-check'
import { normalizeWireframeDocument, normalizeWireframeScreen, queryItemsContainSearchAction, screenHasDuplicateQueryButton } from '../src/shared/wireframe/normalize'
import { wireframeDescriptionMarkers } from '../src/shared/wireframe/schema'
import { parseWireframeJson, validateWireframeDocument } from '../src/shared/wireframe/schema'
import { layoutWireframeCards, renderWireframeSvg } from '../src/shared/wireframe/svg'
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

    const loginHistory: WireframeScreen = {
      title: '로그인 이력 조회',
      grid: { cols: 1, rows: 2 },
      cards: [
        { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
        { type: 'table', title: '이력', col: 0, row: 1, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }
      ]
    }
    expect(isStandaloneWireframeScreen(loginHistory)).toBe(false)
    expect(isBusinessWireframeScreen(loginHistory)).toBe(true)
    const historyFilled = applyDefaultWireframeChrome({ existing: loginHistory, changed: loginHistory })
    expect(wireframeScreenHasChrome(historyFilled.changed)).toBe(true)
    expect(renderWireframeSvg(historyFilled.changed)).toContain('사용자명')
  })

  it('normalizes a button card label to title and rejects a button that has both', () => {
    const query = {
      existing: {
        title: '로그인 이력 조회',
        grid: { cols: 1, rows: 2 },
        cards: [
          { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
          { type: 'button', label: '조회', col: 0, row: 1, colSpan: 1, rowSpan: 1 }
        ]
      },
      changed: {
        title: '로그인 이력 조회',
        grid: { cols: 1, rows: 2 },
        cards: [
          { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
          { type: 'button', label: '조회', col: 0, row: 1, colSpan: 1, rowSpan: 1 }
        ]
      }
    }
    const parsed = validateWireframeDocument(query)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.document.changed.cards[1].title).toBe('조회')
      expect(parsed.document.changed.cards[1]).not.toHaveProperty('label')
    }

    const both = structuredClone(query)
    ;(both.changed.cards[1] as { title?: string }).title = '조회'
    const rejected = validateWireframeDocument(both)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.error).toContain('title과 label')

    expect(WIREFRAME_SUGGEST_PROMPT).toContain('버튼 카드는 title')
    expect(WIREFRAME_SUGGEST_PROMPT).toContain('조회 버튼은 조회조건 바 안에만')
    expect(WIREFRAME_SUGGEST_PROMPT).toContain('kpi·표·그래프·진행 막대·조회조건 카드가 하나라도 있으면 업무 화면')
  })

  it('drops a separate query button card, renumbers, and gives leftover height to the table', () => {
    const screen: WireframeScreen = {
      title: '로그인 이력 조회',
      sidebar: { logo: '로고', userName: '사용자명', items: ['대시보드'], selected: 0 },
      topBar: { temperature: true, humidity: true, time: true, alarm: '알람 0' },
      grid: { cols: 1, rows: 3 },
      cards: [
        { type: 'query', n: 1, title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 2, items: ['기간', '사용자'] },
        { type: 'button', n: 2, title: '조회', col: 0, row: 2, colSpan: 1, rowSpan: 1 },
        { type: 'table', n: 3, title: '이력', col: 0, row: 2, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }
      ]
    }
    expect(screenHasDuplicateQueryButton(screen)).toBe(true)
    const normalized = normalizeWireframeDocument({ existing: screen, changed: screen }).changed
    expect(screenHasDuplicateQueryButton(normalized)).toBe(false)
    expect(normalized.cards.map((card) => card.type)).toEqual(['query', 'table'])
    expect(normalized.cards.map((card) => card.n)).toEqual([1, 2])
    expect(normalized.cards[0].rowSpan).toBe(1)

    const boxes = layoutWireframeCards(screen)
    expect(boxes).toHaveLength(2)
    expect(boxes[0].h).toBeLessThan(120)
    expect(boxes[1].y).toBeLessThan(boxes[0].y + boxes[0].h + 12)
    expect(boxes[1].h).toBeGreaterThan(boxes[0].h)
    const svg = renderWireframeSvg(screen)
    expect(svg).toContain('조회조건')
    expect(svg).toContain('이력')
    expect(svg.match(/>조회</g)?.length).toBe(1)
  })

  it('keeps original numbers when nothing was removed and closes gaps by original n order after a removal', () => {
    const kept: WireframeScreen = {
      title: '로그인 이력 조회',
      grid: { cols: 1, rows: 3 },
      cards: [
        { type: 'query', n: 1, title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
        { type: 'button', n: 3, title: '엑셀', col: 0, row: 1, colSpan: 1, rowSpan: 1 },
        { type: 'table', n: 2, title: '이력', col: 0, row: 2, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }
      ]
    }
    expect(normalizeWireframeScreen(kept).cards.map((card) => card.n)).toEqual([1, 3, 2])

    const withDuplicate: WireframeScreen = {
      ...kept,
      cards: [
        { type: 'query', n: 1, title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간'] },
        { type: 'button', n: 2, title: '조회', col: 0, row: 1, colSpan: 1, rowSpan: 1 },
        { type: 'button', n: 4, title: '엑셀', col: 0, row: 2, colSpan: 1, rowSpan: 1 },
        { type: 'table', n: 3, title: '이력', col: 0, row: 3, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }
      ],
      grid: { cols: 1, rows: 4 }
    }
    expect(normalizeWireframeScreen(withDuplicate).cards.map((card) => [card.title, card.n])).toEqual([
      ['조회조건', 1],
      ['엑셀', 3],
      ['이력', 2]
    ])
  })

  it('fills missing numbers on the changed screen only', () => {
    const bare = (title: string): WireframeScreen => ({
      title,
      grid: { cols: 1, rows: 2 },
      cards: [
        { type: 'query', title: '조회조건', col: 0, row: 0, colSpan: 1, rowSpan: 1, items: ['기간', '조회', '검색', 'Search'] },
        { type: 'table', n: 2, title: '이력', col: 0, row: 1, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }
      ]
    })
    const normalized = normalizeWireframeDocument({ existing: bare('기존'), changed: bare('변경') })
    expect(normalized.existing.cards.map((card) => card.n)).toEqual([undefined, 2])
    expect(normalized.changed.cards.map((card) => card.n)).toEqual([1, 2])
    expect(queryItemsContainSearchAction(normalized.changed)).toBe(false)
    expect(normalized.changed.cards[0].items).toEqual(['기간'])
    expect(renderWireframeSvg(normalized.existing)).not.toContain('>1</text>')
    expect(renderWireframeSvg(normalized.changed)).toContain('>1</text>')
  })

  it('warns when card titles and description item names do not roughly match, without treating capture checks as name checks', () => {
    const markers = [
      { n: 1, x: 0, y: 0, name: '조회조건' },
      { n: 2, x: 0, y: 0, name: '이력' }
    ]
    const matched = matchMarkersToDescription(markers, '① 조회조건: 기간을 고름\n② 이력 목록: 로그인 이력을 보여 줌', { checkNames: true })
    expect(matched.ok).toBe(true)
    const mismatched = matchMarkersToDescription(markers, '① 요약 지표\n② 동별 현황', { checkNames: true })
    expect(mismatched.ok).toBe(false)
    expect(mismatched.issues.some((issue) => issue.includes('대략 맞지 않습니다'))).toBe(true)
    expect(matchMarkersToDescription(markers, '① 요약 지표\n② 동별 현황').ok).toBe(true)
    expect(wireframeDescriptionMarkers({
      existing: { title: '기존', grid: { cols: 1, rows: 1 }, cards: [{ type: 'table', title: '이력', col: 0, row: 0, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }] },
      changed: { title: '변경', grid: { cols: 1, rows: 1 }, cards: [{ type: 'table', n: 1, title: '이력', col: 0, row: 0, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }] }
    })[0].name).toBe('이력')
  })

  it('caps table row height and leaves leftover card space empty', () => {
    const screen: WireframeScreen = {
      title: '목록',
      grid: { cols: 1, rows: 1 },
      cards: [{ type: 'table', n: 1, title: '이력', col: 0, row: 0, colSpan: 1, rowSpan: 1, headers: ['시간'], rows: [['-']] }]
    }
    const svg = renderWireframeSvg(screen)
    const rowHeights = [...svg.matchAll(/<rect x="[^"]+" y="[^"]+" width="[^"]+" height="([^"]+)" fill="#ececec"/g)].map((match) => Number(match[1]))
    expect(rowHeights.length).toBeGreaterThan(0)
    expect(Math.max(...rowHeights)).toBeLessThanOrEqual(24)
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
      if (calls === 1) return new Response('unknown option think', { status: 400 })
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

  it('retries an Ollama schema 400 with format json and still stops on model not found', async () => {
    const bodies: Array<Record<string, unknown>> = []
    let calls = 0
    globalThis.fetch = vi.fn(async (input, init) => {
      if (!String(input).endsWith('/api/chat')) return new Response('{}', { status: 404 })
      calls += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (calls === 1) return new Response('invalid format', { status: 400 })
      return new Response(JSON.stringify({ message: { content: JSON.stringify(sampleWireframeDocument()) }, done: true, done_reason: 'stop' }), { status: 200 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(result.ok).toBe(true)
    expect(calls).toBe(2)
    expect(bodies[1]?.format).toBe('json')
    expect(bodies[1]?.think).toBeUndefined()
  })

  it('does not retry an Ollama 400 that is not about think or output limit', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async (input) => {
      if (!String(input).endsWith('/api/chat')) return new Response('{}', { status: 404 })
      calls += 1
      return new Response('model not found', { status: 400 })
    }) as typeof fetch

    const result = await completeWireframeJson(ollamaSettings(), {}, '대시보드')
    expect(result.ok).toBe(false)
    expect(calls).toBe(1)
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
    expect(isWireframeOutputLimitError(400, 'max_output_tokens is too large')).toBe(true)
    expect(isWireframeOutputLimitError(400, 'max output tokens exceeded')).toBe(true)
    expect(isWireframeOutputLimitError(400, 'invalid format')).toBe(false)
    expect(isWireframeOutputLimitError(400, 'context length exceeded')).toBe(false)
    expect(isWireframeOutputLimitError(400, 'rate limit exceeded')).toBe(false)
    expect(isWireframeOutputLimitError(500, 'max_tokens is too large')).toBe(false)
    expect(isWireframeOllamaRetryable400(400, 'unknown option think')).toBe(true)
    expect(isWireframeOllamaRetryable400(400, 'num_predict exceeds maximum')).toBe(true)
    expect(isWireframeOllamaRetryable400(400, 'invalid format')).toBe(true)
    expect(isWireframeOllamaRetryable400(400, 'model not found')).toBe(false)
  })

  it('does not lower the output limit for context length or rate limit 400 errors', async () => {
    for (const message of ['context length exceeded', 'rate limit exceeded']) {
      let calls = 0
      globalThis.fetch = vi.fn(async () => {
        calls += 1
        return new Response(JSON.stringify({ error: { message } }), { status: 400 })
      }) as typeof fetch
      const result = await completeWireframeJson(
        { ...DEFAULT_AI_SETTINGS, provider: 'openai', openaiModel: 'gpt-4o-mini' },
        { openai: 'test-key' },
        '대시보드'
      )
      expect(result.ok).toBe(false)
      expect(calls).toBe(1)
    }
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

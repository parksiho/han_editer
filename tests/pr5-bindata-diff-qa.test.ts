import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, type AiSettings, type PatchOp } from '../src/shared/types'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { extractBinDataImagesFromHwpx, listBinDataImages } from '../src/shared/hwpx/bindata'
import { ProjectHub } from '../src/shared/refs/project-hub'
import { extractStructuredHwpx } from '../src/shared/refs/hwpx-structure'
import { formatStructuredExtract } from '../src/shared/refs/format-structure'
import { validateOllamaBaseUrl } from '../src/shared/ai/ollama-url'
import { normalizeOpenAiCompatBaseUrl } from '../src/shared/ai/http-url'
import { testProviderConnection } from '../src/shared/ai/connection'
import { streamChat } from '../src/shared/ai/providers'
import { abortAllInFlight, inFlightCount, registerInFlight } from '../src/shared/ai/inflight'
import { diffText, filterSelectedOps, localProposalPreview } from '../src/shared/diff/text-diff'
import { SAFE_FETCH_REDIRECT } from '../src/shared/ai/safe-fetch'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')
const originalFetch = globalThis.fetch
const temps: string[] = []

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  vi.useRealTimers()
  abortAllInFlight()
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function settings(patch: Partial<AiSettings>): AiSettings {
  return { ...DEFAULT_AI_SETTINGS, ...patch }
}

function mockFetch(impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = vi.fn(async (input, init) => impl(input, init)) as typeof fetch
}

async function collect(gen: AsyncGenerator<{ type: string; text?: string; error?: string }>) {
  const out: Array<{ type: string; text?: string; error?: string }> = []
  for await (const chunk of gen) out.push(chunk)
  return out
}

function delayedSseResponse(chunks: Array<{ delayMs: number; data: string }>, hangAfter = false): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        await new Promise((resolve) => setTimeout(resolve, chunk.delayMs))
        controller.enqueue(encoder.encode(chunk.data))
      }
      if (!hangAfter) controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('PR5 BinData migration, proposal diff, and QA P2', () => {
  it('extracts previous hwpx BinData images and copies original bytes into a new hwpx with content.hpf registration', async () => {
    const sourceBytes = readFileSync(fixturePath)
    const extracted = await extractBinDataImagesFromHwpx(sourceBytes)
    expect(extracted.length).toBeGreaterThanOrEqual(1)
    const sourceImage = extracted.find((image) => image.path === 'BinData/image1.png')
    expect(sourceImage).toBeTruthy()
    expect(sourceImage!.fileName).toBe('image1.png')
    expect(sourceImage!.ext).toBe('.png')
    expect(sourceImage!.mimeType).toBe('image/png')
    expect(sourceImage!.byteSize).toBe(sourceImage!.bytes.length)
    expect(sourceImage!.sha256).toBe(sha256(sourceImage!.bytes))

    const structured = await extractStructuredHwpx(sourceBytes, 'sample-ems-deliverable.hwpx')
    expect(structured.images.some((image) => image.fileName === 'image1.png' && image.mimeType === 'image/png')).toBe(true)
    expect(formatStructuredExtract(structured)).toContain('BinData/image1.png')
    expect(formatStructuredExtract(structured)).toContain('image/png')

    const dir = mkdtempSync(join(tmpdir(), 'han-bindata-'))
    temps.push(dir)
    const hub = new ProjectHub(dir)
    const project = hub.createProject('샘플 프로젝트')
    await hub.addReferenceFile(project.id, fixturePath)
    const loaded = hub.load(project.id)!
    const hubImage = loaded.images.find((image) => image.source === 'hwpx-bindata' && image.name === 'image1.png')
    expect(hubImage).toBeTruthy()
    expect(hub.enabledContext(project.id)).toContain('image1.png')
    const stored = hub.readImage(project.id, hubImage!.id)
    expect(Buffer.from(stored.base64, 'base64').equals(sourceImage!.bytes)).toBe(true)

    const targetPkg = await loadHwpxPackage(sourceBytes)
    const history = new PatchHistory(targetPkg, sourceBytes)
    const target = history.index().paragraphs.find((p) => p.text.includes('작성 안내'))
    expect(target).toBeTruthy()
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target!.nodeId,
        imageDataBase64: stored.base64,
        mimeType: stored.mimeType,
        caption: stored.name
      }
    ])

    const copiedName = history.current.listNames().find((name) => /^BinData\/image\d+\.png$/.test(name) && name !== 'BinData/image1.png')
    expect(copiedName).toBeTruthy()
    const copied = history.current.get(copiedName!)!.data
    expect(copied.equals(sourceImage!.bytes)).toBe(true)
    expect(sha256(copied)).toBe(sourceImage!.sha256)
    const hpf = history.current.getText('Contents/content.hpf')
    expect(hpf).toContain('id="image1"')
    expect(hpf).toMatch(/id="image\d+" href="BinData\/image\d+\.png"/)
    expect(hpf).toContain(copiedName!)
    expect(history.current.getText('Contents/section0.xml')).toContain('binaryItemIDRef="image')
    expect(listBinDataImages(history.current).some((image) => image.sha256 === sourceImage!.sha256 && image.path === copiedName)).toBe(true)
  })

  it('blocks IPv6-mapped metadata addresses and 3xx redirect SSRF', async () => {
    expect(() => validateOllamaBaseUrl('http://[::ffff:169.254.169.254]/latest')).toThrow(/169\.254/)
    expect(() => validateOllamaBaseUrl('http://[::ffff:a9fe:a9fe]:11434')).toThrow(/169\.254/)
    expect(() => normalizeOpenAiCompatBaseUrl('http://[0:0:0:0:0:ffff:a9fe:a9fe]/v1')).toThrow(/169\.254/)
    expect(() => validateOllamaBaseUrl('http://[::ffff:169.254.1.1]/')).toThrow(/169\.254/)
    expect(validateOllamaBaseUrl('http://localhost:11434')).toBe('http://localhost:11434')

    const fetchSpy = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe(SAFE_FETCH_REDIRECT)
      return new Response('redirect', { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data' } })
    })
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    const blockedMapped = await testProviderConnection(
      settings({ provider: 'ollama', ollamaBaseUrl: 'http://[::ffff:169.254.169.254]:11434' }),
      {}
    )
    expect(blockedMapped.ok).toBe(false)
    expect(blockedMapped.message).toMatch(/169\.254/)
    expect(fetchSpy).not.toHaveBeenCalled()

    const redirected = await testProviderConnection(settings({ provider: 'ollama', ollamaBaseUrl: 'http://localhost:11434' }), {})
    expect(redirected.ok).toBe(false)
    expect(redirected.message).toMatch(/리다이렉트/)
    expect(fetchSpy).toHaveBeenCalled()
    expect(fetchSpy.mock.calls[0]?.[1]?.redirect).toBe('error')
  })

  it('uses SSE idle timeout that resets on chunks and aborts in-flight requests on window close', async () => {
    mockFetch(async () =>
      delayedSseResponse([
        { delayMs: 40, data: 'data: {"choices":[{"delta":{"content":"안"}}]}\n\n' },
        { delayMs: 40, data: 'data: {"choices":[{"delta":{"content":"녕"}}]}\n\n' },
        { delayMs: 40, data: 'data: [DONE]\n\n' }
      ])
    )
    const continued = await collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }], { timeoutMs: 90 })
    )
    expect(continued.some((chunk) => chunk.type === 'text' && chunk.text === '안')).toBe(true)
    expect(continued.some((chunk) => chunk.type === 'text' && chunk.text === '녕')).toBe(true)
    expect(continued.at(-1)?.type).toBe('done')

    mockFetch(async () =>
      delayedSseResponse([{ delayMs: 10, data: 'data: {"choices":[{"delta":{"content":"부분"}}]}\n\n' }], true)
    )
    const stalled = await collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }], { timeoutMs: 70 })
    )
    expect(stalled.some((chunk) => chunk.type === 'text' && chunk.text === '부분')).toBe(true)
    expect(stalled.at(-1)?.type).toBe('error')
    expect(stalled.at(-1)?.error).toMatch(/시간/)

    const chat = new AbortController()
    const models = new AbortController()
    registerInFlight('ai:chat', chat)
    registerInFlight('ai:listModels', models)
    expect(inFlightCount()).toBe(2)
    const aborted = abortAllInFlight()
    expect(aborted).toBe(2)
    expect(chat.signal.aborted).toBe(true)
    expect(models.signal.aborted).toBe(true)
    expect(inFlightCount()).toBe(0)

    mockFetch((_input, init) => {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })
    const parent = new AbortController()
    registerInFlight('ai:chat', parent)
    const pending = collect(
      streamChat(settings({ provider: 'openai' }), { openai: 'sk-test' }, [{ role: 'user', content: '안녕' }], {
        signal: parent.signal,
        timeoutMs: 5_000
      })
    )
    abortAllInFlight()
    const cancelled = await pending
    expect(parent.signal.aborted).toBe(true)
    expect(cancelled.at(-1)?.type).toBe('error')
    expect(cancelled.at(-1)?.error).toMatch(/취소/)
  })

  it('computes before/after diffs and filters selected proposal items', () => {
    const parts = diffText('샘플 기관', '샘플 기업')
    expect(parts.some((part) => part.type === 'delete' && part.text.includes('관'))).toBe(true)
    expect(parts.some((part) => part.type === 'insert' && part.text.includes('업'))).toBe(true)
    expect(parts.filter((part) => part.type === 'equal').map((part) => part.text).join('')).toContain('샘플 ')

    const ops: PatchOp[] = [
      { type: 'fill_table_cell', nodeId: 'cell-a', newText: '샘플 EMS 구축 과제' },
      { type: 'replace_text', nodeId: 'p-1', oldText: '초안', newText: '최종' },
      { type: 'update_paragraph', nodeId: 'p-2', newText: '수정 문단' }
    ]
    expect(filterSelectedOps(ops, [true, false, true])).toEqual([ops[0], ops[2]])
    expect(filterSelectedOps(ops, [false, false, false])).toEqual([])
    expect(localProposalPreview(ops[1])).toMatchObject({ before: '초안', after: '최종', nodeId: 'p-1' })
  })
})

import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { loadHwpxPackage } from '../hwpx/package'
import { indexHwpxPackage } from '../hwpx/indexer'
import { extractStructuredFromIndex, extractStructuredHwpx } from './hwpx-structure'
import { formatStructuredExtract } from './format-structure'
import { extractXlsxText } from './xlsx-extract'
import { extractPptxText } from './pptx-extract'
import type { HwpxStructuredExtract } from '../types'

export async function extractTextFromFile(filePath: string, bytes?: Buffer): Promise<string> {
  const ext = extname(filePath).toLowerCase()
  const data = bytes ?? readFileSync(filePath)

  if (ext === '.txt' || ext === '.md' || ext === '.csv' || ext === '.json') {
    return data.toString('utf8')
  }

  if (ext === '.hwpx') {
    const pkg = await loadHwpxPackage(data)
    const index = indexHwpxPackage(pkg)
    return index.paragraphs.map((p) => p.text).filter(Boolean).join('\n')
  }

  if (ext === '.docx') {
    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ buffer: data })
    return result.value
  }

  if (ext === '.xlsx') {
    return extractXlsxText(data)
  }

  if (ext === '.pptx') {
    return extractPptxText(data)
  }

  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf')
    const pdf = await getDocumentProxy(new Uint8Array(data))
    const result = await extractText(pdf, { mergePages: true })
    return Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '')
  }

  if (ext === '.hwp') {
    return extractHwpText(data)
  }

  throw new Error(`지원하지 않는 참고 파일 형식입니다: ${ext}`)
}

export async function extractHwpxReference(filePath: string, bytes?: Buffer): Promise<{ text: string; structured: HwpxStructuredExtract }> {
  const data = bytes ?? readFileSync(filePath)
  const structured = await extractStructuredHwpx(data, filePath.split(/[\\/]/).pop())
  const text = `${structured.plainText}\n\n${formatStructuredExtract(structured)}`
  return { text, structured }
}

export { extractStructuredFromIndex, extractStructuredHwpx }
export { formatStructuredExtract }

async function extractHwpText(data: Buffer): Promise<string> {
  try {
    const { installRhwpRuntimePolyfill } = await import('../rhwp/polyfill')
    installRhwpRuntimePolyfill()
    const rhwp = await import('@rhwp/core')
    const wasmPath = new URL('../../../node_modules/@rhwp/core/rhwp_bg.wasm', import.meta.url)
    const { readFileSync } = await import('node:fs')
    const { fileURLToPath } = await import('node:url')
    await rhwp.default({ module_or_path: readFileSync(fileURLToPath(wasmPath)) })
    const doc = new rhwp.HwpDocument(new Uint8Array(data))
    try {
      const raw = doc.getTextFileUnicode()
      try {
        const parsed = JSON.parse(raw) as unknown
        return typeof parsed === 'string' ? parsed : raw
      } catch {
        return raw
      }
    } finally {
      doc.free()
    }
  } catch (error) {
    throw new Error(`HWP 텍스트 추출에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`)
  }
}

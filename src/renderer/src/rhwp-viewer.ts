import init, { HwpDocument } from '@rhwp/core'
import { installRhwpRuntimePolyfill } from '../../shared/rhwp/polyfill'
import { sanitizeSvg } from '../../shared/hwpx/svg-sanitizer'

let ready: Promise<void> | null = null

export async function ensureRhwp(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      installRhwpRuntimePolyfill()
      const wasmUrl = `${import.meta.env.BASE_URL}rhwp_bg.wasm`
      await init({ module_or_path: wasmUrl })
    })()
  }
  await ready
}

export async function renderDocumentPages(bytes: Uint8Array): Promise<{ pageCount: number; svgs: string[] }> {
  await ensureRhwp()
  const doc = new HwpDocument(bytes)
  try {
    const pageCount = doc.pageCount()
    const svgs: string[] = []
    for (let i = 0; i < pageCount; i++) svgs.push(sanitizeSvg(doc.renderPageSvg(i)))
    return { pageCount, svgs }
  } finally {
    doc.free()
  }
}

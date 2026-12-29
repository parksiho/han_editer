import init, { HwpDocument } from '@rhwp/core'
import { installRhwpRuntimePolyfill } from '../../shared/rhwp/polyfill'
import { sanitizeSvg } from '../../shared/hwpx/svg-sanitizer'
import {
  parseRhwpJson,
  type LayoutHitSnapshot,
  type RhwpCellInfo,
  type RhwpControl,
  type RhwpHitResult,
  type RhwpPageInfo,
  type RhwpTextRun
} from '../../shared/hwpx/direct-edit'
import type { PageLayoutSnapshot } from '../../shared/hwpx/change-layout'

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

export async function loadDocumentPageLayouts(bytes: Uint8Array): Promise<PageLayoutSnapshot[]> {
  await ensureRhwp()
  const doc = new HwpDocument(bytes)
  try {
    const pageCount = doc.pageCount()
    const layouts: PageLayoutSnapshot[] = []
    for (let page = 0; page < pageCount; page++) {
      const pageInfo = parseRhwpJson<RhwpPageInfo>(doc.getPageInfo(page), {
        pageIndex: page,
        width: 0,
        height: 0
      })
      const textLayout = parseRhwpJson<{ runs?: RhwpTextRun[] }>(doc.getPageTextLayout(page), { runs: [] })
      const controlLayout = parseRhwpJson<{ controls?: RhwpControl[] }>(doc.getPageControlLayout(page), { controls: [] })
      layouts.push({
        page,
        pageInfo,
        textRuns: textLayout.runs ?? [],
        controls: controlLayout.controls ?? []
      })
    }
    return layouts
  } finally {
    doc.free()
  }
}

export async function hitTestDocumentPage(
  bytes: Uint8Array,
  page: number,
  x: number,
  y: number
): Promise<LayoutHitSnapshot> {
  await ensureRhwp()
  const doc = new HwpDocument(bytes)
  try {
    const pageInfo = parseRhwpJson<RhwpPageInfo>(doc.getPageInfo(page), {
      pageIndex: page,
      width: 0,
      height: 0
    })
    const hit = parseRhwpJson<RhwpHitResult>(doc.hitTest(page, x, y), {})
    const headerFooter = parseRhwpJson<RhwpHitResult>(doc.hitTestHeaderFooter(page, x, y), { hit: false })
    const headerText = parseRhwpJson<RhwpHitResult>(doc.hitTestInHeaderFooter(page, true, x, y), { hit: false })
    const footerText = parseRhwpJson<RhwpHitResult>(doc.hitTestInHeaderFooter(page, false, x, y), { hit: false })
    const textLayout = parseRhwpJson<{ runs?: RhwpTextRun[] }>(doc.getPageTextLayout(page), { runs: [] })
    const controlLayout = parseRhwpJson<{ controls?: RhwpControl[] }>(doc.getPageControlLayout(page), { controls: [] })
    let cellInfo: RhwpCellInfo | null = null
    let cellParagraphCount: number | null = null
    if (
      hit.sectionIndex != null &&
      hit.parentParaIndex != null &&
      hit.controlIndex != null &&
      hit.cellIndex != null
    ) {
      cellInfo = parseRhwpJson<RhwpCellInfo | null>(
        doc.getCellInfo(hit.sectionIndex, hit.parentParaIndex, hit.controlIndex, hit.cellIndex),
        null
      )
      try {
        cellParagraphCount = doc.getCellParagraphCount(
          hit.sectionIndex,
          hit.parentParaIndex,
          hit.controlIndex,
          hit.cellIndex
        )
      } catch {
        cellParagraphCount = null
      }
    }
    return {
      page,
      click: { x, y },
      pageInfo,
      hit,
      headerFooter,
      headerText,
      footerText,
      textRuns: textLayout.runs ?? [],
      controls: controlLayout.controls ?? [],
      cellInfo,
      cellParagraphCount
    }
  } finally {
    doc.free()
  }
}

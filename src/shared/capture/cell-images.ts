import { ancestor, attr, cellDirectParagraphs, descendants, parseXml } from '../hwpx/xml'
import { indexHwpxPackage, sectionIndexFromPath, tableNodeId } from '../hwpx/indexer'
import { listBinDataImages, sniffImageMime } from '../hwpx/bindata'
import type { HwpxPackage } from '../hwpx/package'
import type { DocumentIndex } from '../types'
import type { Element as XmlElement } from '@xmldom/xmldom'

export interface DocumentCellImage {
  cellNodeId: string
  labelText: string
  binaryItemId: string
  mimeType: string
  base64: string
  name: string
}

export function paragraphHasPicture(para: XmlElement): boolean {
  return descendants(para, 'pic').some((pic) => ancestor(pic, 'p') === para)
}

function cellNodeIdFor(sectionPath: string, tableOrdinal: number, cell: XmlElement): string | null {
  const addr = descendants(cell, 'cellAddr')[0]
  if (!addr) return null
  const sectionIdx = sectionIndexFromPath(sectionPath)
  return `${tableNodeId(sectionIdx, tableOrdinal)}:r${attr(addr, 'rowAddr', '0')}c${attr(addr, 'colAddr', '0')}`
}

function hrefMap(hpf: string): Map<string, string> {
  const hrefById = new Map<string, string>()
  for (const match of hpf.matchAll(/id="([^"]+)"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*id="([^"]+)"/g)) {
    const id = match[1] || match[4]
    const href = match[2] || match[3]
    if (id && href) hrefById.set(id, href)
  }
  return hrefById
}

export function listDocumentCellImages(pkg: HwpxPackage, index: DocumentIndex = indexHwpxPackage(pkg)): DocumentCellImage[] {
  const images = listBinDataImages(pkg)
  const hrefById = hrefMap(pkg.get('Contents/content.hpf') ? pkg.getText('Contents/content.hpf') : '')
  const out: DocumentCellImage[] = []

  for (const sectionPath of pkg.sectionPaths()) {
    const doc = parseXml(pkg.getText(sectionPath))
    const tables = descendants(doc, 'tbl')
    tables.forEach((table, tableOrdinal) => {
      for (const cell of descendants(table, 'tc').filter((tc) => ancestor(tc, 'tbl') === table)) {
        const cellNodeId = cellNodeIdFor(sectionPath, tableOrdinal, cell)
        if (!cellNodeId) continue
        const pics = cellDirectParagraphs(cell).flatMap((para) =>
          descendants(para, 'pic').filter((pic) => ancestor(pic, 'p') === para)
        )
        for (const pic of pics) {
          const img = descendants(pic, 'img')[0]
          const binaryItemId = img ? attr(img, 'binaryItemIDRef') : ''
          if (!binaryItemId) continue
          const href = hrefById.get(binaryItemId)
          const found =
            images.find((image) => image.path === href || image.fileName === href?.split('/').pop()) ??
            images.find((image) => image.fileName.replace(/\.[^.]+$/, '') === binaryItemId)
          if (!found) continue
          const slot = index.formSlots.find((item) => {
            const targetCell = index.cells.find((entry) => entry.nodeId === cellNodeId)
            return Boolean(targetCell?.paragraphIds.includes(item.targetNodeId) || item.targetNodeId === cellNodeId)
          })
          out.push({
            cellNodeId,
            labelText: slot?.labelText ?? cellNodeId,
            binaryItemId,
            mimeType: found.mimeType || sniffImageMime(found.bytes),
            base64: found.bytes.toString('base64'),
            name: `${slot?.labelText ?? '칸'} 이미지`
          })
        }
      }
    })
  }
  return out
}

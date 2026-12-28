import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import type { HwpxPackage } from './package'
import { loadHwpxPackage } from './package'

export interface HwpxBinDataImage {
  path: string
  fileName: string
  ext: string
  mimeType: string
  byteSize: number
  sha256: string
  bytes: Buffer
}

export interface HwpxBinDataImageMeta {
  path: string
  fileName: string
  ext: string
  mimeType: string
  byteSize: number
  sha256: string
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff'])

export function mimeFromImageExt(ext: string): string {
  const normalized = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`
  if (normalized === '.jpg' || normalized === '.jpeg') return 'image/jpeg'
  if (normalized === '.gif') return 'image/gif'
  if (normalized === '.bmp') return 'image/bmp'
  if (normalized === '.webp') return 'image/webp'
  if (normalized === '.tif' || normalized === '.tiff') return 'image/tiff'
  return 'image/png'
}

export function extFromMimeType(mimeType: string): string {
  const mime = mimeType.toLowerCase()
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg'
  if (mime.includes('gif')) return '.gif'
  if (mime.includes('bmp')) return '.bmp'
  if (mime.includes('webp')) return '.webp'
  if (mime.includes('tiff')) return '.tiff'
  return '.png'
}

export function sniffImageMime(bytes: Buffer, fallbackExt = ''): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && bytes.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp'
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
  }
  if (fallbackExt) return mimeFromImageExt(fallbackExt)
  return 'application/octet-stream'
}

function isBinDataImagePath(name: string): boolean {
  if (!/^BinData\//i.test(name) || name.endsWith('/')) return false
  return IMAGE_EXTS.has(extname(name).toLowerCase())
}

export function toBinDataImageMeta(image: HwpxBinDataImage): HwpxBinDataImageMeta {
  return {
    path: image.path,
    fileName: image.fileName,
    ext: image.ext,
    mimeType: image.mimeType,
    byteSize: image.byteSize,
    sha256: image.sha256
  }
}

export function listBinDataImages(pkg: HwpxPackage): HwpxBinDataImage[] {
  const images: HwpxBinDataImage[] = []
  for (const name of pkg.listNames()) {
    if (!isBinDataImagePath(name)) continue
    const entry = pkg.get(name)
    if (!entry || entry.directory) continue
    const bytes = Buffer.from(entry.data)
    const ext = extname(name).toLowerCase() || '.png'
    images.push({
      path: name,
      fileName: name.slice(name.lastIndexOf('/') + 1),
      ext,
      mimeType: sniffImageMime(bytes, ext),
      byteSize: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes
    })
  }
  return images.sort((a, b) => a.path.localeCompare(b.path))
}

export async function extractBinDataImagesFromHwpx(bytes: Buffer | Uint8Array): Promise<HwpxBinDataImage[]> {
  const pkg = await loadHwpxPackage(bytes)
  return listBinDataImages(pkg)
}

export function formatBinDataImageList(images: Array<HwpxBinDataImageMeta | HwpxBinDataImage>, fileName?: string): string {
  const lines: string[] = []
  lines.push(fileName ? `## BinData 이미지: ${fileName}` : '## BinData 이미지')
  if (images.length === 0) {
    lines.push('(이미지 없음)')
    return lines.join('\n')
  }
  for (const image of images) {
    lines.push(
      `- ${image.fileName} | path=${image.path} | ext=${image.ext} | mime=${image.mimeType} | size=${image.byteSize} bytes | sha256=${image.sha256}`
    )
  }
  return lines.join('\n')
}

import { nativeImage } from 'electron'
import { sniffImageMime } from '../shared/hwpx/bindata'
import { parseMarkerJson, type CaptureMarker } from '../shared/capture/marker-schema'
import { pngSize, renderNumberedPng } from '../shared/capture/png-markers'
import { captureDisplaySizeMm } from '../shared/capture/display-size'

export function toPngBytes(bytes: Buffer, mimeType?: string): Buffer {
  const mime = mimeType || sniffImageMime(bytes)
  if (mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return bytes
  }
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw new Error('이미지를 PNG로 바꾸지 못했습니다.')
  return image.toPNG()
}

export function renderNumberedCapture(original: Buffer, mimeType: string, markers: CaptureMarker[]): {
  png: Buffer
  widthMm: number
  heightMm: number
} {
  const pngOriginal = toPngBytes(original, mimeType)
  const parsed = parseMarkerJson({ markers: markers.map((marker) => ({ number: marker.n, x: marker.x, y: marker.y, name: marker.name })) })
  if (!parsed.ok) throw new Error(parsed.error)
  const numbered = renderNumberedPng(pngOriginal, parsed.markers)
  const size = pngSize(numbered)
  const display = captureDisplaySizeMm(size.width, size.height)
  return {
    png: numbered,
    widthMm: display.widthMm,
    heightMm: display.heightMm
  }
}

import { deflateSync, inflateSync } from 'node:zlib'
import type { CaptureMarker } from './marker-schema'
import { clampRatio } from './marker-schema'

export interface RgbaImage {
  width: number
  height: number
  data: Uint8Array
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilter(raw: Buffer, width: number, height: number, bpp: number): Buffer {
  const stride = width * bpp
  const out = Buffer.alloc(height * stride)
  let src = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[src++]
    const row = y * stride
    const prev = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[src++]
      const left = x >= bpp ? out[row + x - bpp] : 0
      const up = y > 0 ? out[prev + x] : 0
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0
      let recon = value
      if (filter === 1) recon = (value + left) & 255
      else if (filter === 2) recon = (value + up) & 255
      else if (filter === 3) recon = (value + Math.floor((left + up) / 2)) & 255
      else if (filter === 4) recon = (value + paeth(left, up, upLeft)) & 255
      else if (filter !== 0) throw new Error(`지원하지 않는 PNG 필터입니다: ${filter}`)
      out[row + x] = recon
    }
  }
  return out
}

function readChunks(bytes: Buffer): Array<{ type: string; data: Buffer }> {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('PNG 시그니처가 아닙니다.')
  }
  const chunks: Array<{ type: string; data: Buffer }> = []
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    chunks.push({ type, data: Buffer.from(data) })
    offset += 12 + length
    if (type === 'IEND') break
  }
  return chunks
}

export function decodePng(bytes: Buffer | Uint8Array): RgbaImage {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const chunks = readChunks(buf)
  const ihdr = chunks.find((chunk) => chunk.type === 'IHDR')?.data
  if (!ihdr || ihdr.length < 13) throw new Error('PNG IHDR가 없습니다.')
  const width = ihdr.readUInt32BE(0)
  const height = ihdr.readUInt32BE(4)
  const bitDepth = ihdr[8]
  const colorType = ihdr[9]
  const interlace = ihdr[12]
  if (bitDepth !== 8) throw new Error('8비트 PNG만 번호 표시에 사용할 수 있습니다.')
  if (interlace !== 0) throw new Error('인터레이스 PNG는 번호 표시에 사용할 수 없습니다.')
  const idat = Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data))
  if (idat.length === 0) throw new Error('PNG 픽셀 데이터가 없습니다.')
  const inflated = inflateSync(idat)
  const palette = chunks.find((chunk) => chunk.type === 'PLTE')?.data
  const trns = chunks.find((chunk) => chunk.type === 'tRNS')?.data

  let bpp = 4
  if (colorType === 0) bpp = 1
  else if (colorType === 2) bpp = 3
  else if (colorType === 3) bpp = 1
  else if (colorType === 4) bpp = 2
  else if (colorType === 6) bpp = 4
  else throw new Error(`지원하지 않는 PNG 색 형식입니다: ${colorType}`)

  const raw = unfilter(inflated, width, height, bpp)
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, p = 0; i < width * height; i++) {
    if (colorType === 6) {
      rgba[p++] = raw[i * 4]
      rgba[p++] = raw[i * 4 + 1]
      rgba[p++] = raw[i * 4 + 2]
      rgba[p++] = raw[i * 4 + 3]
    } else if (colorType === 2) {
      rgba[p++] = raw[i * 3]
      rgba[p++] = raw[i * 3 + 1]
      rgba[p++] = raw[i * 3 + 2]
      rgba[p++] = 255
    } else if (colorType === 0) {
      rgba[p++] = raw[i]
      rgba[p++] = raw[i]
      rgba[p++] = raw[i]
      rgba[p++] = 255
    } else if (colorType === 4) {
      rgba[p++] = raw[i * 2]
      rgba[p++] = raw[i * 2]
      rgba[p++] = raw[i * 2]
      rgba[p++] = raw[i * 2 + 1]
    } else {
      if (!palette) throw new Error('팔레트 PNG에 PLTE가 없습니다.')
      const idx = raw[i]
      rgba[p++] = palette[idx * 3] ?? 0
      rgba[p++] = palette[idx * 3 + 1] ?? 0
      rgba[p++] = palette[idx * 3 + 2] ?? 0
      rgba[p++] = trns && idx < trns.length ? trns[idx] : 255
    }
  }
  return { width, height, data: rgba }
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

export function encodePng(image: RgbaImage): Buffer {
  const { width, height, data } = image
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export function createSolidPng(width: number, height: number, rgba: [number, number, number, number] = [30, 58, 95, 255]): Buffer {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgba[0]
    data[i * 4 + 1] = rgba[1]
    data[i * 4 + 2] = rgba[2]
    data[i * 4 + 3] = rgba[3]
  }
  return encodePng({ width, height, data })
}

const DIGITS: Record<string, string[]> = {
  '0': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['01110', '10001', '00001', '00110', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110']
}

function setPixel(image: RgbaImage, x: number, y: number, r: number, g: number, b: number, a = 255): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return
  const i = (y * image.width + x) * 4
  image.data[i] = r
  image.data[i + 1] = g
  image.data[i + 2] = b
  image.data[i + 3] = a
}

function drawFilledCircle(image: RgbaImage, cx: number, cy: number, radius: number): void {
  const r2 = radius * radius
  const minX = Math.max(0, Math.floor(cx - radius))
  const maxX = Math.min(image.width - 1, Math.ceil(cx + radius))
  const minY = Math.max(0, Math.floor(cy - radius))
  const maxY = Math.min(image.height - 1, Math.ceil(cy + radius))
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      if (dx * dx + dy * dy <= r2) setPixel(image, x, y, 220, 38, 38, 255)
    }
  }
}

function drawDigits(image: RgbaImage, cx: number, cy: number, text: string, scale: number): void {
  const glyphW = 5 * scale
  const glyphH = 7 * scale
  const gap = Math.max(1, scale)
  const totalW = text.length * glyphW + (text.length - 1) * gap
  let x0 = Math.round(cx - totalW / 2)
  const y0 = Math.round(cy - glyphH / 2)
  for (const ch of text) {
    const glyph = DIGITS[ch]
    if (!glyph) continue
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            setPixel(image, x0 + gx * scale + sx, y0 + gy * scale + sy, 255, 255, 255, 255)
          }
        }
      }
    }
    x0 += glyphW + gap
  }
}

export function markerRadius(width: number, height: number): number {
  return Math.max(10, Math.round(Math.min(width, height) * 0.035))
}

export function drawMarkersOnRgba(source: RgbaImage, markers: CaptureMarker[]): RgbaImage {
  const image: RgbaImage = {
    width: source.width,
    height: source.height,
    data: new Uint8Array(source.data)
  }
  const radius = markerRadius(image.width, image.height)
  const scale = Math.max(1, Math.round(radius / 8))
  for (const marker of markers) {
    const cx = clampRatio(marker.x) * (image.width - 1)
    const cy = clampRatio(marker.y) * (image.height - 1)
    drawFilledCircle(image, cx, cy, radius)
    drawDigits(image, cx, cy, String(marker.n), scale)
  }
  return image
}

export function renderNumberedPng(original: Buffer | Uint8Array, markers: CaptureMarker[]): Buffer {
  const decoded = decodePng(original)
  return encodePng(drawMarkersOnRgba(decoded, markers))
}

export function pngSize(bytes: Buffer | Uint8Array): { width: number; height: number } {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('PNG 크기를 읽을 수 없습니다.')
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

export function pixelsToMm(px: number, dpi = 96): number {
  return (px * 25.4) / dpi
}

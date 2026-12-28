import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outPath = join(root, 'build/icon.png')
const SIZE = 512

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type)
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crc])
}

function setPixel(rgba, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return
  const i = (y * SIZE + x) * 4
  rgba[i] = r
  rgba[i + 1] = g
  rgba[i + 2] = b
  rgba[i + 3] = a
}

function fillRect(rgba, x0, y0, w, h, color) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) setPixel(rgba, x, y, ...color)
  }
}

function fillRoundRect(rgba, x0, y0, w, h, radius, color) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const dx = x < x0 + radius ? x0 + radius - x : x >= x0 + w - radius ? x - (x0 + w - radius - 1) : 0
      const dy = y < y0 + radius ? y0 + radius - y : y >= y0 + h - radius ? y - (y0 + h - radius - 1) : 0
      if (dx * dx + dy * dy <= radius * radius || dx === 0 || dy === 0) setPixel(rgba, x, y, ...color)
    }
  }
}

const rgba = Buffer.alloc(SIZE * SIZE * 4)
fillRoundRect(rgba, 0, 0, SIZE, SIZE, 96, [23, 50, 77, 255])
fillRoundRect(rgba, 118, 78, 276, 356, 28, [255, 253, 248, 255])
fillRect(rgba, 154, 126, 148, 18, [31, 78, 121, 255])
fillRect(rgba, 154, 168, 204, 14, [217, 209, 195, 255])
fillRect(rgba, 154, 198, 188, 14, [217, 209, 195, 255])
fillRect(rgba, 154, 228, 168, 14, [217, 209, 195, 255])
fillRect(rgba, 154, 278, 204, 92, [232, 241, 251, 255])
fillRect(rgba, 318, 338, 52, 18, [180, 83, 9, 255])

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE)
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0
  rgba.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4)
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8
ihdr[9] = 6
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0))
])

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, png)
console.log('wrote', outPath, png.length, 'bytes')

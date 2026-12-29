import { inflateRawSync } from 'node:zlib'
import JSZip from 'jszip'
import {
  MAX_OOXML_ARCHIVE_BYTES,
  MAX_OOXML_ENTRIES,
  MAX_OOXML_ENTRY_UNCOMPRESSED_BYTES,
  MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES,
  ZIP_BOMB_ERROR,
  ZIP_CORRUPT_ERROR
} from './extract-limits'
import { normalizeZipPath } from './ooxml-rels'

export interface SafeOoxmlZip {
  has(path: string): boolean
  readText(path: string): Promise<string>
  readBytes(path: string): Promise<Buffer>
}

interface CentralEntry {
  name: string
  method: number
  compressedSize: number
  localHeaderOffset: number
}

function isZipMagic(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
}

function findEocdOffset(bytes: Buffer): number {
  const min = Math.max(0, bytes.length - 22 - 0xffff)
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

function parseCentralDirectory(bytes: Buffer): CentralEntry[] {
  const eocd = findEocdOffset(bytes)
  if (eocd < 0) throw new Error(ZIP_CORRUPT_ERROR)
  const total = bytes.readUInt16LE(eocd + 10)
  const cdSize = bytes.readUInt32LE(eocd + 12)
  const cdOffset = bytes.readUInt32LE(eocd + 16)
  if (total > MAX_OOXML_ENTRIES) throw new Error(ZIP_BOMB_ERROR)
  if (cdOffset + cdSize > bytes.length) throw new Error(ZIP_CORRUPT_ERROR)

  const entries: CentralEntry[] = []
  let offset = cdOffset
  for (let i = 0; i < total; i++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(ZIP_CORRUPT_ERROR)
    }
    const method = bytes.readUInt16LE(offset + 10)
    const compressedSize = bytes.readUInt32LE(offset + 20)
    const nameLen = bytes.readUInt16LE(offset + 28)
    const extraLen = bytes.readUInt16LE(offset + 30)
    const commentLen = bytes.readUInt16LE(offset + 32)
    const localHeaderOffset = bytes.readUInt32LE(offset + 42)
    const name = bytes.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
      throw new Error('참고 파일 안의 경로가 올바르지 않습니다.')
    }
    if (!name.endsWith('/')) {
      entries.push({ name, method, compressedSize, localHeaderOffset })
    }
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function compressedPayload(bytes: Buffer, entry: CentralEntry): Buffer {
  const local = entry.localHeaderOffset
  if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) {
    throw new Error(ZIP_CORRUPT_ERROR)
  }
  const nameLen = bytes.readUInt16LE(local + 26)
  const extraLen = bytes.readUInt16LE(local + 28)
  const start = local + 30 + nameLen + extraLen
  const end = start + entry.compressedSize
  if (end > bytes.length) throw new Error(ZIP_CORRUPT_ERROR)
  return bytes.subarray(start, end)
}

function inflateEntry(bytes: Buffer, entry: CentralEntry, budget: { used: number }): Buffer {
  const payload = compressedPayload(bytes, entry)
  const remainingTotal = MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES - budget.used
  const maxOut = Math.min(MAX_OOXML_ENTRY_UNCOMPRESSED_BYTES, remainingTotal)
  if (maxOut <= 0) throw new Error(ZIP_BOMB_ERROR)

  let inflated: Buffer
  try {
    if (entry.method === 0) {
      if (payload.length > maxOut) throw new Error(ZIP_BOMB_ERROR)
      inflated = Buffer.from(payload)
    } else if (entry.method === 8) {
      inflated = inflateRawSync(payload, { maxOutputLength: maxOut })
    } else {
      throw new Error(ZIP_CORRUPT_ERROR)
    }
  } catch (error) {
    if (error instanceof Error && error.message === ZIP_BOMB_ERROR) throw error
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: string }).code ?? '') : ''
    if (code === 'ERR_BUFFER_TOO_LARGE' || (error instanceof Error && /maxOutputLength|too large|memory/i.test(error.message))) {
      throw new Error(ZIP_BOMB_ERROR)
    }
    throw new Error(ZIP_CORRUPT_ERROR)
  }

  if (inflated.length > MAX_OOXML_ENTRY_UNCOMPRESSED_BYTES || budget.used + inflated.length > MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES) {
    throw new Error(ZIP_BOMB_ERROR)
  }
  budget.used += inflated.length
  return inflated
}

function lookupName(names: Map<string, string>, path: string): string | undefined {
  const normalized = normalizeZipPath(path)
  return names.get(normalized) ?? names.get(normalized.toLowerCase())
}

export async function openSafeOoxmlZip(bytes: Buffer): Promise<SafeOoxmlZip> {
  if (bytes.length === 0 || bytes.length > MAX_OOXML_ARCHIVE_BYTES) {
    throw new Error(bytes.length > MAX_OOXML_ARCHIVE_BYTES ? ZIP_BOMB_ERROR : ZIP_CORRUPT_ERROR)
  }
  if (!isZipMagic(bytes)) throw new Error(ZIP_CORRUPT_ERROR)

  try {
    await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false })
  } catch {
    throw new Error(ZIP_CORRUPT_ERROR)
  }

  const central = parseCentralDirectory(bytes)
  if (central.length > MAX_OOXML_ENTRIES) throw new Error(ZIP_BOMB_ERROR)

  const byName = new Map<string, CentralEntry>()
  const names = new Map<string, string>()
  for (const entry of central) {
    byName.set(entry.name, entry)
    names.set(entry.name, entry.name)
    names.set(entry.name.toLowerCase(), entry.name)
  }

  const cache = new Map<string, Buffer>()
  const budget = { used: 0 }

  const readBytes = async (path: string): Promise<Buffer> => {
    const actual = lookupName(names, path)
    if (!actual) throw new Error(`참고 파일에 필요한 항목이 없습니다: ${normalizeZipPath(path)}`)
    const cached = cache.get(actual)
    if (cached) return cached
    const entry = byName.get(actual)
    if (!entry) throw new Error(`참고 파일에 필요한 항목이 없습니다: ${normalizeZipPath(path)}`)
    const data = inflateEntry(bytes, entry, budget)
    cache.set(actual, data)
    return data
  }

  return {
    has(path: string) {
      return Boolean(lookupName(names, path))
    },
    readBytes,
    async readText(path: string) {
      return (await readBytes(path)).toString('utf8')
    }
  }
}

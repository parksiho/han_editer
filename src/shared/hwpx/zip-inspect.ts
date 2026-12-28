export interface ZipLocalEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

function readU16(buf: Buffer, offset: number): number {
  return buf.readUInt16LE(offset)
}

function readU32(buf: Buffer, offset: number): number {
  return buf.readUInt32LE(offset)
}

export function listZipLocalEntries(bytes: Buffer): ZipLocalEntry[] {
  const entries: ZipLocalEntry[] = []
  let offset = 0
  while (offset + 30 <= bytes.length) {
    const sig = readU32(bytes, offset)
    if (sig !== 0x04034b50) break
    const method = readU16(bytes, offset + 8)
    const compressedSize = readU32(bytes, offset + 18)
    const uncompressedSize = readU32(bytes, offset + 22)
    const nameLen = readU16(bytes, offset + 26)
    const extraLen = readU16(bytes, offset + 28)
    const name = bytes.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    entries.push({
      name,
      compressionMethod: method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset: offset
    })
    offset += 30 + nameLen + extraLen + compressedSize
  }
  return entries
}

export function firstZipEntry(bytes: Buffer): ZipLocalEntry | undefined {
  return listZipLocalEntries(bytes)[0]
}

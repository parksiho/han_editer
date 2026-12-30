import JSZip from 'jszip'
import { createHash } from 'node:crypto'

export interface HwpxEntry {
  name: string
  data: Buffer
  compression: 'STORE' | 'DEFLATE'
  directory: boolean
}

export class HwpxPackage {
  entries: HwpxEntry[]

  constructor(entries: HwpxEntry[]) {
    this.entries = entries
  }

  clone(): HwpxPackage {
    return new HwpxPackage(
      this.entries.map((e) => ({
        ...e,
        data: Buffer.from(e.data)
      }))
    )
  }

  get(name: string): HwpxEntry | undefined {
    return this.entries.find((e) => e.name === name)
  }

  getText(name: string): string {
    const entry = this.get(name)
    if (!entry) throw new Error(`ZIP 엔트리가 없습니다: ${name}`)
    return entry.data.toString('utf8')
  }

  setData(name: string, data: Buffer | string, compression?: 'STORE' | 'DEFLATE'): void {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    const existing = this.get(name)
    if (existing) {
      existing.data = buf
      if (compression) existing.compression = compression
      return
    }
    this.entries.push({
      name,
      data: buf,
      compression: compression ?? (name === 'mimetype' ? 'STORE' : 'DEFLATE'),
      directory: name.endsWith('/')
    })
  }

  listNames(): string[] {
    return this.entries.map((e) => e.name)
  }

  remove(name: string): boolean {
    const index = this.entries.findIndex((entry) => entry.name === name)
    if (index < 0) return false
    this.entries.splice(index, 1)
    return true
  }

  sha256(name: string): string {
    const entry = this.get(name)
    if (!entry) throw new Error(`ZIP 엔트리가 없습니다: ${name}`)
    return createHash('sha256').update(entry.data).digest('hex')
  }

  sectionPaths(): string[] {
    return this.entries
      .map((e) => e.name)
      .filter((n) => /^Contents\/section\d+\.xml$/i.test(n))
      .sort()
  }
}

export async function loadHwpxPackage(bytes: Buffer | Uint8Array): Promise<HwpxPackage> {
  const zip = await JSZip.loadAsync(bytes)
  const entries: HwpxEntry[] = []
  const names = Object.keys(zip.files)
  for (const name of names) {
    const file = zip.files[name]
    const directory = file.dir
    const data = directory ? Buffer.alloc(0) : Buffer.from(await file.async('uint8array'))
    const compression: 'STORE' | 'DEFLATE' =
      name === 'mimetype' || (file as unknown as { _data?: { compression?: { magic?: string } } })._data?.compression?.magic === '\0\0'
        ? name === 'mimetype'
          ? 'STORE'
          : 'DEFLATE'
        : 'DEFLATE'
    entries.push({
      name,
      data,
      compression: name === 'mimetype' ? 'STORE' : compression,
      directory
    })
  }
  return new HwpxPackage(entries)
}

export async function saveHwpxPackage(pkg: HwpxPackage): Promise<Buffer> {
  const zip = new JSZip()
  const mime = pkg.get('mimetype')
  const mimeData = mime?.data ?? Buffer.from('application/hwp+zip', 'utf8')
  zip.file('mimetype', mimeData, { compression: 'STORE', createFolders: false })

  for (const entry of pkg.entries) {
    if (entry.name === 'mimetype') continue
    if (entry.directory || entry.name.endsWith('/')) {
      zip.folder(entry.name.replace(/\/$/, ''))
      continue
    }
    zip.file(entry.name, entry.data, {
      compression: entry.compression === 'STORE' ? 'STORE' : 'DEFLATE',
      createFolders: false
    })
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    platform: 'UNIX'
  })
}

export function hashUnmodifiedEntries(pkg: HwpxPackage, names: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of names) {
    if (pkg.get(name)) out[name] = pkg.sha256(name)
  }
  return out
}

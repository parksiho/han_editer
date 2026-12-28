import { copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, closeSync, readdirSync, renameSync, unlinkSync, writeSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function backupPathFor(filePath: string, stamp = timestamp()): string {
  return `${filePath}.${stamp}.bak.hwpx`
}

export function timestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function ensureBackup(filePath: string, alreadyBackedUp: Set<string>): string | null {
  if (alreadyBackedUp.has(filePath)) return null
  if (!existsSync(filePath)) return null
  const backup = backupPathFor(filePath)
  copyFileSync(filePath, backup)
  alreadyBackedUp.add(filePath)
  return backup
}

export function atomicWriteFile(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, filePath)
  if (existsSync(tmp)) unlinkSync(tmp)
}

export function leftoverTempFiles(filePath: string): string[] {
  const dir = dirname(filePath)
  const prefix = `${basename(filePath)}.tmp.`
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => name.startsWith(prefix)).map((name) => join(dir, name))
}

export function readFileBuffer(filePath: string): Buffer {
  return readFileSync(filePath)
}

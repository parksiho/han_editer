import { copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, closeSync, readdirSync, renameSync, unlinkSync, writeSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { FILE_LOCK_SAVE_ERROR } from '../types'

export function backupPathFor(filePath: string, stamp = timestamp()): string {
  return `${filePath}.${stamp}.bak.hwpx`
}

export function timestamp(date = new Date()): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
}

export function uniqueBackupPath(filePath: string, date = new Date()): string {
  const stamp = timestamp(date)
  let candidate = backupPathFor(filePath, stamp)
  let counter = 1
  while (existsSync(candidate)) {
    candidate = backupPathFor(filePath, `${stamp}-${counter}`)
    counter += 1
  }
  return candidate
}

export function ensureBackup(filePath: string, alreadyBackedUp: Set<string>): string | null {
  if (alreadyBackedUp.has(filePath)) return null
  if (!existsSync(filePath)) return null
  const backup = uniqueBackupPath(filePath)
  copyFileSync(filePath, backup)
  alreadyBackedUp.add(filePath)
  return backup
}

export function isFileLockError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: string }).code ?? '') : ''
  return code === 'EBUSY' || code === 'EPERM'
}

export function isFileExistError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code?: string }).code ?? '') : ''
  return code === 'EEXIST'
}

export function friendlySaveError(error: unknown): Error {
  if (isFileLockError(error)) return new Error(FILE_LOCK_SAVE_ERROR)
  if (error instanceof Error) {
    if (error.message.includes('EBUSY') || error.message.includes('EPERM')) return new Error(FILE_LOCK_SAVE_ERROR)
    return error
  }
  return new Error(String(error))
}

export function atomicWriteFile(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp.${process.pid}`
  try {
    const fd = openSync(tmp, 'w')
    try {
      writeSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, filePath)
    if (existsSync(tmp)) unlinkSync(tmp)
  } catch (error) {
    if (existsSync(tmp)) {
      try {
        unlinkSync(tmp)
      } catch {
        // ignore cleanup failure
      }
    }
    throw friendlySaveError(error)
  }
}

export function exclusiveCreateFile(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true })
  let fd: number | undefined
  try {
    fd = openSync(filePath, 'wx')
    writeSync(fd, data)
    fsyncSync(fd)
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // ignore close failure
      }
      fd = undefined
      try {
        unlinkSync(filePath)
      } catch {
        // ignore cleanup failure
      }
    }
    throw friendlySaveError(error)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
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

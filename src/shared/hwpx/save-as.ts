import { basename, dirname, extname, join } from 'node:path'

const VERSION_SUFFIX_RE = /^(.*)_([Vv])(\d+)\.(\d+)$/

export const HWPX_SAVE_EXTENSION = '.hwpx'

export function canSaveHwpxDocument(kind: string | null | undefined): boolean {
  return kind === 'hwpx'
}

export function documentWindowTitle(fileName?: string | null): string {
  return fileName ? `${fileName} — HWP/HWPX AI Editor` : 'HWP/HWPX AI Editor'
}

export function ensureHwpxSavePath(filePath: string): string {
  if (!filePath || filePath.includes('\0')) throw new Error('유효하지 않은 저장 경로입니다.')
  const ext = extname(filePath)
  const lower = ext.toLowerCase()
  if (lower === HWPX_SAVE_EXTENSION) return filePath
  if (lower === '.hwp') return `${filePath.slice(0, -ext.length)}${HWPX_SAVE_EXTENSION}`
  if (!ext) return `${filePath}${HWPX_SAVE_EXTENSION}`
  return `${filePath.slice(0, -ext.length)}${HWPX_SAVE_EXTENSION}`
}

export function saveAsNeedsOverwriteConfirm(selectedPath: string, actualPath: string, actualExists: boolean): boolean {
  return selectedPath !== actualPath && actualExists
}

export function resolveSaveAsTarget(
  selectedPath: string,
  exists: (filePath: string) => boolean
): { selectedPath: string; targetPath: string; needsOverwriteConfirm: boolean } {
  const targetPath = ensureHwpxSavePath(selectedPath)
  return {
    selectedPath,
    targetPath,
    needsOverwriteConfirm: saveAsNeedsOverwriteConfirm(selectedPath, targetPath, exists(targetPath))
  }
}

export function shouldWriteSaveAsTarget(needsOverwriteConfirm: boolean, overwriteConfirmed: boolean): boolean {
  return !needsOverwriteConfirm || overwriteConfirmed
}

export function stemWithoutHwpxExtension(fileName: string): string {
  const ext = extname(fileName)
  if (ext.toLowerCase() === HWPX_SAVE_EXTENSION || ext.toLowerCase() === '.hwp') {
    return fileName.slice(0, -ext.length)
  }
  return fileName
}

export function nextVersionFileName(fileName: string): string {
  const stem = stemWithoutHwpxExtension(basename(fileName))
  const match = stem.match(VERSION_SUFFIX_RE)
  if (!match) return `${stem}_V1.1${HWPX_SAVE_EXTENSION}`
  const [, prefix, versionMark, major, minor] = match
  const nextMinor = String(Number(minor) + 1)
  return `${prefix}_${versionMark}${major}.${nextMinor}${HWPX_SAVE_EXTENSION}`
}

export function nextAvailableVersionPath(currentPath: string, exists: (filePath: string) => boolean): string {
  const dir = dirname(currentPath)
  let fileName = nextVersionFileName(basename(currentPath))
  let candidate = join(dir, fileName)
  let guard = 0
  while (exists(candidate)) {
    fileName = nextVersionFileName(fileName)
    candidate = join(dir, fileName)
    guard += 1
    if (guard > 10000) throw new Error('사용 가능한 새 판 파일명을 찾지 못했습니다.')
  }
  return candidate
}

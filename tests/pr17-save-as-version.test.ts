import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureBackup, exclusiveCreateFile, isFileExistError } from '../src/shared/hwpx/file-safety'
import {
  canSaveHwpxDocument,
  documentWindowTitle,
  ensureHwpxSavePath,
  nextAvailableVersionPath,
  nextVersionFileName
} from '../src/shared/hwpx/save-as'
import { shouldProceedAfterUnsavedPrompt } from '../src/shared/hwpx/unsaved-prompt'
import { HWP_SAVE_DISABLED_NOTICE } from '../src/shared/types'

const temps: string[] = []

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR17 save as and new version', () => {
  it('increments version suffixes, including digit growth and missing versions', () => {
    expect(nextVersionFileName('보고서_V1.0.hwpx')).toBe('보고서_V1.1.hwpx')
    expect(nextVersionFileName('보고서_V1.9.hwpx')).toBe('보고서_V1.10.hwpx')
    expect(nextVersionFileName('보고서_V1.10.hwpx')).toBe('보고서_V1.11.hwpx')
    expect(nextVersionFileName('보고서_v2.0.hwpx')).toBe('보고서_v2.1.hwpx')
    expect(nextVersionFileName('보고서.hwpx')).toBe('보고서_V1.1.hwpx')
    expect(nextVersionFileName('보고서')).toBe('보고서_V1.1.hwpx')
  })

  it('skips existing version files instead of overwriting them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-ver-'))
    temps.push(dir)
    const current = join(dir, '보고서_V1.0.hwpx')
    writeFileSync(current, 'original')
    writeFileSync(join(dir, '보고서_V1.1.hwpx'), 'taken')
    const next = nextAvailableVersionPath(current, existsSync)
    expect(next).toBe(join(dir, '보고서_V1.2.hwpx'))
  })

  it('creates a new version file with wx and leaves the original untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-newver-'))
    temps.push(dir)
    const current = join(dir, 'sample.hwpx')
    writeFileSync(current, 'original-bytes')
    const target = nextAvailableVersionPath(current, existsSync)
    exclusiveCreateFile(target, Buffer.from('new-version'))
    expect(readFileSync(current, 'utf8')).toBe('original-bytes')
    expect(readFileSync(target, 'utf8')).toBe('new-version')
    expect(() => exclusiveCreateFile(target, Buffer.from('overwrite'))).toThrow()
    try {
      exclusiveCreateFile(target, Buffer.from('overwrite'))
    } catch (error) {
      expect(isFileExistError(error)).toBe(true)
    }
    expect(readFileSync(target, 'utf8')).toBe('new-version')
  })

  it('forces the .hwpx extension on save-as paths', () => {
    expect(ensureHwpxSavePath('/tmp/out')).toBe('/tmp/out.hwpx')
    expect(ensureHwpxSavePath('/tmp/out.hwp')).toBe('/tmp/out.hwpx')
    expect(ensureHwpxSavePath('/tmp/out.txt')).toBe('/tmp/out.hwpx')
    expect(ensureHwpxSavePath('/tmp/out.hwpx')).toBe('/tmp/out.hwpx')
    expect(ensureHwpxSavePath('/tmp/out.HWPX')).toBe('/tmp/out.HWPX')
  })

  it('disables hwpx save actions for view-only hwp documents', () => {
    expect(canSaveHwpxDocument('hwpx')).toBe(true)
    expect(canSaveHwpxDocument('hwp')).toBe(false)
    expect(canSaveHwpxDocument(null)).toBe(false)
    expect(HWP_SAVE_DISABLED_NOTICE).toContain('.hwpx로 저장할 수 없습니다')
    expect(documentWindowTitle('보고서_V1.1.hwpx')).toContain('보고서_V1.1.hwpx')
  })

  it('backs up an existing save-as target even when it is the current path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-saveas-bak-'))
    temps.push(dir)
    const current = join(dir, '보고서_V1.0.hwpx')
    writeFileSync(current, 'original-bytes')
    const backedUp = new Set<string>()
    const backup = ensureBackup(current, backedUp)
    expect(backup).toBeTruthy()
    expect(existsSync(backup!)).toBe(true)
    expect(readFileSync(backup!, 'utf8')).toBe('original-bytes')
    expect(ensureBackup(current, backedUp)).toBeNull()
  })

  it('decides whether to proceed after an unsaved-changes prompt', () => {
    expect(shouldProceedAfterUnsavedPrompt({ dirty: false })).toBe(true)
    expect(shouldProceedAfterUnsavedPrompt({ dirty: true, decision: 'cancel' })).toBe(false)
    expect(shouldProceedAfterUnsavedPrompt({ dirty: true, decision: 'discard' })).toBe(true)
    expect(shouldProceedAfterUnsavedPrompt({ dirty: true, decision: 'save', saveSucceeded: true })).toBe(true)
    expect(shouldProceedAfterUnsavedPrompt({ dirty: true, decision: 'save', saveSucceeded: false })).toBe(false)
  })

  it('wires save-as, new version, dirty open confirm, and dialog-only write allowlisting', () => {
    const main = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8')
    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    const renderer = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')

    expect(main).toContain("ipcMain.handle('document:saveAs'")
    expect(main).toContain("ipcMain.handle('document:saveVersion'")
    expect(main).toContain('dialog.showSaveDialog')
    expect(main).toContain('resolveSaveAsTarget(result.filePath, existsSync)')
    expect(main).toContain('dialogSelectedPaths.add(targetPath)')
    expect(main).toContain('exclusiveCreateFile')
    expect(main).toContain('ensureBackup(targetPath, backedUp)')
    expect(main).not.toContain('targetPath !== currentPath')
    expect(main).toContain('shouldProceedAfterUnsavedPrompt')
    expect(main).toContain('allowOpenAnotherDocument')
    expect(main).toContain('문서를 저장한 뒤 다른 문서를 열까요?')
    expect(main).toContain("buttons: ['저장', '저장 안 함', '취소']")
    expect(main).toContain('ensureBackup(currentPath!')
    expect(main).toContain("label: '다른 이름으로 저장'")
    expect(main).toContain("label: '새 판 저장'")
    expect(preload).toContain('saveDocumentAs')
    expect(preload).toContain('saveDocumentNewVersion')
    expect(renderer).toContain('다른 이름으로 저장')
    expect(renderer).toContain('새 판 저장')
    expect(renderer).toContain('HWP_SAVE_DISABLED_NOTICE')
  })
})

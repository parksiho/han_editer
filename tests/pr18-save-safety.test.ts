import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureBackup } from '../src/shared/hwpx/file-safety'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import {
  resolveSaveAsTarget,
  saveAsNeedsOverwriteConfirm,
  shouldWriteSaveAsTarget
} from '../src/shared/hwpx/save-as'
import {
  dirtyAfterDocumentSavedEvent,
  dirtyAfterSaveAttempt,
  DocumentDirtySession,
  shouldClearRendererDirtyAfterSave,
  unsavedSaveCountsAsSuccess
} from '../src/shared/hwpx/save-state'
import { UnsavedPromptGate } from '../src/shared/hwpx/unsaved-prompt'

const temps: string[] = []
const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('PR18 save dirty, rewritten overwrite, and prompt gate', () => {
  it('keeps dirty when the document changes during save, including undo', async () => {
    const session = new DocumentDirtySession()
    session.openDocument()
    session.edit()
    const token = session.beginSave()
    session.edit()
    expect(session.finishSave(token)).toBe(false)
    expect(session.dirty).toBe(true)

    const bytes = readFileSync(fixturePath)
    const history = new PatchHistory(await loadHwpxPackage(bytes), bytes)
    const started = history.revision
    await history.applyTurn([])
    expect(history.revision).not.toBe(started)
    expect(
      dirtyAfterSaveAttempt({
        saveToken: { historyId: 1, revision: started },
        current: { historyId: 1, revision: history.revision }
      })
    ).toBe(true)

    const afterApply = history.revision
    await history.undo()
    expect(history.revision).not.toBe(afterApply)
    expect(
      dirtyAfterSaveAttempt({
        saveToken: { historyId: 1, revision: afterApply },
        current: { historyId: 1, revision: history.revision }
      })
    ).toBe(true)
  })

  it('clears dirty only when save, save-as, and new-version finish on the same revision', () => {
    for (const kind of ['save', 'saveAs', 'saveVersion'] as const) {
      const session = new DocumentDirtySession()
      session.openDocument()
      session.edit()
      const token = session.beginSave()
      expect(session.finishSave(token), kind).toBe(true)
      expect(session.dirty, kind).toBe(false)
    }
  })

  it('keeps renderer dirty after save events if edits landed during save', () => {
    expect(
      shouldClearRendererDirtyAfterSave({
        startedRevision: 3,
        currentRevision: 3,
        mainDirty: false
      })
    ).toBe(true)
    expect(
      shouldClearRendererDirtyAfterSave({
        startedRevision: 3,
        currentRevision: 4,
        mainDirty: false
      })
    ).toBe(false)
    expect(
      shouldClearRendererDirtyAfterSave({
        startedRevision: 3,
        currentRevision: 3,
        mainDirty: true
      })
    ).toBe(false)
    expect(dirtyAfterDocumentSavedEvent(true)).toBe(true)
    expect(dirtyAfterDocumentSavedEvent(false)).toBe(false)
    expect(unsavedSaveCountsAsSuccess(true, true)).toBe(false)
    expect(unsavedSaveCountsAsSuccess(true, false)).toBe(true)
  })

  it('asks before overwriting a rewritten save-as path and keeps the bak.hwpx backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'han-saveas-rewrite-'))
    temps.push(dir)
    const existing = join(dir, 'r.hwpx')
    writeFileSync(existing, 'existing-hwpx')

    const rewritten = resolveSaveAsTarget(join(dir, 'r.hwp'), existsSync)
    expect(rewritten.targetPath).toBe(existing)
    expect(rewritten.needsOverwriteConfirm).toBe(true)
    expect(shouldWriteSaveAsTarget(true, false)).toBe(false)
    expect(readFileSync(existing, 'utf8')).toBe('existing-hwpx')

    expect(saveAsNeedsOverwriteConfirm(join(dir, 'r.hwpx'), existing, true)).toBe(false)
    expect(resolveSaveAsTarget(join(dir, 'missing.hwp'), existsSync).needsOverwriteConfirm).toBe(false)
    expect(resolveSaveAsTarget(join(dir, 'noext'), existsSync).needsOverwriteConfirm).toBe(false)
    writeFileSync(join(dir, 'noext.hwpx'), 'taken')
    expect(resolveSaveAsTarget(join(dir, 'noext'), existsSync).needsOverwriteConfirm).toBe(true)
    expect(resolveSaveAsTarget(join(dir, 'r.txt'), existsSync).needsOverwriteConfirm).toBe(true)

    expect(shouldWriteSaveAsTarget(true, true)).toBe(true)
    const backedUp = new Set<string>()
    const backup = ensureBackup(existing, backedUp)
    expect(backup).toBeTruthy()
    expect(backup!.endsWith('.bak.hwpx')).toBe(true)
    expect(readFileSync(backup!, 'utf8')).toBe('existing-hwpx')
    writeFileSync(existing, 'overwritten')
    expect(readdirSync(dir).some((name) => name.endsWith('.bak.hwpx'))).toBe(true)
    expect(readFileSync(backup!, 'utf8')).toBe('existing-hwpx')
  })

  it('blocks overlapping close and open unsaved prompts and releases after errors', async () => {
    const gate = new UnsavedPromptGate()
    expect(gate.tryBegin()).toBe(true)
    expect(gate.tryBegin()).toBe(false)
    expect(gate.isBusy).toBe(true)
    gate.end()
    expect(gate.tryBegin()).toBe(true)
    gate.end()

    const overlapping = new UnsavedPromptGate()
    const started: string[] = []
    let releaseHold: (() => void) | undefined
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    async function runPrompt(name: string, fail = false): Promise<boolean> {
      if (!overlapping.tryBegin()) return false
      try {
        started.push(name)
        await hold
        if (fail) throw new Error('prompt failed')
        return true
      } finally {
        overlapping.end()
      }
    }

    const first = runPrompt('close')
    await Promise.resolve()
    expect(await runPrompt('close')).toBe(false)
    expect(await runPrompt('open')).toBe(false)
    releaseHold?.()
    expect(await first).toBe(true)
    expect(started).toEqual(['close'])

    await expect(runPrompt('open', true)).rejects.toThrow('prompt failed')
    expect(overlapping.isBusy).toBe(false)
    expect(await runPrompt('close')).toBe(true)
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage, saveHwpxPackage } from '../src/shared/hwpx/package'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { PatchError } from '../src/shared/hwpx/patcher'
import { captureDocumentSaveToken, dirtyAfterSaveAttempt } from '../src/shared/hwpx/save-state'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')
const EDITED_TITLE = '저장 경쟁 과제명'

async function openHistory(): Promise<PatchHistory> {
  const bytes = readFileSync(fixturePath)
  return new PatchHistory(await loadHwpxPackage(bytes), bytes)
}

function titleNodeId(history: PatchHistory): string {
  const target = history.index().formSlots.find((slot) => slot.labelText === '과제명')?.targetNodeId
  if (!target) throw new Error('과제명 칸을 찾지 못했습니다.')
  return target
}

function titleText(history: PatchHistory): string {
  return history.index().formSlots.find((slot) => slot.labelText === '과제명')?.currentText ?? ''
}

async function savedTitle(history: PatchHistory): Promise<string> {
  const bytes = await saveHwpxPackage(history.current)
  const reloaded = await loadHwpxPackage(bytes)
  return indexHwpxPackage(reloaded).formSlots.find((slot) => slot.labelText === '과제명')?.currentText ?? ''
}

describe('PR19 save during in-flight edit', () => {
  it('does not treat a mid-applyTurn save as complete unless the edited content is stored', async () => {
    const history = await openHistory()
    const before = titleText(history)
    const startedRevision = history.revision
    const applyPromise = history.applyTurn([{ type: 'fill_table_cell', nodeId: titleNodeId(history), newText: EDITED_TITLE }])

    expect(history.revision).toBe(startedRevision)
    expect(titleText(history)).toBe(before)
    const midToken = captureDocumentSaveToken(1, history.revision)
    const midBytes = await saveHwpxPackage(history.current)
    const midTitle = indexHwpxPackage(await loadHwpxPackage(midBytes)).formSlots.find((slot) => slot.labelText === '과제명')?.currentText ?? ''

    await applyPromise
    const dirty = dirtyAfterSaveAttempt({
      saveToken: midToken,
      current: { historyId: 1, revision: history.revision }
    })
    expect(titleText(history)).toBe(EDITED_TITLE)
    expect(dirty || midTitle === EDITED_TITLE).toBe(true)
    expect(history.revision).not.toBe(startedRevision)
  })

  it('does not treat a mid-undo or mid-redo save as complete unless restored content is stored', async () => {
    const history = await openHistory()
    const original = titleText(history)
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: titleNodeId(history), newText: EDITED_TITLE }])

    const undoStarted = history.revision
    const undoPromise = history.undo()
    expect(history.revision).toBe(undoStarted)
    expect(titleText(history)).toBe(EDITED_TITLE)
    const undoToken = captureDocumentSaveToken(1, history.revision)
    const undoBytes = await saveHwpxPackage(history.current)
    const undoSavedTitle = indexHwpxPackage(await loadHwpxPackage(undoBytes)).formSlots.find((slot) => slot.labelText === '과제명')?.currentText ?? ''
    await undoPromise
    const undoDirty = dirtyAfterSaveAttempt({
      saveToken: undoToken,
      current: { historyId: 1, revision: history.revision }
    })
    expect(titleText(history)).toBe(original)
    expect(undoDirty || undoSavedTitle === original).toBe(true)

    const redoStarted = history.revision
    const redoPromise = history.redo()
    expect(history.revision).toBe(redoStarted)
    expect(titleText(history)).toBe(original)
    const redoToken = captureDocumentSaveToken(1, history.revision)
    const redoBytes = await saveHwpxPackage(history.current)
    const redoSavedTitle = indexHwpxPackage(await loadHwpxPackage(redoBytes)).formSlots.find((slot) => slot.labelText === '과제명')?.currentText ?? ''
    await redoPromise
    const redoDirty = dirtyAfterSaveAttempt({
      saveToken: redoToken,
      current: { historyId: 1, revision: history.revision }
    })
    expect(titleText(history)).toBe(EDITED_TITLE)
    expect(redoDirty || redoSavedTitle === EDITED_TITLE).toBe(true)
  })

  it('waits for in-flight applyTurn, undo, and redo before saving edited content', async () => {
    const history = await openHistory()
    const original = titleText(history)
    const applyPromise = history.applyTurn([{ type: 'fill_table_cell', nodeId: titleNodeId(history), newText: EDITED_TITLE }])
    await history.waitForIdle()
    await applyPromise
    const afterApplyToken = captureDocumentSaveToken(1, history.revision)
    expect(await savedTitle(history)).toBe(EDITED_TITLE)
    expect(
      dirtyAfterSaveAttempt({
        saveToken: afterApplyToken,
        current: { historyId: 1, revision: history.revision }
      })
    ).toBe(false)

    const undoPromise = history.undo()
    await history.waitForIdle()
    await undoPromise
    expect(await savedTitle(history)).toBe(original)

    const redoPromise = history.redo()
    await history.waitForIdle()
    await redoPromise
    expect(await savedTitle(history)).toBe(EDITED_TITLE)
  })

  it('leaves revision unchanged when applyTurn fails', async () => {
    const history = await openHistory()
    const started = history.revision
    const before = titleText(history)
    await expect(
      history.applyTurn([{ type: 'fill_table_cell', nodeId: 'sec0:tblord:0:r9c9', newText: '실패' }])
    ).rejects.toBeInstanceOf(PatchError)
    expect(history.revision).toBe(started)
    expect(titleText(history)).toBe(before)
    expect(history.undoCount).toBe(0)
  })
})

export interface DocumentSaveToken {
  historyId: number
  revision: number
}

export function captureDocumentSaveToken(historyId: number, revision: number): DocumentSaveToken {
  return { historyId, revision }
}

export function documentMatchesSaveToken(
  token: DocumentSaveToken,
  current: { historyId: number; revision: number } | null
): boolean {
  return current != null && current.historyId === token.historyId && current.revision === token.revision
}

export function dirtyAfterSaveAttempt(input: {
  saveToken: DocumentSaveToken
  current: { historyId: number; revision: number } | null
}): boolean {
  return !documentMatchesSaveToken(input.saveToken, input.current)
}

export function shouldClearRendererDirtyAfterSave(input: {
  startedRevision: number
  currentRevision: number
  mainDirty?: boolean
}): boolean {
  if (input.mainDirty === true) return false
  return input.startedRevision === input.currentRevision
}

export function dirtyAfterDocumentSavedEvent(mainDirty: boolean): boolean {
  return mainDirty
}

export function unsavedSaveCountsAsSuccess(saveCompleted: boolean, stillDirty: boolean): boolean {
  return saveCompleted && !stillDirty
}

export class DocumentEditClock {
  historyId = 0
  revision = 0

  snapshot(): DocumentSaveToken {
    return captureDocumentSaveToken(this.historyId, this.revision)
  }

  openDocument(): DocumentSaveToken {
    this.historyId += 1
    this.revision = 0
    return this.snapshot()
  }

  markEdited(): DocumentSaveToken {
    this.revision += 1
    return this.snapshot()
  }
}

export class DocumentDirtySession {
  dirty = false
  readonly clock = new DocumentEditClock()

  openDocument(): void {
    this.clock.openDocument()
    this.dirty = false
  }

  edit(): void {
    this.clock.markEdited()
    this.dirty = true
  }

  beginSave(): DocumentSaveToken {
    return this.clock.snapshot()
  }

  finishSave(token: DocumentSaveToken): boolean {
    this.dirty = dirtyAfterSaveAttempt({ saveToken: token, current: this.clock.snapshot() })
    return !this.dirty
  }
}

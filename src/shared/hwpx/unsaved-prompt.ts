export type UnsavedDecision = 'save' | 'discard' | 'cancel'

export class UnsavedPromptGate {
  private busy = false

  get isBusy(): boolean {
    return this.busy
  }

  tryBegin(): boolean {
    if (this.busy) return false
    this.busy = true
    return true
  }

  end(): void {
    this.busy = false
  }
}

export function shouldProceedAfterUnsavedPrompt(input: {
  dirty: boolean
  decision?: UnsavedDecision
  saveSucceeded?: boolean
}): boolean {
  if (!input.dirty) return true
  if (input.decision === 'discard') return true
  if (input.decision === 'save') return input.saveSucceeded === true
  return false
}

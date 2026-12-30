export type UnsavedDecision = 'save' | 'discard' | 'cancel'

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

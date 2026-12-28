export const CONNECTION_TIMEOUT_MS = 10_000
export const STREAM_TIMEOUT_MS = 120_000
export const MODEL_LIST_TIMEOUT_MS = 15_000

export interface TimeoutController {
  signal: AbortSignal
  timedOut: () => boolean
  cleanup: () => void
}

export function createTimeoutController(timeoutMs: number, parent?: AbortSignal): TimeoutController {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onParentAbort = () => {
    controller.abort()
  }

  if (parent) {
    if (parent.aborted) controller.abort()
    else parent.addEventListener('abort', onParentAbort, { once: true })
  }

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    }
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name
  return name === 'AbortError' || name === 'TimeoutError'
}

const inflight = new Map<string, AbortController>()

export function registerInFlight(id: string, controller: AbortController): AbortController {
  const previous = inflight.get(id)
  if (previous && previous !== controller) previous.abort()
  inflight.set(id, controller)
  return controller
}

export function unregisterInFlight(id: string, controller?: AbortController): void {
  const current = inflight.get(id)
  if (!current) return
  if (controller && current !== controller) return
  inflight.delete(id)
}

export function abortAllInFlight(): number {
  const controllers = [...inflight.values()]
  inflight.clear()
  for (const controller of controllers) {
    if (!controller.signal.aborted) controller.abort()
  }
  return controllers.length
}

export function inFlightCount(): number {
  return inflight.size
}

export function listInFlightIds(): string[] {
  return [...inflight.keys()]
}

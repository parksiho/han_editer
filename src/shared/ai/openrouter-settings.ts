import type { AiSettings } from '../types'

export function mergeOpenRouterLoginSettings(
  current: AiSettings,
  incoming?: Pick<AiSettings, 'openrouterModel'> | null
): AiSettings {
  if (!incoming) return current
  return { ...current, openrouterModel: incoming.openrouterModel ?? current.openrouterModel }
}

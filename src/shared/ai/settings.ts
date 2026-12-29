import { DEFAULT_AI_SETTINGS, type AiSettings, type OllamaInputLimit } from '../types'

export const OLLAMA_INPUT_LIMIT_OPTIONS: Array<{ value: OllamaInputLimit; label: string }> = [
  { value: 'auto', label: '자동' },
  { value: 32768, label: '32K' },
  { value: 65536, label: '64K' },
  { value: 131072, label: '128K' }
]

export function normalizeOllamaInputLimit(value: unknown): OllamaInputLimit {
  if (value === 32768 || value === 65536 || value === 131072) return value
  if (value === '32768' || value === '65536' || value === '131072') return Number(value) as OllamaInputLimit
  return 'auto'
}

export function normalizeAiSettings(input: Partial<AiSettings> | Record<string, unknown> | null | undefined): AiSettings {
  const source = input && typeof input === 'object' ? input : {}
  const merged = { ...DEFAULT_AI_SETTINGS, ...source } as AiSettings
  return {
    ...merged,
    ollamaInputLimit: normalizeOllamaInputLimit((source as { ollamaInputLimit?: unknown }).ollamaInputLimit ?? merged.ollamaInputLimit)
  }
}

export function mergeAiSettings(
  current: Partial<AiSettings> | Record<string, unknown> | null | undefined,
  incoming: Partial<AiSettings> | Record<string, unknown> | null | undefined
): AiSettings {
  return normalizeAiSettings({
    ...(current && typeof current === 'object' ? current : {}),
    ...(incoming && typeof incoming === 'object' ? incoming : {})
  })
}

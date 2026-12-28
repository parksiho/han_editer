import { HttpUrlError, isAllowedHttpBaseUrl, validateHttpBaseUrl } from './http-url'

export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434'

export class OllamaUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OllamaUrlError'
  }
}

export function validateOllamaBaseUrl(raw: string | undefined | null): string {
  try {
    return validateHttpBaseUrl(raw, { label: 'Ollama', fallback: DEFAULT_OLLAMA_BASE_URL })
  } catch (error) {
    if (error instanceof HttpUrlError) throw new OllamaUrlError(error.message)
    throw error
  }
}

export function isAllowedOllamaBaseUrl(raw: string | undefined | null): boolean {
  return isAllowedHttpBaseUrl(raw, { label: 'Ollama', fallback: DEFAULT_OLLAMA_BASE_URL })
}

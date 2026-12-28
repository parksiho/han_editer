export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434'

export class OllamaUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OllamaUrlError'
  }
}

export function validateOllamaBaseUrl(raw: string | undefined | null): string {
  const value = (raw ?? '').trim() || DEFAULT_OLLAMA_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new OllamaUrlError('Ollama 주소가 올바른 URL이 아닙니다. http:// 또는 https:// 주소만 사용할 수 있습니다.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OllamaUrlError('Ollama 주소는 http:// 또는 https:// 만 허용됩니다. file://, javascript: 등 다른 스킴은 사용할 수 없습니다.')
  }
  if (!parsed.hostname) {
    throw new OllamaUrlError('Ollama 주소에 호스트가 없습니다.')
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new OllamaUrlError('Ollama 주소로 링크 로컬/메타데이터 IP(169.254.0.0/16)는 사용할 수 없습니다.')
  }
  return parsed.toString().replace(/\/$/, '')
}

function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === '169.254.169.254') return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  const octets = ipv4.slice(1).map((part) => Number(part))
  if (octets.some((n) => n > 255)) return false
  return octets[0] === 169 && octets[1] === 254
}

export function isAllowedOllamaBaseUrl(raw: string | undefined | null): boolean {
  try {
    validateOllamaBaseUrl(raw)
    return true
  } catch {
    return false
  }
}

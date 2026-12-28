export class HttpUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HttpUrlError'
  }
}

function parseIpv4Octets(host: string): number[] | null {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return null
  const octets = ipv4.slice(1).map((part) => Number(part))
  if (octets.some((n) => n > 255)) return null
  return octets
}

function isLinkLocalIpv4(octets: number[]): boolean {
  return octets[0] === 169 && octets[1] === 254
}

function mappedIpv4Octets(host: string): number[] | null {
  const dotted = /^(?:(?:0:){5}|::)ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host)
  if (dotted) return parseIpv4Octets(dotted[1])
  const hex = /^(?:(?:0:){5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host)
  if (!hex) return null
  const hi = Number.parseInt(hex[1], 16)
  const lo = Number.parseInt(hex[2], 16)
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null
  return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]
}

export function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === '169.254.169.254') return true
  const ipv4 = parseIpv4Octets(host)
  if (ipv4) return isLinkLocalIpv4(ipv4)
  const mapped = mappedIpv4Octets(host)
  return Boolean(mapped && isLinkLocalIpv4(mapped))
}

export function validateHttpBaseUrl(
  raw: string | undefined | null,
  options: { label: string; fallback?: string }
): string {
  const value = (raw ?? '').trim() || options.fallback || ''
  if (!value) {
    throw new HttpUrlError(`${options.label} 주소가 비어 있습니다. http:// 또는 https:// 주소를 입력해 주세요.`)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new HttpUrlError(`${options.label} 주소가 올바른 URL이 아닙니다. http:// 또는 https:// 주소만 사용할 수 있습니다.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpUrlError(
      `${options.label} 주소는 http:// 또는 https:// 만 허용됩니다. file://, javascript: 등 다른 스킴은 사용할 수 없습니다.`
    )
  }
  if (!parsed.hostname) {
    throw new HttpUrlError(`${options.label} 주소에 호스트가 없습니다.`)
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw new HttpUrlError(`${options.label} 주소로 링크 로컬/메타데이터 IP(169.254.0.0/16)는 사용할 수 없습니다.`)
  }
  return parsed.toString().replace(/\/$/, '')
}

export function isAllowedHttpBaseUrl(raw: string | undefined | null, options: { label: string; fallback?: string }): boolean {
  try {
    validateHttpBaseUrl(raw, options)
    return true
  } catch {
    return false
  }
}

export function normalizeOpenAiCompatBaseUrl(raw: string | undefined | null): string {
  const base = validateHttpBaseUrl(raw, { label: 'Custom Base URL' })
  const parsed = new URL(base)
  if (!parsed.pathname || parsed.pathname === '/') {
    return `${base}/v1`
  }
  return base
}

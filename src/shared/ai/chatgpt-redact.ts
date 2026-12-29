const SECRET_KEYS = [
  'access_token',
  'refresh_token',
  'id_token',
  'id_token_hint',
  'code_verifier',
  'code_challenge',
  'authorization_code',
  'client_secret'
]

const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+=/]+/gi
const AUTH_URL_RE = /https:\/\/auth\.openai\.com\/[^\s"'\\]+/gi

export function redactSecrets(value: string): string {
  let next = value.replace(JWT_RE, '[redacted]').replace(BEARER_RE, 'Bearer [redacted]')
  next = next.replace(AUTH_URL_RE, 'https://auth.openai.com/[redacted]')
  for (const key of SECRET_KEYS) {
    const pattern = new RegExp(`(${key}\\s*[=:]\\s*)([^&\\s"',}]+)`, 'gi')
    next = next.replace(pattern, `$1[redacted]`)
  }
  next = next.replace(/([?&]code=)[^&\s"']+/gi, '$1[redacted]')
  return next
}

export function redactUnknown(error: unknown): string {
  if (error instanceof Error) return redactSecrets(error.message)
  return redactSecrets(String(error))
}

export function containsSecretMaterial(value: string, secrets: string[]): boolean {
  return secrets.some((secret) => Boolean(secret) && value.includes(secret))
}

const SECRET_KEYS = ['code', 'code_verifier', 'code_challenge', 'key', 'api_key', 'authorization']

const OPENROUTER_KEY_RE = /sk-or-v1-[A-Za-z0-9_-]+/gi
const BEARER_RE = /Bearer\s+[A-Za-z0-9._\-+=/]+/gi
const AUTH_URL_RE = /https:\/\/openrouter\.ai\/[^\s"'\\]+/gi

export function redactOpenRouterSecrets(value: string): string {
  let next = value.replace(OPENROUTER_KEY_RE, '[redacted]').replace(BEARER_RE, 'Bearer [redacted]')
  next = next.replace(AUTH_URL_RE, 'https://openrouter.ai/[redacted]')
  for (const key of SECRET_KEYS) {
    const pattern = new RegExp(`(${key}\\s*[=:]\\s*)([^&\\s"',}]+)`, 'gi')
    next = next.replace(pattern, `$1[redacted]`)
  }
  next = next.replace(/([?&]code=)[^&\s"']+/gi, '$1[redacted]')
  next = next.replace(/(\/callback\/)[A-Za-z0-9_-]+/gi, '$1[redacted]')
  return next
}

export function redactOpenRouterUnknown(error: unknown): string {
  if (error instanceof Error) return redactOpenRouterSecrets(error.message)
  return redactOpenRouterSecrets(String(error))
}

export function containsOpenRouterSecret(value: string, secrets: string[]): boolean {
  return secrets.some((secret) => Boolean(secret) && value.includes(secret))
}

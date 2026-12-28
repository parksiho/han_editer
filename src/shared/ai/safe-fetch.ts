import { HttpUrlError } from './http-url'

export const SAFE_FETCH_REDIRECT = 'error' as const

export class RedirectBlockedError extends Error {
  readonly status: number

  constructor(status: number, location?: string | null) {
    super(
      location
        ? `리다이렉트 응답(${status})은 보안상 허용되지 않습니다. Location=${location}`
        : `리다이렉트 응답(${status})은 보안상 허용되지 않습니다.`
    )
    this.name = 'RedirectBlockedError'
    this.status = status
  }
}

function isRedirectFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const text = `${(error as Error).message ?? ''} ${(error as { cause?: { message?: string } }).cause?.message ?? ''}`.toLowerCase()
  return text.includes('redirect')
}

export async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: SAFE_FETCH_REDIRECT })
  } catch (error) {
    if (isRedirectFailure(error)) {
      throw new RedirectBlockedError(302)
    }
    throw error
  }
  if (response.status >= 300 && response.status < 400) {
    throw new RedirectBlockedError(response.status, response.headers.get('location'))
  }
  return response
}

export function redirectBlockedMessage(error: unknown): string | null {
  if (error instanceof RedirectBlockedError) return error.message
  if (error instanceof HttpUrlError) return error.message
  return null
}

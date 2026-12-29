import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { CHATGPT_CALLBACK_HOST, CHATGPT_CALLBACK_PATH, CHATGPT_PREFERRED_CALLBACK_PORT, CHATGPT_SIGN_IN_TIMEOUT_MS } from './chatgpt-constants'
import { loopbackRedirectUri } from './chatgpt-pkce'

export interface LoopbackCallback {
  code?: string
  state?: string
  clientId?: string
  scope?: string
  error?: string
  errorDescription?: string
}

export interface LoopbackListener {
  redirectUri: string
  port: number
  result: Promise<LoopbackCallback>
  close: () => Promise<void>
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title></head><body><p>${body}</p></body></html>`
}

function parseCallback(url: URL): LoopbackCallback {
  return {
    code: url.searchParams.get('code') ?? undefined,
    state: url.searchParams.get('state') ?? undefined,
    clientId: url.searchParams.get('client_id') ?? undefined,
    scope: url.searchParams.get('scope') ?? undefined,
    error: url.searchParams.get('error') ?? undefined,
    errorDescription: url.searchParams.get('error_description') ?? undefined
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('error', onError)
      reject(error)
    }
    server.once('error', onError)
    server.listen(port, CHATGPT_CALLBACK_HOST, () => {
      server.off('error', onError)
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('loopback 콜백 서버 주소를 확인하지 못했습니다.'))
        return
      }
      resolve(address.port)
    })
  })
}

export async function startLoopbackListener(options?: {
  timeoutMs?: number
  signal?: AbortSignal
  preferredPort?: number
}): Promise<LoopbackListener> {
  const timeoutMs = options?.timeoutMs ?? CHATGPT_SIGN_IN_TIMEOUT_MS
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let resolveResult: (value: LoopbackCallback) => void = () => undefined
  let rejectResult: (error: Error) => void = () => undefined
  const result = new Promise<LoopbackCallback>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })

  const finish = (error?: Error, value?: LoopbackCallback) => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    options?.signal?.removeEventListener('abort', onAbort)
    if (error) rejectResult(error)
    else if (value) resolveResult(value)
  }

  const onAbort = () => {
    finish(Object.assign(new Error('ChatGPT 로그인이 취소되었습니다.'), { name: 'AbortError' }))
  }

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? ''
    if (!host.startsWith(`${CHATGPT_CALLBACK_HOST}:`) && host !== CHATGPT_CALLBACK_HOST) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('invalid host')
      return
    }
    const url = new URL(req.url ?? '/', `http://${CHATGPT_CALLBACK_HOST}`)
    if (req.method !== 'GET' || url.pathname !== CHATGPT_CALLBACK_PATH) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    const callback = parseCallback(url)
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(htmlPage('Sign in with ChatGPT', '로그인이 완료되었습니다. 이 창을 닫고 앱으로 돌아가 주세요.'))
    finish(undefined, callback)
  }

  let server = createServer(handler)
  let port: number
  try {
    port = await listen(server, options?.preferredPort ?? CHATGPT_PREFERRED_CALLBACK_PORT)
  } catch {
    server = createServer(handler)
    port = await listen(server, 0)
  }

  timer = setTimeout(() => {
    finish(new Error('ChatGPT 로그인 시간이 초과되었습니다. 다시 시도해 주세요.'))
  }, timeoutMs)

  if (options?.signal) {
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }

  const closeServer = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
    })

  const close = async () => {
    finish(Object.assign(new Error('ChatGPT 로그인이 취소되었습니다.'), { name: 'AbortError' }))
    await closeServer()
  }

  void result.then(
    () => {
      void closeServer()
    },
    () => {
      void closeServer()
    }
  )

  return {
    redirectUri: loopbackRedirectUri(port),
    port,
    result,
    close
  }
}

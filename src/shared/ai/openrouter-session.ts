import { createTimeoutController, isAbortError } from './abort'
import { startLoopbackListener, type LoopbackListener } from './chatgpt-loopback'
import {
  OPENROUTER_APP_NAME,
  OPENROUTER_BIND_HOST,
  OPENROUTER_CALLBACK_HOST,
  OPENROUTER_CALLBACK_PATH_PREFIX,
  OPENROUTER_EXCHANGE_TIMEOUT_MS,
  OPENROUTER_SIGN_IN_TIMEOUT_MS
} from './openrouter-constants'
import {
  buildOpenRouterAuthorizationUrl,
  createOpenRouterCsrfToken,
  createOpenRouterPkcePair,
  exchangeOpenRouterCode,
  statesMatch
} from './openrouter-oauth'
import { redactOpenRouterUnknown } from './openrouter-redact'
import { safeFetch } from './safe-fetch'

export interface OpenRouterKeyStore {
  encryptionAvailable(): boolean
  hasKey(): boolean
  getKey(): string
  saveKey(key: string): void
  clearKey(): void
}

export interface OpenRouterPublicStatus {
  connected: boolean
  encryptionAvailable: boolean
}

export interface OpenRouterSessionDeps {
  store: OpenRouterKeyStore
  openExternal: (url: string) => Promise<void>
  fetchImpl?: typeof fetch
  startListener?: typeof startLoopbackListener
}

export interface OpenRouterSignInOptions {
  signal?: AbortSignal
  timeoutMs?: number
  exchangeTimeoutMs?: number
}

export class OpenRouterSession {
  private activeListener: LoopbackListener | null = null
  private signInAbort: AbortController | null = null
  private signInGeneration = 0

  constructor(private readonly deps: OpenRouterSessionDeps) {}

  getPublicStatus(): OpenRouterPublicStatus {
    return {
      connected: this.deps.store.hasKey(),
      encryptionAvailable: this.deps.store.encryptionAvailable()
    }
  }

  getApiKey(): string {
    return this.deps.store.getKey()
  }

  cancelSignIn(): void {
    this.signInGeneration += 1
    this.signInAbort?.abort()
    void this.activeListener?.close()
  }

  disconnect(): OpenRouterPublicStatus {
    this.cancelSignIn()
    this.deps.store.clearKey()
    return this.getPublicStatus()
  }

  async signIn(options: OpenRouterSignInOptions = {}): Promise<OpenRouterPublicStatus> {
    if (!this.deps.store.encryptionAvailable()) {
      throw new Error('OS 보안 저장소(safeStorage)를 사용할 수 없어 OpenRouter 로그인을 진행하지 않습니다. 평문 저장은 허용되지 않습니다.')
    }
    this.cancelSignIn()
    const generation = this.signInGeneration
    const abort = new AbortController()
    this.signInAbort = abort
    const onOuterAbort = () => abort.abort()
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })

    const csrf = createOpenRouterCsrfToken()
    const state = createOpenRouterCsrfToken()
    const pkce = createOpenRouterPkcePair()
    const callbackPath = `${OPENROUTER_CALLBACK_PATH_PREFIX}/${csrf}`
    const startListener = this.deps.startListener ?? startLoopbackListener
    const listener = await startListener({
      timeoutMs: options.timeoutMs ?? OPENROUTER_SIGN_IN_TIMEOUT_MS,
      signal: abort.signal,
      preferredPort: 0,
      bindHost: OPENROUTER_BIND_HOST,
      callbackHost: OPENROUTER_CALLBACK_HOST,
      callbackPath,
      allowedHosts: [OPENROUTER_BIND_HOST, OPENROUTER_CALLBACK_HOST],
      cancelMessage: 'OpenRouter 로그인이 취소되었습니다.',
      timeoutMessage: 'OpenRouter 로그인 시간이 초과되었습니다. 다시 시도해 주세요.',
      successTitle: 'OpenRouter',
      successBody: '로그인이 완료되었습니다. 이 창을 닫고 앱으로 돌아가 주세요.'
    })
    this.activeListener = listener
    void listener.result.catch(() => undefined)

    let exchangeTimeout: ReturnType<typeof createTimeoutController> | null = null
    try {
      const authUrl = buildOpenRouterAuthorizationUrl({
        callbackUrl: listener.redirectUri,
        codeChallenge: pkce.challenge,
        state,
        keyLabel: OPENROUTER_APP_NAME
      })
      await this.deps.openExternal(authUrl)
      const callback = await listener.result
      if (callback.error === 'access_denied') {
        throw new Error('OpenRouter 로그인이 거부되었습니다.')
      }
      if (callback.error) {
        throw new Error('OpenRouter 로그인에 실패했습니다.')
      }
      if (!statesMatch(callback.state, state)) {
        throw new Error('OpenRouter 로그인 state가 일치하지 않아 요청을 거부했습니다.')
      }
      if (!callback.code) {
        throw new Error('OpenRouter 로그인 콜백에 authorization code가 없습니다.')
      }
      exchangeTimeout = createTimeoutController(options.exchangeTimeoutMs ?? OPENROUTER_EXCHANGE_TIMEOUT_MS, abort.signal)
      const key = await exchangeOpenRouterCode(
        { code: callback.code, codeVerifier: pkce.verifier, signal: exchangeTimeout.signal },
        this.fetchImpl()
      )
      if (!this.isCurrentAttempt(generation, abort)) {
        throw Object.assign(new Error('OpenRouter 로그인이 취소되었습니다.'), { name: 'AbortError' })
      }
      this.deps.store.saveKey(key)
      return this.getPublicStatus()
    } catch (error) {
      if (exchangeTimeout?.timedOut()) {
        throw new Error('OpenRouter 키 교환 시간이 초과되었습니다. 다시 시도해 주세요.')
      }
      if (abort.signal.aborted || isAbortError(error) || !this.isCurrentAttempt(generation, abort)) {
        throw new Error('OpenRouter 로그인이 취소되었습니다.')
      }
      throw new Error(redactOpenRouterUnknown(error))
    } finally {
      exchangeTimeout?.cleanup()
      options.signal?.removeEventListener('abort', onOuterAbort)
      await listener.close().catch(() => undefined)
      if (this.activeListener === listener) this.activeListener = null
      if (this.signInAbort === abort) this.signInAbort = null
    }
  }

  private isCurrentAttempt(generation: number, abort: AbortController): boolean {
    return this.signInGeneration === generation && this.signInAbort === abort && !abort.signal.aborted
  }

  private fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? (safeFetch as typeof fetch)
  }
}

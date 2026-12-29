import {
  CHATGPT_APP_NAME,
  CHATGPT_DYNAMIC_CLIENT_ID,
  CHATGPT_ISSUER,
  CHATGPT_REFRESH_SKEW_MS
} from './chatgpt-constants'
import { verifyChatGptIdToken, type IdTokenVerifyOptions } from './chatgpt-id-token'
import { startLoopbackListener, type LoopbackListener } from './chatgpt-loopback'
import {
  ChatGptOAuthError,
  exchangeAuthorizationCode,
  grantedScopesFromToken,
  isTerminalRefreshError,
  loadOpenIdConfiguration,
  parseEarliestRefreshAt,
  refreshAccessToken,
  revokeRefreshToken,
  tokenExpiryMs,
  type OpenIdConfiguration,
  type TokenResponse
} from './chatgpt-oauth'
import {
  buildAuthorizationUrl,
  createAuthorizationAttempt,
  hasPlanUsageScope,
  isIssuedClientId,
  parseGrantedScopes,
  timingSafeEqualText,
  type AuthorizationAttempt
} from './chatgpt-pkce'
import { redactSecrets, redactUnknown } from './chatgpt-redact'
import { safeFetch } from './safe-fetch'
import type { ChatGptCredentialRecord, ChatGptCredentialStore, ChatGptPublicStatus } from './chatgpt-store'

export interface ChatGptSessionDeps {
  store: ChatGptCredentialStore
  openExternal: (url: string) => Promise<void>
  fetchImpl?: typeof fetch
  now?: () => number
  startListener?: typeof startLoopbackListener
  verifyIdToken?: (idToken: string, options: IdTokenVerifyOptions) => ReturnType<typeof verifyChatGptIdToken>
  appName?: string
}

export interface ChatGptSignInOptions {
  clientId?: string
  newProfile?: boolean
  enablePlanUsage?: boolean
  signal?: AbortSignal
  timeoutMs?: number
}

export class ChatGptSession {
  private refreshLock: Promise<string> | null = null
  private discovery: OpenIdConfiguration | null = null
  private activeListener: LoopbackListener | null = null
  private signInAbort: AbortController | null = null

  constructor(private readonly deps: ChatGptSessionDeps) {}

  getPublicStatus(): ChatGptPublicStatus {
    return this.deps.store.getPublicStatus()
  }

  markWelcomeSeen(): ChatGptPublicStatus {
    this.deps.store.markWelcomeSeen()
    return this.getPublicStatus()
  }

  cancelSignIn(): void {
    this.signInAbort?.abort()
    void this.activeListener?.close()
  }

  async signIn(options: ChatGptSignInOptions = {}): Promise<ChatGptPublicStatus> {
    if (!this.deps.store.encryptionAvailable()) {
      throw new Error('OS 보안 저장소(safeStorage)를 사용할 수 없어 ChatGPT 로그인을 진행하지 않습니다. 평문 저장은 허용되지 않습니다.')
    }
    this.cancelSignIn()
    const abort = new AbortController()
    this.signInAbort = abort
    const onOuterAbort = () => abort.abort()
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })

    const hostId = this.deps.store.loadHostId()
    const existing = this.resolveExistingRegistration(options)
    const isNewRegistration = !existing?.clientId
    const pendingClientId = existing?.clientId ?? CHATGPT_DYNAMIC_CLIENT_ID
    const startListener = this.deps.startListener ?? startLoopbackListener
    const listener = await startListener({ timeoutMs: options.timeoutMs, signal: abort.signal })
    this.activeListener = listener

    try {
      const attempt = createAuthorizationAttempt({
        redirectUri: listener.redirectUri,
        clientId: pendingClientId,
        hostId,
        isNewRegistration
      })
      const credentials = existing?.clientId ? this.deps.store.readCredentials(existing.clientId) : null
      const registration = existing?.clientId ? this.deps.store.findRegistration(existing.clientId) : undefined
      const authUrl = buildAuthorizationUrl({
        attempt,
        appName: this.deps.appName ?? CHATGPT_APP_NAME,
        idTokenHint: credentials?.id_token,
        loginHint: credentials?.email ?? registration?.email,
        promptConsent: Boolean(options.enablePlanUsage)
      })
      await this.deps.openExternal(authUrl)
      const callback = await listener.result
      return await this.completeCallback(attempt, callback, existing)
    } catch (error) {
      throw new Error(redactUnknown(error))
    } finally {
      options.signal?.removeEventListener('abort', onOuterAbort)
      await listener.close().catch(() => undefined)
      if (this.activeListener === listener) this.activeListener = null
      if (this.signInAbort === abort) this.signInAbort = null
    }
  }

  async getAccessToken(): Promise<string> {
    const credentials = this.deps.store.getActiveCredentials()
    if (!credentials) throw new Error('ChatGPT 계정으로 로그인해 주세요.')
    if (!hasPlanUsageScope(credentials.scopes)) {
      throw new Error('ChatGPT 플랜 사용 권한이 없습니다. 설정에서 ChatGPT 플랜 사용을 허용해 주세요.')
    }
    if (!this.needsRefresh(credentials)) return credentials.access_token
    if (!this.refreshLock) {
      this.refreshLock = this.refreshActiveTokens().finally(() => {
        this.refreshLock = null
      })
    }
    return this.refreshLock
  }

  async signOut(): Promise<{ status: ChatGptPublicStatus; revocationConfirmed: boolean; message?: string }> {
    this.cancelSignIn()
    const credentials = this.deps.store.getActiveCredentials()
    const registration = this.deps.store.getActiveRegistration()
    if (!credentials || !registration) {
      return { status: this.getPublicStatus(), revocationConfirmed: true }
    }
    let revocationConfirmed = false
    let message: string | undefined
    try {
      const discovery = await this.getDiscovery()
      if (!discovery.revocation_endpoint) {
        throw new Error('revocation_endpoint를 확인할 수 없습니다.')
      }
      await this.revokeWithRetry(credentials.refresh_token, credentials.client_id, discovery.revocation_endpoint)
      revocationConfirmed = true
    } catch {
      revocationConfirmed = false
      message = '원격 세션 종료가 확인되지 않았습니다. ChatGPT 설정에서 앱 연결을 해제할 수 있습니다.'
    }
    this.deps.store.clearTokens(registration.clientId)
    return { status: this.getPublicStatus(), revocationConfirmed, message }
  }

  private resolveExistingRegistration(options: ChatGptSignInOptions) {
    if (options.newProfile) return null
    if (options.clientId) return this.deps.store.findRegistration(options.clientId) ?? null
    const active = this.deps.store.getActiveRegistration()
    if (active) return active
    const first = this.deps.store.getPublicStatus().accounts[0]
    return first ? this.deps.store.findRegistration(first.clientId) ?? null : null
  }

  private async completeCallback(
    attempt: AuthorizationAttempt,
    callback: { code?: string; state?: string; clientId?: string; scope?: string; error?: string },
    existing: { clientId: string; issuer: string; subject: string } | null
  ): Promise<ChatGptPublicStatus> {
    if (!callback.state || !timingSafeEqualText(callback.state, attempt.state)) {
      throw new Error('ChatGPT 로그인 state가 일치하지 않아 요청을 거부했습니다.')
    }
    if (callback.error === 'access_denied') {
      throw new Error('ChatGPT 로그인이 거부되었습니다. ChatGPT 플랜 사용을 허용하려면 설정에서 다시 로그인해 주세요.')
    }
    if (callback.error) {
      throw new Error(redactSecrets(`ChatGPT 로그인에 실패했습니다. ${callback.error}`))
    }
    if (!callback.code) {
      throw new Error('ChatGPT 로그인 콜백에 authorization code가 없습니다.')
    }

    let issuedClientId = attempt.clientId
    if (attempt.isNewRegistration) {
      if (!callback.clientId || !isIssuedClientId(callback.clientId)) {
        throw new Error('ChatGPT 클라이언트 등록이 완료되지 않았습니다.')
      }
      issuedClientId = callback.clientId
      this.deps.store.saveIssuedClientId(issuedClientId, attempt.hostId)
    } else if (callback.clientId && callback.clientId !== attempt.clientId) {
      throw new Error('콜백의 client_id가 선택한 ChatGPT 계정 등록과 다릅니다.')
    }

    let tokens: TokenResponse
    try {
      tokens = await exchangeAuthorizationCode(
        {
          clientId: issuedClientId,
          code: callback.code,
          codeVerifier: attempt.pkce.verifier,
          redirectUri: attempt.redirectUri,
          tokenEndpoint: (await this.getDiscovery()).token_endpoint
        },
        this.fetchImpl()
      )
    } catch (error) {
      if (error instanceof ChatGptOAuthError && error.code === 'invalid_grant') {
        throw new Error('인증 코드가 만료되었거나 이미 사용되었습니다. 발급된 client_id로 다시 로그인해 주세요.')
      }
      throw error
    }

    if (typeof tokens.id_token !== 'string' || !tokens.id_token) {
      throw new Error('ChatGPT가 검증 가능한 ID 토큰을 반환하지 않았습니다. 다시 로그인해 주세요.')
    }
    if (typeof tokens.access_token !== 'string' || !tokens.access_token) {
      throw new Error('ChatGPT 액세스 토큰을 받지 못했습니다.')
    }

    const discovery = await this.getDiscovery()
    const verify = this.deps.verifyIdToken ?? verifyChatGptIdToken
    const identity = await verify(tokens.id_token, {
      clientId: issuedClientId,
      nonce: attempt.nonce,
      issuer: discovery.issuer,
      jwksUri: discovery.jwks_uri
    })

    if (existing?.subject && (existing.issuer !== identity.issuer || existing.subject !== identity.subject)) {
      throw new Error('다시 로그인한 ChatGPT 계정이 선택한 계정과 일치하지 않습니다.')
    }

    const scopes = grantedScopesFromToken(tokens)
    const savedAt = this.now()
    const record: ChatGptCredentialRecord = {
      email: identity.email,
      name: identity.name,
      issuer: identity.issuer || CHATGPT_ISSUER,
      subject: identity.subject,
      client_id: issuedClientId,
      ext_agent_host_id: attempt.hostId,
      id_token: tokens.id_token,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? '',
      token_type: tokens.token_type ?? 'Bearer',
      expires_in: tokens.expires_in ?? 3600,
      expires_at: tokenExpiryMs(tokens, savedAt),
      earliest_refresh_at: parseEarliestRefreshAt(tokens.earliest_refresh_at) ?? undefined,
      scopes,
      saved_at: new Date(savedAt).toISOString()
    }
    this.deps.store.saveCredentials(record, true)
    return this.getPublicStatus()
  }

  private needsRefresh(credentials: ChatGptCredentialRecord): boolean {
    const now = this.now()
    if (credentials.earliest_refresh_at && now >= credentials.earliest_refresh_at) return true
    return now >= credentials.expires_at - CHATGPT_REFRESH_SKEW_MS
  }

  private async refreshActiveTokens(): Promise<string> {
    const credentials = this.deps.store.getActiveCredentials()
    if (!credentials?.refresh_token) {
      throw new Error('ChatGPT 세션을 갱신할 수 없습니다. 다시 로그인해 주세요.')
    }
    try {
      const tokens = await refreshAccessToken(
        {
          clientId: credentials.client_id,
          refreshToken: credentials.refresh_token,
          tokenEndpoint: (await this.getDiscovery()).token_endpoint
        },
        this.fetchImpl()
      )
      const savedAt = this.now()
      const next = this.deps.store.replaceTokens(credentials.client_id, {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token ?? credentials.refresh_token,
        id_token: tokens.id_token ?? credentials.id_token,
        token_type: tokens.token_type ?? credentials.token_type,
        expires_in: tokens.expires_in ?? 3600,
        expires_at: tokenExpiryMs(tokens, savedAt),
        earliest_refresh_at: parseEarliestRefreshAt(tokens.earliest_refresh_at) ?? undefined,
        scopes: tokens.scope ? parseGrantedScopes(tokens.scope) : credentials.scopes,
        saved_at: new Date(savedAt).toISOString()
      })
      return next.access_token
    } catch (error) {
      if (error instanceof ChatGptOAuthError && isTerminalRefreshError(error.code)) {
        this.deps.store.clearTokens(credentials.client_id)
        throw new Error('ChatGPT 세션이 만료되었거나 해제되었습니다. 다시 로그인해 주세요.')
      }
      if (error instanceof ChatGptOAuthError && error.code === 'invalid_client') {
        throw new Error('ChatGPT 클라이언트 구성이 올바르지 않습니다.')
      }
      throw new Error(redactUnknown(error))
    }
  }

  private async revokeWithRetry(refreshToken: string, clientId: string, revocationEndpoint: string): Promise<void> {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await revokeRefreshToken({ clientId, refreshToken, revocationEndpoint }, this.fetchImpl())
        return
      } catch (error) {
        lastError = error
        const status = error instanceof ChatGptOAuthError ? error.status : 0
        if (status > 0 && status < 500) throw error
        await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt))
      }
    }
    throw lastError instanceof Error ? lastError : new Error('세션 종료에 실패했습니다.')
  }

  private async getDiscovery(): Promise<OpenIdConfiguration> {
    if (this.discovery) return this.discovery
    this.discovery = await loadOpenIdConfiguration(this.fetchImpl())
    return this.discovery
  }

  private fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? (safeFetch as typeof fetch)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

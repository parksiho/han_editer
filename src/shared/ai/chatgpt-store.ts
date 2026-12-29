import { randomUUID } from 'node:crypto'
import { CHATGPT_DYNAMIC_CLIENT_ID } from './chatgpt-constants'

export interface SecretBox {
  isAvailable(): boolean
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

export interface TextFileStore {
  read(path: string): string | null
  write(path: string, contents: string): void
}

export interface ChatGptCredentialRecord {
  email?: string
  name?: string
  issuer: string
  subject: string
  client_id: string
  ext_agent_host_id: string
  id_token: string
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  expires_at: number
  earliest_refresh_at?: number
  scopes: string[]
  saved_at: string
}

export interface ChatGptPublicAccount {
  clientId: string
  email?: string
  name?: string
  label: string
  planUsageEnabled: boolean
  signedIn: boolean
}

export interface ChatGptPublicStatus {
  signedIn: boolean
  planUsageEnabled: boolean
  encryptionAvailable: boolean
  welcomeSeen: boolean
  accountLabel: string
  email?: string
  name?: string
  accounts: ChatGptPublicAccount[]
}

interface StoredRegistration {
  clientId: string
  issuer: string
  subject: string
  email?: string
  name?: string
  encrypted?: string
}

interface StoreFile {
  hostId: string
  activeClientId: string | null
  welcomeSeen: boolean
  registrations: StoredRegistration[]
}

export class ChatGptCredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly files: TextFileStore,
    private readonly secrets: SecretBox
  ) {}

  encryptionAvailable(): boolean {
    return this.secrets.isAvailable()
  }

  loadHostId(): string {
    const data = this.readFile()
    if (data.hostId) return data.hostId
    const hostId = `urn:uuid:${randomUUID()}`
    data.hostId = hostId
    this.writeFile(data)
    return hostId
  }

  getPublicStatus(): ChatGptPublicStatus {
    const data = this.readFile()
    const accounts = data.registrations.map((registration) => this.toPublicAccount(registration, data.activeClientId))
    const active = accounts.find((account) => account.clientId === data.activeClientId)
    return {
      signedIn: Boolean(active?.signedIn),
      planUsageEnabled: Boolean(active?.planUsageEnabled),
      encryptionAvailable: this.secrets.isAvailable(),
      welcomeSeen: data.welcomeSeen,
      accountLabel: active?.label ?? '',
      email: active?.email,
      name: active?.name,
      accounts
    }
  }

  markWelcomeSeen(): void {
    const data = this.readFile()
    data.welcomeSeen = true
    this.writeFile(data)
  }

  findRegistration(clientId: string): StoredRegistration | undefined {
    return this.readFile().registrations.find((item) => item.clientId === clientId)
  }

  findRegistrationByIdentity(issuer: string, subject: string): StoredRegistration | undefined {
    return this.readFile().registrations.find((item) => item.issuer === issuer && item.subject === subject)
  }

  getActiveCredentials(): ChatGptCredentialRecord | null {
    const data = this.readFile()
    if (!data.activeClientId) return null
    return this.readCredentials(data.activeClientId)
  }

  getActiveRegistration(): StoredRegistration | null {
    const data = this.readFile()
    if (!data.activeClientId) return null
    return data.registrations.find((item) => item.clientId === data.activeClientId) ?? null
  }

  saveIssuedClientId(clientId: string, hostId: string): void {
    if (!clientId || clientId === CHATGPT_DYNAMIC_CLIENT_ID) {
      throw new Error('발급된 ChatGPT client_id가 없습니다.')
    }
    const data = this.readFile()
    data.hostId = hostId
    if (!data.registrations.some((item) => item.clientId === clientId)) {
      data.registrations.push({ clientId, issuer: '', subject: '' })
    }
    this.writeFile(data)
  }

  saveCredentials(record: ChatGptCredentialRecord, makeActive: boolean): void {
    if (!this.secrets.isAvailable()) {
      throw new Error('OS 보안 저장소(safeStorage)를 사용할 수 없어 ChatGPT 토큰을 저장하지 않습니다. 평문 저장은 허용되지 않습니다.')
    }
    const data = this.readFile()
    data.hostId = record.ext_agent_host_id
    const encrypted = this.secrets.encrypt(JSON.stringify(record))
    const next: StoredRegistration = {
      clientId: record.client_id,
      issuer: record.issuer,
      subject: record.subject,
      email: record.email,
      name: record.name,
      encrypted
    }
    const index = data.registrations.findIndex((item) => item.clientId === record.client_id)
    if (index >= 0) data.registrations[index] = next
    else data.registrations.push(next)
    if (makeActive) data.activeClientId = record.client_id
    this.writeFile(data)
  }

  replaceTokens(clientId: string, patch: Partial<ChatGptCredentialRecord>): ChatGptCredentialRecord {
    const current = this.readCredentials(clientId)
    if (!current) throw new Error('저장된 ChatGPT 자격 증명이 없습니다.')
    const next = { ...current, ...patch, client_id: current.client_id, ext_agent_host_id: current.ext_agent_host_id }
    this.saveCredentials(next, this.readFile().activeClientId === clientId)
    return next
  }

  clearTokens(clientId: string): void {
    const data = this.readFile()
    const registration = data.registrations.find((item) => item.clientId === clientId)
    if (registration) delete registration.encrypted
    if (data.activeClientId === clientId) data.activeClientId = null
    this.writeFile(data)
  }

  readCredentials(clientId: string): ChatGptCredentialRecord | null {
    const registration = this.findRegistration(clientId)
    if (!registration?.encrypted) return null
    if (!this.secrets.isAvailable()) return null
    try {
      return JSON.parse(this.secrets.decrypt(registration.encrypted)) as ChatGptCredentialRecord
    } catch {
      return null
    }
  }

  private toPublicAccount(registration: StoredRegistration, activeClientId: string | null): ChatGptPublicAccount {
    const credentials = registration.encrypted ? this.readCredentials(registration.clientId) : null
    const email = credentials?.email ?? registration.email
    const name = credentials?.name ?? registration.name
    const label = email || name || `ChatGPT 계정 ${registration.clientId.slice(-6) || ''}`.trim()
    return {
      clientId: registration.clientId,
      email,
      name,
      label,
      planUsageEnabled: Boolean(credentials?.scopes.includes('chatgpt.tokens.use.direct')),
      signedIn: Boolean(credentials?.access_token) && registration.clientId === activeClientId
    }
  }

  private readFile(): StoreFile {
    const raw = this.files.read(this.filePath)
    if (!raw) {
      return { hostId: '', activeClientId: null, welcomeSeen: false, registrations: [] }
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoreFile>
      return {
        hostId: parsed.hostId ?? '',
        activeClientId: parsed.activeClientId ?? null,
        welcomeSeen: Boolean(parsed.welcomeSeen),
        registrations: Array.isArray(parsed.registrations) ? parsed.registrations : []
      }
    } catch {
      return { hostId: '', activeClientId: null, welcomeSeen: false, registrations: [] }
    }
  }

  private writeFile(data: StoreFile): void {
    this.files.write(this.filePath, JSON.stringify(data, null, 2))
  }
}

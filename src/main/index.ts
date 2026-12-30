import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, safeStorage, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron'
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_AI_SETTINGS, HWP_SAVE_DISABLED_NOTICE, HWP_VIEW_ONLY_NOTICE, SCREEN_PERMISSION_GUIDE, type AiSettings, type CapturePermissionStatus, type PatchOp } from '../shared/types'
import { ChatGptCredentialStore, type SecretBox, type TextFileStore } from '../shared/ai/chatgpt-store'
import { ChatGptSession } from '../shared/ai/chatgpt-session'
import { CHATGPT_USAGE_SETTINGS_URL } from '../shared/ai/chatgpt-constants'
import { redactUnknown } from '../shared/ai/chatgpt-redact'
import { OpenRouterSession, type OpenRouterKeyStore } from '../shared/ai/openrouter-session'
import { assignDefaultOpenRouterModel, listOpenRouterModelInfos } from '../shared/ai/openrouter-models'
import { OPENROUTER_KEY_STORE_ID } from '../shared/ai/openrouter-constants'
import { redactOpenRouterUnknown } from '../shared/ai/openrouter-redact'
import { loadHwpxPackage, saveHwpxPackage } from '../shared/hwpx/package'
import { indexHwpxPackage } from '../shared/hwpx/indexer'
import { PatchHistory } from '../shared/hwpx/transaction'
import { atomicWriteFile, ensureBackup, exclusiveCreateFile, friendlySaveError, isFileExistError, readFileBuffer } from '../shared/hwpx/file-safety'
import { canSaveHwpxDocument, documentWindowTitle, nextAvailableVersionPath, resolveSaveAsTarget, shouldWriteSaveAsTarget } from '../shared/hwpx/save-as'
import {
  captureDocumentSaveToken,
  dirtyAfterSaveAttempt,
  unsavedSaveCountsAsSuccess,
  type DocumentSaveToken
} from '../shared/hwpx/save-state'
import { shouldProceedAfterUnsavedPrompt, UnsavedPromptGate, type UnsavedDecision } from '../shared/hwpx/unsaved-prompt'
import { ProjectHub } from '../shared/refs/project-hub'
import { extractTextFromFile } from '../shared/refs/extract-text'
import { REFERENCE_FILE_DIALOG_FILTERS } from '../shared/refs/allowed-formats'
import { readUploadedImage } from '../shared/refs/uploaded-image'
import { assertExtractPathAllowed, assertSafeProjectId } from '../shared/refs/path-guard'
import { listOllamaModels, streamChat, type ChatMessage, type ProviderKeys } from '../shared/ai/providers'
import { listProviderModels, testProviderConnection } from '../shared/ai/connection'
import { attachReferenceDataToUserMessages, buildSystemPromptBundle, systemPromptTokenBudget } from '../shared/ai/prompt'
import { PromptTemplateStore } from '../shared/ai/prompt-templates'
import { validateOllamaBaseUrl } from '../shared/ai/ollama-url'
import { mergeAiSettings, normalizeAiSettings } from '../shared/ai/settings'
import { normalizeOpenAiCompatBaseUrl } from '../shared/ai/http-url'
import { abortAllInFlight, registerInFlight, unregisterInFlight } from '../shared/ai/inflight'
import { completeVisionMarkerJson, detectVisionSupport } from '../shared/ai/vision-complete'
import { parseMarkerJson } from '../shared/capture/marker-schema'
import { listDocumentCellImages } from '../shared/capture/cell-images'
import { renderNumberedCapture, toPngBytes } from './capture-numbering'
import type { CaptureMarker } from '../shared/capture/marker-schema'
import { completeWireframeJson } from '../shared/wireframe/complete'
import { parseWireframeJson } from '../shared/wireframe/schema'
import { sampleWireframeDocument } from '../shared/wireframe/sample'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

let mainWindow: BrowserWindow | null = null
let history: PatchHistory | null = null
let currentPath: string | null = null
let currentKind: 'hwpx' | 'hwp' | null = null
const backedUp = new Set<string>()
const dialogSelectedPaths = new Set<string>()
let documentDirty = false
let allowClose = false
let documentHistoryId = 0
let activeChat: AbortController | null = null
const unsavedPromptGate = new UnsavedPromptGate()

function userDataPath(...parts: string[]): string {
  return join(app.getPath('userData'), ...parts)
}

function settingsPath(): string {
  return userDataPath('settings.json')
}

function keysPath(): string {
  return userDataPath('keys.bin.json')
}

function chatgptStorePath(): string {
  return userDataPath('chatgpt-auth.json')
}

const textFiles: TextFileStore = {
  read(path) {
    if (!existsSync(path)) return null
    return readFileSync(path, 'utf8')
  },
  write(path, contents) {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const tmp = `${path}.tmp.${process.pid}`
    try {
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeSync(fd, contents)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      chmodSync(tmp, 0o600)
      renameSync(tmp, path)
      chmodSync(path, 0o600)
    } catch (error) {
      if (existsSync(tmp)) {
        try {
          unlinkSync(tmp)
        } catch {
          // ignore cleanup failure
        }
      }
      throw error
    }
  }
}

const secretBox: SecretBox = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt(plain) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('이 환경에서는 OS 보안 저장소(safeStorage)를 사용할 수 없어 ChatGPT 토큰을 저장하지 않습니다.')
    }
    return safeStorage.encryptString(plain).toString('base64')
  },
  decrypt(cipher) {
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'))
  }
}

let chatgptSession: ChatGptSession | null = null
let openrouterSession: OpenRouterSession | null = null

function chatgpt(): ChatGptSession {
  if (!chatgptSession) {
    chatgptSession = new ChatGptSession({
      store: new ChatGptCredentialStore(chatgptStorePath(), textFiles, secretBox),
      openExternal: (url) => shell.openExternal(url)
    })
  }
  return chatgptSession
}

const openrouterKeyStore: OpenRouterKeyStore = {
  encryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  hasKey: () => Boolean(loadKeys()[OPENROUTER_KEY_STORE_ID]),
  getKey: () => loadKeys()[OPENROUTER_KEY_STORE_ID] ?? '',
  saveKey(key) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS 보안 저장소(safeStorage)를 사용할 수 없어 OpenRouter 키를 저장하지 않습니다. 평문 저장은 허용되지 않습니다.')
    }
    saveKeys({ ...loadKeys(), [OPENROUTER_KEY_STORE_ID]: key })
  },
  clearKey() {
    const keys = loadKeys()
    delete keys[OPENROUTER_KEY_STORE_ID]
    saveKeys(keys)
  }
}

function openrouter(): OpenRouterSession {
  if (!openrouterSession) {
    openrouterSession = new OpenRouterSession({
      store: openrouterKeyStore,
      openExternal: (url) => shell.openExternal(url)
    })
  }
  return openrouterSession
}

async function ensureOpenRouterDefaultModel(): Promise<AiSettings> {
  const key = openrouter().getApiKey()
  if (!key) return loadSettings()
  return assignDefaultOpenRouterModel({
    loadSettings,
    saveSettings,
    listModels: () => listOpenRouterModelInfos(key)
  })
}

async function chatgptAccessTokenFor(settings: AiSettings): Promise<string | undefined> {
  if (settings.provider !== 'chatgpt') return undefined
  return chatgpt().getAccessToken()
}

function hub(): ProjectHub {
  return new ProjectHub(userDataPath('projects'))
}

function promptStore(): PromptTemplateStore {
  return new PromptTemplateStore(userDataPath('prompt-templates.json'))
}

function readSettingsFile(): Record<string, unknown> {
  if (!existsSync(settingsPath())) return {}
  const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8')) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
}

function loadSettings(): AiSettings {
  try {
    return normalizeAiSettings(readSettingsFile())
  } catch {
    return { ...DEFAULT_AI_SETTINGS }
  }
}

function saveSettings(settings: AiSettings): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  let current: Record<string, unknown> = {}
  try {
    current = readSettingsFile()
  } catch {
    current = {}
  }
  const merged = mergeAiSettings(current, settings)
  const next = {
    ...current,
    ...merged,
    ollamaBaseUrl: validateOllamaBaseUrl(merged.ollamaBaseUrl),
    customBaseUrl:
      merged.provider === 'openai-compat' || merged.customBaseUrl?.trim()
        ? normalizeOpenAiCompatBaseUrl(merged.customBaseUrl)
        : ''
  }
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf8')
}

function mergeKeys(overrides?: Record<string, string>): ProviderKeys {
  const stored = loadKeys()
  const merged: Record<string, string> = { ...stored }
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (key === OPENROUTER_KEY_STORE_ID) continue
    if (value) merged[key] = value
  }
  return merged
}

function encryptSecret(value: string): string {
  if (!value) return ''
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('이 환경에서는 OS 보안 저장소(safeStorage)를 사용할 수 없어 API 키를 저장하지 않습니다.')
  }
  return safeStorage.encryptString(value).toString('base64')
}

function decryptSecret(value: string): string {
  if (!value) return ''
  if (!safeStorage.isEncryptionAvailable()) return ''
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'))
  } catch {
    return ''
  }
}

function loadKeys(): Record<string, string> {
  if (!existsSync(keysPath())) return {}
  const raw = JSON.parse(readFileSync(keysPath(), 'utf8')) as Record<string, string>
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) out[k] = decryptSecret(v)
  return out
}

function saveKeys(keys: Record<string, string>): void {
  const enc: Record<string, string> = {}
  for (const [k, v] of Object.entries(keys)) enc[k] = encryptSecret(v)
  textFiles.write(keysPath(), JSON.stringify(enc, null, 2))
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: 'HWP/HWPX AI Editor',
    webPreferences: {
      preload: existsSync(join(__dirname, '../preload/index.cjs'))
        ? join(__dirname, '../preload/index.cjs')
        : join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.on('close', (event) => {
    if (!documentDirty || allowClose) return
    event.preventDefault()
    void confirmClose()
  })

  mainWindow.on('closed', () => {
    abortActiveAiRequests()
    mainWindow = null
  })

  refreshWindowTitle()
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppNavigation(url)) event.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function isAllowedAppNavigation(url: string): boolean {
  if (url.startsWith('file://')) return true
  const devUrl = process.env.ELECTRON_RENDERER_URL
  return Boolean(devUrl && url.startsWith(devUrl))
}

async function askUnsavedChanges(detail: string): Promise<UnsavedDecision> {
  if (!mainWindow) return 'cancel'
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['저장', '저장 안 함', '취소'],
    defaultId: 0,
    cancelId: 2,
    title: '저장하지 않은 변경 사항',
    message: '저장하지 않은 변경 사항이 있습니다.',
    detail
  })
  if (result.response === 0) return 'save'
  if (result.response === 1) return 'discard'
  return 'cancel'
}

async function saveCurrentDocumentOrShowError(): Promise<boolean> {
  try {
    const saved = await saveCurrentDocument()
    notifyRendererSaved()
    return unsavedSaveCountsAsSuccess(true, saved.dirty)
  } catch (error) {
    if (mainWindow) {
      await dialog.showMessageBox(mainWindow, {
        type: 'error',
        message: '저장하지 못했습니다.',
        detail: error instanceof Error ? error.message : String(error)
      })
    }
    return false
  }
}

async function resolveUnsavedPrompt(detail: string): Promise<boolean> {
  if (shouldProceedAfterUnsavedPrompt({ dirty: documentDirty })) return true
  const decision = await askUnsavedChanges(detail)
  const saveSucceeded = decision === 'save' ? await saveCurrentDocumentOrShowError() : undefined
  return shouldProceedAfterUnsavedPrompt({ dirty: true, decision, saveSucceeded })
}

async function confirmClose(): Promise<void> {
  if (!unsavedPromptGate.tryBegin()) return
  try {
    if (!mainWindow) return
    if (!(await resolveUnsavedPrompt('문서를 저장한 뒤 닫을까요?'))) return
    documentDirty = false
    allowClose = true
    mainWindow.close()
  } finally {
    unsavedPromptGate.end()
  }
}

async function allowOpenAnotherDocument(): Promise<boolean> {
  if (!unsavedPromptGate.tryBegin()) return false
  try {
    return await resolveUnsavedPrompt('문서를 저장한 뒤 다른 문서를 열까요?')
  } finally {
    unsavedPromptGate.end()
  }
}

function capturePermission(): CapturePermissionStatus {
  if (process.platform !== 'darwin') {
    return { platform: process.platform, status: 'granted', needsPermission: false, guide: '' }
  }
  const status = systemPreferences.getMediaAccessStatus('screen')
  return {
    platform: 'darwin',
    status,
    needsPermission: status === 'denied' || status === 'restricted',
    guide: SCREEN_PERMISSION_GUIDE
  }
}

app.whenReady().then(() => {
  createWindow()
  installAppMenu()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  abortActiveAiRequests()
  if (process.platform !== 'darwin') app.quit()
})

function abortActiveAiRequests(): void {
  abortAllInFlight()
  chatgptSession?.cancelSignIn()
  openrouterSession?.cancelSignIn()
  activeChat = null
}

ipcMain.handle('dialog:openDocument', async () => {
  if (!(await allowOpenAnotherDocument())) return null
  const openOptions = {
    title: 'HWP/HWPX 문서 열기',
    filters: [{ name: '한글 문서', extensions: ['hwpx', 'hwp'] }],
    properties: ['openFile'] as Array<'openFile'>
  }
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, openOptions) : await dialog.showOpenDialog(openOptions)
  if (result.canceled || !result.filePaths[0]) return null
  dialogSelectedPaths.add(result.filePaths[0])
  return openDocument(result.filePaths[0])
})

async function openDocument(filePath: string) {
  const bytes = readFileBuffer(filePath)
  const ext = extname(filePath).toLowerCase()
  currentPath = filePath
  currentKind = ext === '.hwp' ? 'hwp' : 'hwpx'
  documentHistoryId += 1
  documentDirty = false
  allowClose = false
  if (currentKind === 'hwpx') {
    const pkg = await loadHwpxPackage(bytes)
    history = new PatchHistory(pkg, bytes)
    refreshDocumentChrome()
    return {
      path: filePath,
      kind: 'hwpx' as const,
      fileName: basename(filePath),
      bytesBase64: bytes.toString('base64'),
      index: indexHwpxPackage(pkg)
    }
  }
  history = null
  refreshDocumentChrome()
  return {
    path: filePath,
    kind: 'hwp' as const,
    fileName: basename(filePath),
    bytesBase64: bytes.toString('base64'),
    index: null,
    hwpNotice: `${HWP_VIEW_ONLY_NOTICE} ${HWP_SAVE_DISABLED_NOTICE}`
  }
}

function requireHwpxHistory(): PatchHistory {
  if (!currentPath || !canSaveHwpxDocument(currentKind) || !history) {
    throw new Error(currentKind === 'hwp' ? HWP_SAVE_DISABLED_NOTICE : '.hwpx 문서만 저장할 수 있습니다.')
  }
  return history
}

function refreshWindowTitle(): void {
  mainWindow?.setTitle(documentWindowTitle(currentPath ? basename(currentPath) : null))
}

function refreshDocumentChrome(): void {
  refreshWindowTitle()
  installAppMenu()
}

function currentSaveState(): { historyId: number; revision: number } | null {
  if (!history) return null
  return { historyId: documentHistoryId, revision: history.revision }
}

async function beginDocumentSave(): Promise<DocumentSaveToken> {
  const currentHistory = requireHwpxHistory()
  await currentHistory.waitForIdle()
  return captureDocumentSaveToken(documentHistoryId, currentHistory.revision)
}

function finishDocumentSave(token: DocumentSaveToken): boolean {
  documentDirty = dirtyAfterSaveAttempt({ saveToken: token, current: currentSaveState() })
  return !documentDirty
}

function savedDocumentResult(filePath: string, currentHistory: PatchHistory) {
  return {
    path: filePath,
    fileName: basename(filePath),
    undoCount: currentHistory.undoCount,
    redoCount: currentHistory.redoCount,
    dirty: documentDirty
  }
}

function notifyRendererSaved(): void {
  mainWindow?.webContents.send('document:saved', { dirty: documentDirty })
}

function sendMenuCommand(command: 'open' | 'save' | 'saveAs' | 'saveVersion'): void {
  mainWindow?.webContents.send('menu:command', command)
}

function installAppMenu(): void {
  const canSave = canSaveHwpxDocument(currentKind) && Boolean(history)
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: '파일',
      submenu: [
        { label: '문서 열기', accelerator: 'CmdOrCtrl+O', click: () => sendMenuCommand('open') },
        { label: '저장', accelerator: 'CmdOrCtrl+S', enabled: canSave, click: () => sendMenuCommand('save') },
        { label: '다른 이름으로 저장', accelerator: 'CmdOrCtrl+Shift+S', enabled: canSave, click: () => sendMenuCommand('saveAs') },
        { label: '새 판 저장', enabled: canSave, click: () => sendMenuCommand('saveVersion') },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close', label: '닫기' } : { role: 'quit', label: '종료' }
      ]
    },
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '다시 실행' },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '모두 선택' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function adoptSavedHwpxPath(filePath: string, saveToken: DocumentSaveToken): void {
  currentPath = filePath
  currentKind = 'hwpx'
  finishDocumentSave(saveToken)
  dialogSelectedPaths.add(filePath)
  refreshDocumentChrome()
}

async function confirmRewrittenSaveAsOverwrite(targetPath: string): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['덮어쓰기', '취소'],
    defaultId: 1,
    cancelId: 1,
    title: '파일 덮어쓰기',
    message: '같은 이름의 파일이 이미 있습니다.',
    detail: `${basename(targetPath)} 파일을 덮어쓸까요?`
  }
  const result = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options)
  return result.response === 0
}

async function saveCurrentDocument() {
  const saveToken = await beginDocumentSave()
  const currentHistory = requireHwpxHistory()
  try {
    ensureBackup(currentPath!, backedUp)
    const bytes = await saveHwpxPackage(currentHistory.current)
    atomicWriteFile(currentPath!, bytes)
    finishDocumentSave(saveToken)
    return savedDocumentResult(currentPath!, currentHistory)
  } catch (error) {
    throw friendlySaveError(error)
  }
}

async function saveDocumentAs() {
  const currentHistory = requireHwpxHistory()
  const saveOptions = {
    title: '다른 이름으로 저장',
    defaultPath: currentPath ? join(dirname(currentPath), basename(currentPath)) : 'document.hwpx',
    filters: [{ name: 'HWPX 문서', extensions: ['hwpx'] }]
  }
  const result = mainWindow ? await dialog.showSaveDialog(mainWindow, saveOptions) : await dialog.showSaveDialog(saveOptions)
  if (result.canceled || !result.filePath) return null
  const resolved = resolveSaveAsTarget(result.filePath, existsSync)
  const overwriteConfirmed = resolved.needsOverwriteConfirm ? await confirmRewrittenSaveAsOverwrite(resolved.targetPath) : false
  if (!shouldWriteSaveAsTarget(resolved.needsOverwriteConfirm, overwriteConfirmed)) return null
  const targetPath = resolved.targetPath
  const saveToken = await beginDocumentSave()
  dialogSelectedPaths.add(targetPath)
  try {
    ensureBackup(targetPath, backedUp)
    const bytes = await saveHwpxPackage(requireHwpxHistory().current)
    atomicWriteFile(targetPath, bytes)
    adoptSavedHwpxPath(targetPath, saveToken)
    return savedDocumentResult(targetPath, currentHistory)
  } catch (error) {
    throw friendlySaveError(error)
  }
}

async function saveDocumentNewVersion() {
  const saveToken = await beginDocumentSave()
  const currentHistory = requireHwpxHistory()
  const originalPath = currentPath!
  try {
    const bytes = await saveHwpxPackage(currentHistory.current)
    let candidate = nextAvailableVersionPath(originalPath, existsSync)
    for (let attempt = 0; attempt < 10000; attempt += 1) {
      try {
        exclusiveCreateFile(candidate, bytes)
        adoptSavedHwpxPath(candidate, saveToken)
        return savedDocumentResult(candidate, currentHistory)
      } catch (error) {
        if (!isFileExistError(error)) throw error
        candidate = nextAvailableVersionPath(candidate, existsSync)
      }
    }
    throw new Error('새 판 파일을 만들지 못했습니다.')
  } catch (error) {
    throw friendlySaveError(error)
  }
}

ipcMain.handle('document:save', async () => saveCurrentDocument())
ipcMain.handle('document:saveAs', async () => saveDocumentAs())
ipcMain.handle('document:saveVersion', async () => saveDocumentNewVersion())
ipcMain.handle('document:setDirty', async (_e, dirty: boolean) => {
  documentDirty = Boolean(dirty)
  return documentDirty
})

ipcMain.handle('document:applyOps', async (_e, ops: PatchOp[]) => {
  if (!history) throw new Error('편집 가능한 HWPX 문서가 열려 있지 않습니다.')
  const tx = await history.applyTurn(ops)
  const bytes = await saveHwpxPackage(history.current)
  documentDirty = true
  return {
    txId: tx.id,
    changes: tx.changes,
    bytesBase64: bytes.toString('base64'),
    index: history.index(),
    undoCount: history.undoCount,
    redoCount: history.redoCount
  }
})

ipcMain.handle('document:undo', async () => {
  if (!history) throw new Error('실행 취소할 문서가 없습니다.')
  await history.undo()
  const bytes = await saveHwpxPackage(history.current)
  documentDirty = true
  return {
    bytesBase64: bytes.toString('base64'),
    index: history.index(),
    changes: history.allChanges(),
    undoCount: history.undoCount,
    redoCount: history.redoCount
  }
})

ipcMain.handle('document:redo', async () => {
  if (!history) throw new Error('다시 실행할 문서가 없습니다.')
  await history.redo()
  const bytes = await saveHwpxPackage(history.current)
  documentDirty = true
  return {
    bytesBase64: bytes.toString('base64'),
    index: history.index(),
    changes: history.allChanges(),
    undoCount: history.undoCount,
    redoCount: history.redoCount
  }
})

ipcMain.handle('document:previewOps', async (_e, ops: PatchOp[]) => {
  if (!history) throw new Error('문서가 열려 있지 않습니다.')
  return history.preview(ops)
})

ipcMain.handle('settings:get', async () => ({
  settings: loadSettings(),
  keysPresent: Object.fromEntries(Object.entries(loadKeys()).map(([k, v]) => [k, Boolean(v)])),
  encryptionAvailable: safeStorage.isEncryptionAvailable(),
  chatgpt: chatgpt().getPublicStatus(),
  openrouter: openrouter().getPublicStatus()
}))

ipcMain.handle('settings:save', async (_e, payload: { settings: AiSettings; keys?: Record<string, string> }) => {
  try {
    saveSettings(payload.settings)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (payload.keys) {
    const incoming = { ...payload.keys }
    delete incoming[OPENROUTER_KEY_STORE_ID]
    if (Object.values(incoming).some(Boolean)) {
      if (!safeStorage.isEncryptionAvailable()) {
        return {
          ok: false,
          error: 'OS 보안 저장소(safeStorage)를 사용할 수 없어 API 키를 저장하지 않았습니다. 평문 저장은 허용되지 않습니다.'
        }
      }
      saveKeys({ ...loadKeys(), ...incoming })
    }
  }
  return { ok: true }
})

ipcMain.handle('ollama:tags', async (_e, baseUrl: string) => listOllamaModels(validateOllamaBaseUrl(baseUrl || 'http://localhost:11434')))

ipcMain.handle('ai:testConnection', async (_e, payload: { settings: AiSettings; keys?: Record<string, string> }) => {
  const controller = new AbortController()
  registerInFlight('ai:testConnection', controller)
  try {
    return await testProviderConnection(payload.settings, mergeKeys(payload.keys), controller.signal, await chatgptAccessTokenFor(payload.settings))
  } catch (error) {
    return { ok: false, message: payload.settings.provider === 'openrouter' ? redactOpenRouterUnknown(error) : redactUnknown(error) }
  } finally {
    unregisterInFlight('ai:testConnection', controller)
  }
})

ipcMain.handle('ai:listModels', async (_e, payload: { settings: AiSettings; keys?: Record<string, string> }) => {
  const controller = new AbortController()
  registerInFlight('ai:listModels', controller)
  try {
    return await listProviderModels(payload.settings, mergeKeys(payload.keys), controller.signal, await chatgptAccessTokenFor(payload.settings))
  } catch (error) {
    return { ok: false, models: [], error: payload.settings.provider === 'openrouter' ? redactOpenRouterUnknown(error) : redactUnknown(error) }
  } finally {
    unregisterInFlight('ai:listModels', controller)
  }
})

ipcMain.handle('chatgpt:status', async () => chatgpt().getPublicStatus())

ipcMain.handle('chatgpt:signIn', async (_e, payload?: { clientId?: string; newProfile?: boolean; enablePlanUsage?: boolean }) => {
  const controller = new AbortController()
  registerInFlight('chatgpt:signIn', controller)
  try {
    return { ok: true, status: await chatgpt().signIn({ ...payload, signal: controller.signal }) }
  } catch (error) {
    return { ok: false, error: redactUnknown(error), status: chatgpt().getPublicStatus() }
  } finally {
    unregisterInFlight('chatgpt:signIn', controller)
  }
})

ipcMain.handle('chatgpt:cancelSignIn', async () => {
  chatgpt().cancelSignIn()
  return chatgpt().getPublicStatus()
})

ipcMain.handle('chatgpt:signOut', async () => {
  abortActiveAiRequests()
  const result = await chatgpt().signOut()
  return {
    ok: true,
    status: result.status,
    revocationConfirmed: result.revocationConfirmed,
    message: result.message
  }
})

ipcMain.handle('chatgpt:welcomeSeen', async () => chatgpt().markWelcomeSeen())

ipcMain.handle('chatgpt:openUsage', async () => {
  await shell.openExternal(CHATGPT_USAGE_SETTINGS_URL)
  return true
})

ipcMain.handle('openrouter:status', async () => openrouter().getPublicStatus())

ipcMain.handle('openrouter:signIn', async () => {
  const controller = new AbortController()
  registerInFlight('openrouter:signIn', controller)
  try {
    const status = await openrouter().signIn({ signal: controller.signal })
    const settings = status.connected ? await ensureOpenRouterDefaultModel() : loadSettings()
    return { ok: true, status, settings }
  } catch (error) {
    return { ok: false, error: redactOpenRouterUnknown(error), status: openrouter().getPublicStatus(), settings: loadSettings() }
  } finally {
    unregisterInFlight('openrouter:signIn', controller)
  }
})

ipcMain.handle('openrouter:cancelSignIn', async () => {
  openrouter().cancelSignIn()
  return openrouter().getPublicStatus()
})

ipcMain.handle('openrouter:disconnect', async () => {
  abortActiveAiRequests()
  return { ok: true, status: openrouter().disconnect() }
})

ipcMain.handle('ai:cancel', async () => {
  activeChat?.abort()
  abortAllInFlight()
  activeChat = null
  return true
})

ipcMain.handle('projects:list', async () => hub().listProjects())
ipcMain.handle('projects:create', async (_e, name: string) => hub().createProject(name))
ipcMain.handle('projects:load', async (_e, id: string) => hub().load(assertSafeProjectId(id)))
ipcMain.handle('projects:addFile', async (_e, projectId: string) => {
  assertSafeProjectId(projectId)
  const result = await dialog.showOpenDialog({
    title: '참고 파일 추가',
    filters: REFERENCE_FILE_DIALOG_FILTERS,
    properties: ['openFile', 'multiSelections']
  })
  if (result.canceled) return hub().load(projectId)
  for (const file of result.filePaths) dialogSelectedPaths.add(file)
  const added = await hub().addReferenceSelections(projectId, result.filePaths)
  if (added.errors.length > 0) {
    throw new Error(added.errors.join('\n'))
  }
  return added.project
})
ipcMain.handle('projects:toggleFile', async (_e, projectId: string, fileId: string, enabled: boolean) => hub().setFileEnabled(assertSafeProjectId(projectId), fileId, enabled))
ipcMain.handle('projects:removeFile', async (_e, projectId: string, fileId: string) => hub().removeFile(assertSafeProjectId(projectId), fileId))
ipcMain.handle('projects:context', async (_e, projectId: string) => hub().enabledContext(assertSafeProjectId(projectId)))
ipcMain.handle('projects:addImage', async (_e, projectId: string, payload: { base64: string; mimeType: string; name: string; source: 'capture' | 'upload' | 'clipboard' }) => {
  return hub().addImage(assertSafeProjectId(projectId), Buffer.from(payload.base64, 'base64'), payload.mimeType, payload.name, payload.source)
})
ipcMain.handle('projects:readImage', async (_e, projectId: string, imageId: string) => hub().readImage(assertSafeProjectId(projectId), imageId))

ipcMain.handle('document:listCellImages', async () => {
  if (!history) return []
  return listDocumentCellImages(history.current, history.index()).map((image) => ({
    cellNodeId: image.cellNodeId,
    labelText: image.labelText,
    binaryItemId: image.binaryItemId,
    mimeType: image.mimeType,
    name: image.name,
    base64: image.base64
  }))
})

ipcMain.handle('capture:visionSupport', async () => {
  const settings = loadSettings()
  return detectVisionSupport(settings)
})

ipcMain.handle('capture:suggestMarkers', async (_e, payload: { base64: string; mimeType: string }) => {
  const settings = loadSettings()
  const support = await detectVisionSupport(settings)
  if (!support.supported) {
    return { ok: false, vision: false, error: support.reason, markers: [] as CaptureMarker[] }
  }
  try {
    const png = toPngBytes(Buffer.from(payload.base64, 'base64'), payload.mimeType)
    const keys = loadKeys()
    const chatgptAccessToken = await chatgptAccessTokenFor(settings)
    const raw = await completeVisionMarkerJson(
      settings,
      keys,
      { mimeType: 'image/png', base64: png.toString('base64') },
      { chatgptAccessToken }
    )
    const parsed = parseMarkerJson(raw)
    if (!parsed.ok) return { ok: false, vision: true, error: parsed.error, markers: [] as CaptureMarker[], raw }
    return { ok: true, vision: true, markers: parsed.markers, raw }
  } catch (error) {
    return {
      ok: false,
      vision: true,
      error: error instanceof Error ? error.message : String(error),
      markers: [] as CaptureMarker[]
    }
  }
})

ipcMain.handle('capture:renderNumbered', async (_e, payload: { base64: string; mimeType: string; markers: CaptureMarker[] }) => {
  const original = Buffer.from(payload.base64, 'base64')
  const rendered = renderNumberedCapture(original, payload.mimeType, payload.markers ?? [])
  return {
    base64: rendered.png.toString('base64'),
    mimeType: 'image/png',
    widthMm: rendered.widthMm,
    heightMm: rendered.heightMm
  }
})

ipcMain.handle('capture:previewPng', async (_e, payload: { base64: string; mimeType: string }) => {
  const png = toPngBytes(Buffer.from(payload.base64, 'base64'), payload.mimeType)
  return { base64: png.toString('base64'), mimeType: 'image/png' }
})

ipcMain.handle('wireframe:suggest', async (_e, payload: { projectId?: string }) => {
  const fallback = sampleWireframeDocument()
  const settings = loadSettings()
  const keys = loadKeys()
  try {
    const chatgptAccessToken = await chatgptAccessTokenFor(settings)
    const parts: string[] = []
    if (history) {
      const slots = history.index().formSlots.slice(0, 40).map((slot) => `${slot.labelText}: ${slot.currentText || '(빈 칸)'}`)
      parts.push(`서식 칸:\n${slots.join('\n')}`)
    }
    if (payload.projectId) parts.push(hub().enabledContext(assertSafeProjectId(payload.projectId)))
    const raw = await completeWireframeJson(settings, keys as ProviderKeys, parts.filter((part) => part.trim()).join('\n\n'), { chatgptAccessToken })
    const parsed = parseWireframeJson(raw)
    if (!parsed.ok) {
      return { ok: false, error: parsed.error, document: fallback, raw }
    }
    return { ok: true, document: parsed.document, raw }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      document: fallback
    }
  }
})

ipcMain.handle('capture:permission', async () => capturePermission())
ipcMain.handle('capture:openSettings', async () => {
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
})
ipcMain.handle('capture:screen', async () => {
  const perm = capturePermission()
  if (perm.needsPermission) return { ok: false, permission: perm }
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1600, height: 900 } })
    const first = sources[0]
    if (!first) {
      const after = capturePermission()
      return { ok: false, permission: after, error: '캡처할 화면이 없습니다.' }
    }
    const png = first.thumbnail.toPNG()
    return { ok: true, permission: capturePermission(), name: first.name, mimeType: 'image/png', base64: png.toString('base64') }
  } catch (error) {
    const after = capturePermission()
    return {
      ok: false,
      permission: after.needsPermission ? after : { ...after, needsPermission: process.platform === 'darwin' },
      error: error instanceof Error ? error.message : String(error)
    }
  }
})
ipcMain.handle('image:pick', async () => {
  const result = await dialog.showOpenDialog({
    title: '이미지 선택',
    filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    properties: ['openFile']
  })
  if (result.canceled || !result.filePaths[0]) return null
  const filePath = result.filePaths[0]
  dialogSelectedPaths.add(filePath)
  const uploaded = readUploadedImage(filePath)
  return { name: uploaded.name, mimeType: uploaded.mimeType, base64: uploaded.base64 }
})
ipcMain.handle('image:clipboard', async () => {
  const image = clipboard.readImage()
  if (image.isEmpty()) return null
  return { name: 'clipboard.png', mimeType: 'image/png', base64: image.toPNG().toString('base64') }
})

ipcMain.handle('promptTemplates:list', async () => promptStore().list())
ipcMain.handle('promptTemplates:save', async (_e, payload: { id?: string; name: string; body: string }) => promptStore().save(payload))
ipcMain.handle('promptTemplates:delete', async (_e, id: string) => promptStore().delete(id))
ipcMain.handle('projects:structured', async (_e, projectId: string) => hub().enabledStructuredHwpx(assertSafeProjectId(projectId)))

ipcMain.handle('ai:chat', async (event, payload: { messages: ChatMessage[]; projectId?: string; presetId?: string; migratePrior?: boolean }) => {
  const settings = loadSettings()
  const keys = loadKeys()
  let chatgptAccessToken: string | undefined
  try {
    chatgptAccessToken = await chatgptAccessTokenFor(settings)
  } catch (error) {
    if (!event.sender.isDestroyed()) {
      event.sender.send('ai:chunk', { type: 'error', error: redactUnknown(error) })
    }
    return true
  }
  if (settings.provider === 'openrouter' && !keys.openrouter) {
    if (!event.sender.isDestroyed()) {
      event.sender.send('ai:chunk', { type: 'error', error: 'OpenRouter에 로그인해 주세요.' })
    }
    return true
  }
  let messages = [...payload.messages]
  const preset = payload.presetId ? promptStore().get(payload.presetId) : undefined
  let blockedOverwriteNodeIds: string[] = []
  if (history) {
    const question = [...payload.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
    const prompt = buildSystemPromptBundle(history.index(), history.index().formSlots, {
      extraPreset: preset?.body,
      migratePrior: Boolean(payload.migratePrior),
      question,
      tokenBudget: systemPromptTokenBudget(settings.provider)
    })
    blockedOverwriteNodeIds = prompt.blockedOverwriteNodeIds
    messages.unshift({
      role: 'system',
      content: prompt.text
    })
  }
  if (!event.sender.isDestroyed()) {
    event.sender.send('ai:chunk', { type: 'prompt-meta', blockedOverwriteNodeIds })
  }
  if (payload.projectId) {
    const parts = [hub().enabledContext(assertSafeProjectId(payload.projectId))]
    if (payload.migratePrior) parts.push(hub().enabledStructuredContext(assertSafeProjectId(payload.projectId)))
    messages = attachReferenceDataToUserMessages(messages, parts.filter((part) => part.trim()).join('\n\n'))
  }
  const sender = event.sender
  activeChat?.abort()
  const controller = new AbortController()
  activeChat = controller
  registerInFlight('ai:chat', controller)
  try {
    for await (const chunk of streamChat(settings, keys, messages, { signal: controller.signal, chatgptAccessToken })) {
      if (sender.isDestroyed()) break
      sender.send('ai:chunk', chunk)
    }
  } finally {
    unregisterInFlight('ai:chat', controller)
    if (activeChat === controller) activeChat = null
  }
  return { ok: true, blockedOverwriteNodeIds }
})

ipcMain.handle('refs:extract', async (_e, filePath: string) => {
  const allowed = assertExtractPathAllowed(filePath, [...dialogSelectedPaths, ...hub().registeredPaths(), currentPath ?? ''].filter(Boolean), [
    userDataPath('projects')
  ])
  return extractTextFromFile(allowed)
})

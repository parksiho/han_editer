import { contextBridge, ipcRenderer } from 'electron'
import type { AiSettings, ChatGptPublicStatus, HwpxStructuredExtract, OpenRouterPublicStatus, PatchOp, PromptTemplate } from '../shared/types'

const api = {
  openDocument: () => ipcRenderer.invoke('dialog:openDocument'),
  saveDocument: () => ipcRenderer.invoke('document:save'),
  saveDocumentAs: () => ipcRenderer.invoke('document:saveAs'),
  saveDocumentNewVersion: () => ipcRenderer.invoke('document:saveVersion'),
  setDirty: (dirty: boolean) => ipcRenderer.invoke('document:setDirty', dirty),
  applyOps: (ops: PatchOp[]) => ipcRenderer.invoke('document:applyOps', ops),
  previewOps: (ops: PatchOp[]) => ipcRenderer.invoke('document:previewOps', ops),
  undo: () => ipcRenderer.invoke('document:undo'),
  redo: () => ipcRenderer.invoke('document:redo'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (payload: { settings: AiSettings; keys?: Record<string, string> }) => ipcRenderer.invoke('settings:save', payload),
  listOllamaModels: (baseUrl: string) => ipcRenderer.invoke('ollama:tags', baseUrl),
  testConnection: (payload: { settings: AiSettings; keys?: Record<string, string> }) => ipcRenderer.invoke('ai:testConnection', payload),
  listModels: (payload: { settings: AiSettings; keys?: Record<string, string> }) => ipcRenderer.invoke('ai:listModels', payload),
  cancelChat: () => ipcRenderer.invoke('ai:cancel'),
  chatgptStatus: () => ipcRenderer.invoke('chatgpt:status') as Promise<ChatGptPublicStatus>,
  chatgptSignIn: (payload?: { clientId?: string; newProfile?: boolean; enablePlanUsage?: boolean }) =>
    ipcRenderer.invoke('chatgpt:signIn', payload) as Promise<{ ok: boolean; error?: string; status: ChatGptPublicStatus }>,
  chatgptCancelSignIn: () => ipcRenderer.invoke('chatgpt:cancelSignIn') as Promise<ChatGptPublicStatus>,
  chatgptSignOut: () =>
    ipcRenderer.invoke('chatgpt:signOut') as Promise<{ ok: boolean; status: ChatGptPublicStatus; revocationConfirmed: boolean; message?: string }>,
  chatgptWelcomeSeen: () => ipcRenderer.invoke('chatgpt:welcomeSeen') as Promise<ChatGptPublicStatus>,
  chatgptOpenUsage: () => ipcRenderer.invoke('chatgpt:openUsage') as Promise<boolean>,
  openrouterStatus: () => ipcRenderer.invoke('openrouter:status') as Promise<OpenRouterPublicStatus>,
  openrouterSignIn: () =>
    ipcRenderer.invoke('openrouter:signIn') as Promise<{ ok: boolean; error?: string; status: OpenRouterPublicStatus; settings: AiSettings }>,
  openrouterCancelSignIn: () => ipcRenderer.invoke('openrouter:cancelSignIn') as Promise<OpenRouterPublicStatus>,
  openrouterDisconnect: () => ipcRenderer.invoke('openrouter:disconnect') as Promise<{ ok: boolean; status: OpenRouterPublicStatus }>,
  listProjects: () => ipcRenderer.invoke('projects:list'),
  createProject: (name: string) => ipcRenderer.invoke('projects:create', name),
  loadProject: (id: string) => ipcRenderer.invoke('projects:load', id),
  addProjectFiles: (projectId: string) => ipcRenderer.invoke('projects:addFile', projectId),
  toggleProjectFile: (projectId: string, fileId: string, enabled: boolean) => ipcRenderer.invoke('projects:toggleFile', projectId, fileId, enabled),
  removeProjectFile: (projectId: string, fileId: string) => ipcRenderer.invoke('projects:removeFile', projectId, fileId),
  projectContext: (projectId: string) => ipcRenderer.invoke('projects:context', projectId),
  projectStructured: (projectId: string) => ipcRenderer.invoke('projects:structured', projectId) as Promise<HwpxStructuredExtract[]>,
  addProjectImage: (projectId: string, payload: { base64: string; mimeType: string; name: string; source: 'capture' | 'upload' | 'clipboard' }) =>
    ipcRenderer.invoke('projects:addImage', projectId, payload),
  readProjectImage: (projectId: string, imageId: string) => ipcRenderer.invoke('projects:readImage', projectId, imageId),
  listDocumentCellImages: () => ipcRenderer.invoke('document:listCellImages'),
  captureVisionSupport: () => ipcRenderer.invoke('capture:visionSupport'),
  suggestCaptureMarkers: (payload: { base64: string; mimeType: string }) => ipcRenderer.invoke('capture:suggestMarkers', payload),
  renderNumberedCapture: (payload: { base64: string; mimeType: string; markers: Array<{ n: number; x: number; y: number; name: string }> }) =>
    ipcRenderer.invoke('capture:renderNumbered', payload),
  previewCapturePng: (payload: { base64: string; mimeType: string }) => ipcRenderer.invoke('capture:previewPng', payload),
  suggestWireframe: (payload?: { projectId?: string }) => ipcRenderer.invoke('wireframe:suggest', payload ?? {}),
  capturePermission: () => ipcRenderer.invoke('capture:permission'),
  openCaptureSettings: () => ipcRenderer.invoke('capture:openSettings'),
  captureScreen: () => ipcRenderer.invoke('capture:screen'),
  pickImage: () => ipcRenderer.invoke('image:pick'),
  clipboardImage: () => ipcRenderer.invoke('image:clipboard'),
  listPromptTemplates: () => ipcRenderer.invoke('promptTemplates:list') as Promise<PromptTemplate[]>,
  savePromptTemplate: (payload: { id?: string; name: string; body: string }) => ipcRenderer.invoke('promptTemplates:save', payload),
  deletePromptTemplate: (id: string) => ipcRenderer.invoke('promptTemplates:delete', id),
  chat: (payload: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
    projectId?: string
    presetId?: string
    migratePrior?: boolean
  }) => ipcRenderer.invoke('ai:chat', payload),
  onAiChunk: (handler: (chunk: unknown) => void) => {
    const listener = (_event: unknown, chunk: unknown) => handler(chunk)
    ipcRenderer.on('ai:chunk', listener)
    return () => {
      ipcRenderer.removeListener('ai:chunk', listener)
    }
  },
  onMenuCommand: (handler: (command: 'open' | 'save' | 'saveAs' | 'saveVersion') => void) => {
    const listener = (_event: unknown, command: 'open' | 'save' | 'saveAs' | 'saveVersion') => handler(command)
    ipcRenderer.on('menu:command', listener)
    return () => {
      ipcRenderer.removeListener('menu:command', listener)
    }
  },
  onDocumentSaved: (handler: (payload: { dirty: boolean }) => void) => {
    const listener = (_event: unknown, payload?: { dirty?: boolean }) => handler({ dirty: Boolean(payload?.dirty) })
    ipcRenderer.on('document:saved', listener)
    return () => {
      ipcRenderer.removeListener('document:saved', listener)
    }
  }
}

contextBridge.exposeInMainWorld('hanEditor', api)

export type HanEditorApi = typeof api

import { contextBridge, ipcRenderer } from 'electron'
import type { AiSettings, PatchOp } from '../shared/types'

const api = {
  openDocument: () => ipcRenderer.invoke('dialog:openDocument'),
  saveDocument: () => ipcRenderer.invoke('document:save'),
  applyOps: (ops: PatchOp[]) => ipcRenderer.invoke('document:applyOps', ops),
  previewOps: (ops: PatchOp[]) => ipcRenderer.invoke('document:previewOps', ops),
  undo: () => ipcRenderer.invoke('document:undo'),
  redo: () => ipcRenderer.invoke('document:redo'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (payload: { settings: AiSettings; keys?: Record<string, string> }) => ipcRenderer.invoke('settings:save', payload),
  listOllamaModels: (baseUrl: string) => ipcRenderer.invoke('ollama:tags', baseUrl),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  createProject: (name: string) => ipcRenderer.invoke('projects:create', name),
  loadProject: (id: string) => ipcRenderer.invoke('projects:load', id),
  addProjectFiles: (projectId: string) => ipcRenderer.invoke('projects:addFile', projectId),
  toggleProjectFile: (projectId: string, fileId: string, enabled: boolean) => ipcRenderer.invoke('projects:toggleFile', projectId, fileId, enabled),
  removeProjectFile: (projectId: string, fileId: string) => ipcRenderer.invoke('projects:removeFile', projectId, fileId),
  projectContext: (projectId: string) => ipcRenderer.invoke('projects:context', projectId),
  addProjectImage: (projectId: string, payload: { base64: string; mimeType: string; name: string; source: 'capture' | 'upload' | 'clipboard' }) =>
    ipcRenderer.invoke('projects:addImage', projectId, payload),
  readProjectImage: (projectId: string, imageId: string) => ipcRenderer.invoke('projects:readImage', projectId, imageId),
  capturePermission: () => ipcRenderer.invoke('capture:permission'),
  openCaptureSettings: () => ipcRenderer.invoke('capture:openSettings'),
  captureScreen: () => ipcRenderer.invoke('capture:screen'),
  pickImage: () => ipcRenderer.invoke('image:pick'),
  clipboardImage: () => ipcRenderer.invoke('image:clipboard'),
  chat: (payload: { messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; projectId?: string }) =>
    ipcRenderer.invoke('ai:chat', payload),
  onAiChunk: (handler: (chunk: unknown) => void) => {
    const listener = (_event: unknown, chunk: unknown) => handler(chunk)
    ipcRenderer.on('ai:chunk', listener)
    return () => {
      ipcRenderer.removeListener('ai:chunk', listener)
    }
  }
}

contextBridge.exposeInMainWorld('hanEditor', api)

export type HanEditorApi = typeof api

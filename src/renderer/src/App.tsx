import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AiSettings, ChatGptPublicStatus, DocumentChange, DocumentIndex, OpenDocumentResult, OpenRouterPublicStatus, PatchOp, PatchPreview, ProjectMeta, PromptTemplate } from '../../shared/types'
import { BUILTIN_PROMPT_PRESET_IDS, DEFAULT_AI_SETTINGS, HWP_SAVE_DISABLED_NOTICE } from '../../shared/types'
import { DiffNavigator, highlightColor } from '../../shared/diff/navigator'
import { locateChangeRects, pageForChange, type PageLayoutSnapshot } from '../../shared/hwpx/change-layout'
import { allSelected, diffText, filterSelectedOps, localProposalPreview } from '../../shared/diff/text-diff'
import { extractPatchOpsFromText } from '../../shared/ai/providers'
import {
  filterProposalOps,
  nextProposalNoticeState,
  noticeAfterProposalFilter,
  NO_DOCUMENT_CHANGES_NOTICE,
  TRUNCATED_OVERWRITE_NOTICE
} from '../../shared/ai/proposal-filter'
import { dirtyAfterDocumentSavedEvent, shouldClearRendererDirtyAfterSave } from '../../shared/hwpx/save-state'
import { prepareProposalOps, proposalOpsChanged } from '../../shared/ai/proposal-prepare'
import { isAllowedOllamaBaseUrl } from '../../shared/ai/ollama-url'
import { normalizeOllamaInputLimit, OLLAMA_INPUT_LIMIT_OPTIONS } from '../../shared/ai/settings'
import { isAllowedHttpBaseUrl } from '../../shared/ai/http-url'
import { mergeOpenRouterLoginSettings } from '../../shared/ai/openrouter-settings'
import { hitTestDocumentPage, loadDocumentPageLayouts, renderDocumentPages } from './rhwp-viewer'
import {
  HWP_DIRECT_EDIT_NOTICE,
  STALE_AI_PROPOSAL_NOTICE,
  STALE_AI_STREAM_NOTICE,
  UNRESOLVED_EDIT_TARGET_NOTICE,
  buildDirectEditOp,
  canDirectEditDocument,
  clientPointToPagePoint,
  inlineEditKeyAction,
  isProposalStale,
  readHwpxSectionXmls,
  resolveDirectEditTarget,
  shouldApplyInlineEdit,
  type DirectEditTarget
} from '../../shared/hwpx/direct-edit'
import { REFERENCE_FILE_FORMAT_HINT } from '../../shared/refs/allowed-formats'
import { CaptureNumberingModal, type CaptureNumberingSession } from './CaptureNumbering'
import { WireframePreviewModal, type WireframeSession } from './WireframePreview'
import { defaultLayoutTargetNodeId, descriptionTextForLayoutCell } from '../../shared/capture/cell-layout'
import type { CaptureMarker } from '../../shared/capture/marker-schema'
import { parseWireframeJson, type WireframeDocument } from '../../shared/wireframe/schema'
import { sampleWireframeDocument } from '../../shared/wireframe/sample'
import { renderWireframeSvg, WIREFRAME_SVG_HEIGHT, WIREFRAME_SVG_WIDTH } from '../../shared/wireframe/svg'
import { svgToPngBase64 } from './wireframe-png'
import { captureDisplaySizeMm } from '../../shared/capture/display-size'
import {
  appendAssistantText,
  assistantBubbleText,
  beginChatTurn,
  emptyChatUsageLabel,
  hasRequiredAiCredentials,
  markAssistantProposalNotice,
  rollbackChatTurn,
  shouldSubmitComposerKey,
  type ChatHistoryItem
} from '../../shared/ai/chat-ui'

type ChatItem = ChatHistoryItem
type Proposal = {
  ops: PatchOp[]
  raw: string
  baseRevision: number
  blockedOverwriteNodeIds: string[]
  overwriteNoticeSeen: boolean
}
type InlineEditState = DirectEditTarget & { draft: string }
type LastChatRequest = {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  migratePrior: boolean
  userText: string
}

function modelField(provider: AiSettings['provider']): keyof AiSettings {
  if (provider === 'anthropic') return 'anthropicModel'
  if (provider === 'xai') return 'xaiModel'
  if (provider === 'gemini') return 'geminiModel'
  if (provider === 'ollama') return 'ollamaModel'
  if (provider === 'openai-compat') return 'customModel'
  if (provider === 'chatgpt') return 'chatgptModel'
  if (provider === 'openrouter') return 'openrouterModel'
  return 'openaiModel'
}

const EMPTY_CHATGPT_STATUS: ChatGptPublicStatus = {
  signedIn: false,
  planUsageEnabled: false,
  encryptionAvailable: true,
  welcomeSeen: true,
  accountLabel: '',
  accounts: []
}

const EMPTY_OPENROUTER_STATUS: OpenRouterPublicStatus = {
  connected: false,
  encryptionAvailable: true
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export default function App() {
  const [doc, setDoc] = useState<OpenDocumentResult | null>(null)
  const [index, setIndex] = useState<DocumentIndex | null>(null)
  const [svgs, setSvgs] = useState<string[]>([])
  const [pageLayouts, setPageLayouts] = useState<PageLayoutSnapshot[]>([])
  const [sectionXmls, setSectionXmls] = useState<Map<number, string>>(new Map())
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [dirty, setDirty] = useState(false)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [viewMode, setViewMode] = useState<'page' | 'diff'>('page')
  const [changes, setChanges] = useState<DocumentChange[]>([])
  const navRef = useRef(new DiffNavigator())
  const openDocRef = useRef<() => Promise<void>>(async () => undefined)
  const saveDocRef = useRef<() => Promise<void>>(async () => undefined)
  const saveDocAsRef = useRef<() => Promise<void>>(async () => undefined)
  const saveDocNewVersionRef = useRef<() => Promise<void>>(async () => undefined)
  const [diffLabel, setDiffLabel] = useState('0 / 0')
  const [activeChange, setActiveChange] = useState<DocumentChange | null>(null)
  const [rightTab, setRightTab] = useState<'chat' | 'refs'>('chat')
  const [projects, setProjects] = useState<ProjectMeta[]>([])
  const [project, setProject] = useState<ProjectMeta | null>(null)
  const [chat, setChat] = useState<ChatItem[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [proposalSelected, setProposalSelected] = useState<boolean[]>([])
  const [proposalPreviews, setProposalPreviews] = useState<PatchPreview[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [permOpen, setPermOpen] = useState(false)
  const [permGuide, setPermGuide] = useState('')
  const [settings, setSettings] = useState<AiSettings>(DEFAULT_AI_SETTINGS)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [keysPresent, setKeysPresent] = useState<Record<string, boolean>>({})
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [modelListError, setModelListError] = useState('')
  const [connectionStatus, setConnectionStatus] = useState('')
  const [chatgptStatus, setChatgptStatus] = useState<ChatGptPublicStatus>(EMPTY_CHATGPT_STATUS)
  const [chatgptBusy, setChatgptBusy] = useState(false)
  const [chatgptWelcomeOpen, setChatgptWelcomeOpen] = useState(false)
  const [chatgptLimitOpen, setChatgptLimitOpen] = useState(false)
  const [openrouterStatus, setOpenrouterStatus] = useState<OpenRouterPublicStatus>(EMPTY_OPENROUTER_STATUS)
  const [openrouterBusy, setOpenrouterBusy] = useState(false)
  const [status, setStatus] = useState('문서를 열어 주세요.')
  const [errorBanner, setErrorBanner] = useState('')
  const [targetNodeId, setTargetNodeId] = useState('')
  const [cellImages, setCellImages] = useState<Array<{ cellNodeId: string; labelText: string; name: string; mimeType: string; base64: string }>>([])
  const [numbering, setNumbering] = useState<CaptureNumberingSession | null>(null)
  const [numberingBusy, setNumberingBusy] = useState(false)
  const [wireframe, setWireframe] = useState<WireframeSession | null>(null)
  const [wireframeBusy, setWireframeBusy] = useState(false)
  const [currentBytes, setCurrentBytes] = useState('')
  const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null)
  const [templates, setTemplates] = useState<PromptTemplate[]>([])
  const [presetId, setPresetId] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [templateBody, setTemplateBody] = useState('')
  const [editingTemplateId, setEditingTemplateId] = useState('')
  const [chatError, setChatError] = useState('')
  const [chatNotice, setChatNotice] = useState('')
  const [canRetry, setCanRetry] = useState(false)
  const streamedOpsRef = useRef<PatchOp[]>([])
  const streamGenRef = useRef(0)
  const lastRequestRef = useRef<LastChatRequest | null>(null)
  const chatRef = useRef<ChatItem[]>([])
  const chatLogRef = useRef<HTMLDivElement>(null)
  const proposalFromStreamRef = useRef(false)
  const acceptChunksRef = useRef(false)
  const viewerRef = useRef<HTMLDivElement>(null)
  const pageWrapRef = useRef<HTMLDivElement>(null)
  const inlineInputRef = useRef<HTMLTextAreaElement>(null)
  const inlineEditRef = useRef<InlineEditState | null>(null)
  const applyingInlineRef = useRef(false)
  const skipInlineBlurRef = useRef(false)
  const docRevisionRef = useRef(0)
  const streamBaseRevisionRef = useRef(0)
  const blockedOverwriteRef = useRef<string[]>([])
  const overwriteNoticeSeenRef = useRef(false)
  const chatNoticeRef = useRef('')
  chatNoticeRef.current = chatNotice
  const currentBytesRef = useRef('')
  const pageLayoutsRef = useRef<PageLayoutSnapshot[]>([])
  const sectionXmlsRef = useRef<Map<number, string>>(new Map())
  const indexRef = useRef<DocumentIndex | null>(null)
  chatRef.current = chat
  inlineEditRef.current = inlineEdit
  currentBytesRef.current = currentBytes
  pageLayoutsRef.current = pageLayouts
  sectionXmlsRef.current = sectionXmls
  indexRef.current = index

  function showError(error: unknown, fallback: string) {
    const message = error instanceof Error ? error.message : fallback
    setErrorBanner(message || fallback)
    setStatus(message || fallback)
  }

  const currentSvg = svgs[page] ?? ''

  function resizeInlineEditor(el: HTMLTextAreaElement | null, target: InlineEditState | null) {
    if (!el || !target) return
    el.style.height = 'auto'
    const maxHeight = Math.max(36, target.pageHeight - target.cursorRect.y - 4)
    const next = Math.min(Math.max(el.scrollHeight, target.cursorRect.h), maxHeight)
    el.style.height = `${next}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }

  useEffect(() => {
    window.hanEditor.getSettings().then((res: { settings: AiSettings; keysPresent?: Record<string, boolean>; chatgpt?: ChatGptPublicStatus; openrouter?: OpenRouterPublicStatus }) => {
      setSettings(res.settings)
      if (res.keysPresent) setKeysPresent(res.keysPresent)
      if (res.chatgpt) {
        setChatgptStatus(res.chatgpt)
        if (res.chatgpt.signedIn && res.chatgpt.planUsageEnabled && !res.chatgpt.welcomeSeen) setChatgptWelcomeOpen(true)
      }
      if (res.openrouter) setOpenrouterStatus(res.openrouter)
    })
    window.hanEditor.listProjects().then(setProjects)
    window.hanEditor.listPromptTemplates().then(setTemplates)
  }, [])

  useEffect(() => {
    void window.hanEditor.setDirty(dirty)
  }, [dirty])

  useEffect(() => {
    const stopSaved = window.hanEditor.onDocumentSaved((payload) => {
      setDirty(dirtyAfterDocumentSavedEvent(Boolean(payload?.dirty)))
    })
    const stopMenu = window.hanEditor.onMenuCommand((command) => {
      if (command === 'open') void openDocRef.current()
      if (command === 'save') void saveDocRef.current()
      if (command === 'saveAs') void saveDocAsRef.current()
      if (command === 'saveVersion') void saveDocNewVersionRef.current()
    })
    return () => {
      stopSaved()
      stopMenu()
    }
  }, [])

  useLayoutEffect(() => {
    resizeInlineEditor(inlineInputRef.current, inlineEdit)
  }, [inlineEdit])

  useEffect(() => {
    const log = chatLogRef.current
    if (!log || rightTab !== 'chat') return
    log.scrollTop = log.scrollHeight
  }, [chat, proposal, proposalPreviews, streaming, chatError, rightTab])

  useEffect(() => {
    if (!proposal) {
      setProposalSelected([])
      setProposalPreviews([])
      return
    }
    const preparedOps = prepareProposalOps(proposal.ops, index)
    if (proposalOpsChanged(proposal.ops, preparedOps)) {
      setProposal({ ...proposal, ops: preparedOps })
      return
    }
    setProposalSelected(allSelected(proposal.ops.length))
    const fallback = proposal.ops.map((op) => localProposalPreview(op))
    setProposalPreviews(fallback)
    if (doc?.kind !== 'hwpx') return
    let cancelled = false
    void window.hanEditor.previewOps(proposal.ops).then((previews) => {
      if (cancelled) return
      const filtered = filterProposalOps(
        proposal.ops,
        previews as PatchPreview[],
        proposal.blockedOverwriteNodeIds,
        index
      )
      const nextNotice = nextProposalNoticeState({
        currentNotice: chatNoticeRef.current,
        overwriteNoticeSeen: proposal.overwriteNoticeSeen || overwriteNoticeSeenRef.current,
        keptCount: filtered.ops.length,
        droppedOverwrite: filtered.droppedOverwrite
      })
      overwriteNoticeSeenRef.current = nextNotice.overwriteNoticeSeen
      if (filtered.ops.length === 0) {
        setProposal(null)
        setProposalSelected([])
        setProposalPreviews([])
        setStatus(nextNotice.notice || NO_DOCUMENT_CHANGES_NOTICE)
        setChatNotice(nextNotice.notice)
        return
      }
      if (filtered.ops.length !== proposal.ops.length) {
        setProposal({ ...proposal, ops: filtered.ops, overwriteNoticeSeen: nextNotice.overwriteNoticeSeen })
        setProposalSelected(allSelected(filtered.ops.length))
        setProposalPreviews(filtered.previews)
        setChatNotice(nextNotice.notice)
        if (nextNotice.notice) setStatus(nextNotice.notice)
        else setStatus((prev) => (prev === NO_DOCUMENT_CHANGES_NOTICE || prev === TRUNCATED_OVERWRITE_NOTICE ? '패치 제안을 확인한 뒤 적용하십시오.' : prev))
        return
      }
      setProposalPreviews(previews as PatchPreview[])
      setChatNotice(nextNotice.notice)
      setStatus((prev) => (prev === NO_DOCUMENT_CHANGES_NOTICE ? '패치 제안을 확인한 뒤 적용하십시오.' : prev))
    }).catch(() => {
      if (!cancelled) setProposalPreviews(fallback)
    })
    return () => {
      cancelled = true
    }
  }, [proposal, doc, index])

  useEffect(() => {
    const off = window.hanEditor.onAiChunk((chunk) => {
      if (!acceptChunksRef.current) return
      const c = chunk as { type: string; text?: string; error?: string; toolName?: string; toolArgs?: Record<string, unknown>; blockedOverwriteNodeIds?: string[] }
      if (c.type === 'prompt-meta') {
        blockedOverwriteRef.current = Array.isArray(c.blockedOverwriteNodeIds) ? c.blockedOverwriteNodeIds : []
      }
      if (c.type === 'notice' && c.text) {
        setChatNotice(c.text)
        setStatus(c.text)
      }
      if (c.type === 'text' && c.text) {
        setChat((prev) => appendAssistantText(prev, c.text ?? ''))
      }
      if (c.type === 'tool' && c.toolName) {
        const op = { type: c.toolName, ...(c.toolArgs ?? {}) } as PatchOp
        streamedOpsRef.current = [...streamedOpsRef.current, op]
        proposalFromStreamRef.current = true
        setProposal({
          ops: prepareProposalOps(streamedOpsRef.current, indexRef.current),
          raw: c.toolName,
          baseRevision: streamBaseRevisionRef.current,
          blockedOverwriteNodeIds: blockedOverwriteRef.current,
          overwriteNoticeSeen: overwriteNoticeSeenRef.current
        })
        setChat((prev) => markAssistantProposalNotice(prev))
      }
      if (c.type === 'error') {
        const message = c.error ?? 'AI 오류'
        rollbackFailedStream(message)
        if (/사용량 한도/.test(message)) setChatgptLimitOpen(true)
      }
    })
    return () => {
      off()
    }
  }, [])

  function rollbackFailedStream(message: string) {
    acceptChunksRef.current = false
    streamGenRef.current += 1
    setChat((prev) => rollbackChatTurn(prev))
    streamedOpsRef.current = []
    if (proposalFromStreamRef.current) {
      setProposal(null)
      proposalFromStreamRef.current = false
    }
    setChatError(message)
    setCanRetry(Boolean(lastRequestRef.current))
    setStreaming(false)
    setStatus(message)
  }

  function bumpDocumentRevision() {
    docRevisionRef.current += 1
    return docRevisionRef.current
  }

  function rememberBytes(bytesBase64: string) {
    currentBytesRef.current = bytesBase64
    setCurrentBytes(bytesBase64)
  }

  async function refreshViewer(bytesBase64: string, keepView = false) {
    const viewer = viewerRef.current
    const scrollTop = viewer?.scrollTop ?? 0
    const scrollLeft = viewer?.scrollLeft ?? 0
    const keptPage = page
    const bytes = b64ToBytes(bytesBase64)
    const rendered = await renderDocumentPages(bytes)
    const layouts = await loadDocumentPageLayouts(bytes)
    const sections = await readHwpxSectionXmls(bytes)
    setSvgs(rendered.svgs)
    setPageLayouts(layouts)
    setSectionXmls(sections)
    pageLayoutsRef.current = layouts
    sectionXmlsRef.current = sections
    setPage(() => {
      const max = Math.max(0, rendered.pageCount - 1)
      return Math.min(keepView ? keptPage : keptPage, max)
    })
    rememberBytes(bytesBase64)
    if (keepView) {
      requestAnimationFrame(() => {
        if (!viewerRef.current) return
        viewerRef.current.scrollTop = scrollTop
        viewerRef.current.scrollLeft = scrollLeft
      })
    }
  }

  function invalidateStaleAi(reason: 'edit' | 'stream') {
    if (proposal) setProposal(null)
    streamedOpsRef.current = []
    proposalFromStreamRef.current = false
    setStatus(reason === 'stream' ? STALE_AI_STREAM_NOTICE : STALE_AI_PROPOSAL_NOTICE)
  }

  async function openDoc() {
    try {
      const opened = (await window.hanEditor.openDocument()) as OpenDocumentResult | null
      if (!opened) return
      setDoc(opened)
      setIndex(opened.index)
      indexRef.current = opened.index
      rememberBytes(opened.bytesBase64)
      setInlineEdit(null)
      docRevisionRef.current = 0
      setDirty(false)
      setChanges([])
      navRef.current.setChanges([])
      setDiffLabel('0 / 0')
      setErrorBanner('')
      setStatus(opened.hwpNotice ?? `${opened.fileName} 을 열었습니다.`)
      await refreshViewer(opened.bytesBase64)
      if (opened.kind === 'hwpx') setCellImages(await window.hanEditor.listDocumentCellImages())
      else setCellImages([])
    } catch (error) {
      showError(error, '문서를 열지 못했습니다.')
    }
  }

  function applySavedDocument(
    result: { path: string; fileName: string; dirty?: boolean } | null,
    message: string,
    startedRevision: number
  ) {
    if (!result) return
    setDoc((prev) => (prev ? { ...prev, path: result.path, fileName: result.fileName, kind: 'hwpx' } : prev))
    if (
      shouldClearRendererDirtyAfterSave({
        startedRevision,
        currentRevision: docRevisionRef.current,
        mainDirty: result.dirty
      })
    ) {
      setDirty(false)
    }
    setErrorBanner('')
    setStatus(`${message}: ${result.fileName}`)
  }

  async function saveDoc() {
    const startedRevision = docRevisionRef.current
    try {
      const saved = (await window.hanEditor.saveDocument()) as { path: string; fileName: string; dirty?: boolean }
      applySavedDocument(saved, '저장했습니다', startedRevision)
    } catch (error) {
      showError(error, '저장하지 못했습니다.')
    }
  }

  async function saveDocAs() {
    const startedRevision = docRevisionRef.current
    try {
      const saved = (await window.hanEditor.saveDocumentAs()) as { path: string; fileName: string; dirty?: boolean } | null
      applySavedDocument(saved, '다른 이름으로 저장했습니다', startedRevision)
    } catch (error) {
      showError(error, '다른 이름으로 저장하지 못했습니다.')
    }
  }

  async function saveDocNewVersion() {
    const startedRevision = docRevisionRef.current
    try {
      const saved = (await window.hanEditor.saveDocumentNewVersion()) as { path: string; fileName: string; dirty?: boolean }
      applySavedDocument(saved, '새 판을 저장했습니다', startedRevision)
    } catch (error) {
      showError(error, '새 판을 저장하지 못했습니다.')
    }
  }

  openDocRef.current = openDoc
  saveDocRef.current = saveDoc
  saveDocAsRef.current = saveDocAs
  saveDocNewVersionRef.current = saveDocNewVersion

  function syncDiff(nextChanges: DocumentChange[], keepView = false) {
    setChanges(nextChanges)
    navRef.current.setChanges(nextChanges)
    const snap = navRef.current.snapshot()
    setDiffLabel(snap.label)
    setActiveChange(snap.current)
    const locatedPage = pageForChange(pageLayoutsRef.current, sectionXmlsRef.current, indexRef.current, snap.current)
    if (!keepView && locatedPage != null) setPage(locatedPage)
  }

  async function undo() {
    try {
      const res = await window.hanEditor.undo()
      indexRef.current = res.index
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      bumpDocumentRevision()
      if (proposal || streaming) invalidateStaleAi(streaming ? 'stream' : 'edit')
      await refreshViewer(res.bytesBase64, true)
      syncDiff(res.changes, true)
    } catch (error) {
      showError(error, '실행 취소에 실패했습니다.')
    }
  }

  async function redo() {
    try {
      const res = await window.hanEditor.redo()
      indexRef.current = res.index
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      bumpDocumentRevision()
      if (proposal || streaming) invalidateStaleAi(streaming ? 'stream' : 'edit')
      await refreshViewer(res.bytesBase64, true)
      syncDiff(res.changes, true)
    } catch (error) {
      showError(error, '다시 실행에 실패했습니다.')
    }
  }

  async function signInChatGpt(payload?: { clientId?: string; newProfile?: boolean; enablePlanUsage?: boolean }) {
    setChatgptBusy(true)
    try {
      const result = await window.hanEditor.chatgptSignIn(payload)
      setChatgptStatus(result.status)
      if (!result.ok) {
        showError(new Error(result.error ?? 'ChatGPT 로그인에 실패했습니다.'), 'ChatGPT 로그인 실패')
        return
      }
      if (result.status.signedIn && result.status.planUsageEnabled && !result.status.welcomeSeen) {
        setChatgptWelcomeOpen(true)
      }
      if (result.status.signedIn && result.status.planUsageEnabled) {
        const listed = await window.hanEditor.listModels({
          settings: { ...settings, provider: 'chatgpt' },
          keys
        }) as { ok: boolean; models: string[]; error?: string }
        if (!listed.ok) {
          setModels([])
          setModelListError(listed.error ?? '모델 목록을 가져오지 못했습니다. 모델 이름을 직접 입력해 주세요.')
        } else {
          setModels(listed.models)
          setModelListError('')
          if (!settings.chatgptModel.trim() && listed.models[0]) {
            const next = { ...settings, provider: settings.provider === 'chatgpt' ? 'chatgpt' as const : settings.provider, chatgptModel: listed.models[0] }
            setSettings(next)
            await window.hanEditor.saveSettings({ settings: next, keys })
          }
        }
      }
    } catch (error) {
      showError(error, 'ChatGPT 로그인에 실패했습니다.')
    } finally {
      setChatgptBusy(false)
    }
  }

  async function signInOpenRouter() {
    setOpenrouterBusy(true)
    try {
      const result = await window.hanEditor.openrouterSignIn()
      setOpenrouterStatus(result.status)
      if (result.ok && result.settings) {
        setSettings((current) => mergeOpenRouterLoginSettings(current, result.settings))
      }
      if (!result.ok) {
        showError(new Error(result.error ?? 'OpenRouter 로그인에 실패했습니다.'), 'OpenRouter 로그인 실패')
        return
      }
      if (result.status.connected) {
        const listed = await window.hanEditor.listModels({
          settings: { ...settings, provider: 'openrouter', openrouterModel: result.settings?.openrouterModel ?? settings.openrouterModel },
          keys
        }) as { ok: boolean; models: string[]; error?: string }
        if (!listed.ok) {
          setModels([])
          setModelListError(listed.error ?? '모델 목록을 가져오지 못했습니다. 모델 이름을 직접 입력해 주세요.')
        } else {
          setModels(listed.models)
          setModelListError('')
        }
      }
    } catch (error) {
      showError(error, 'OpenRouter 로그인에 실패했습니다.')
    } finally {
      setOpenrouterBusy(false)
    }
  }

  async function disconnectOpenRouter() {
    setOpenrouterBusy(true)
    try {
      const result = await window.hanEditor.openrouterDisconnect()
      setOpenrouterStatus(result.status)
    } catch (error) {
      showError(error, 'OpenRouter 연결 해제에 실패했습니다.')
    } finally {
      setOpenrouterBusy(false)
    }
  }

  async function signOutChatGpt() {
    setChatgptBusy(true)
    try {
      const result = await window.hanEditor.chatgptSignOut()
      setChatgptStatus(result.status)
      if (result.message) showError(new Error(result.message), result.message)
    } catch (error) {
      showError(error, 'ChatGPT 로그아웃에 실패했습니다.')
    } finally {
      setChatgptBusy(false)
    }
  }

  function jumpDiff(dir: 'prev' | 'next') {
    const change = dir === 'next' ? navRef.current.next() : navRef.current.prev()
    const snap = navRef.current.snapshot()
    setDiffLabel(snap.label)
    setActiveChange(change)
    const locatedPage = pageForChange(pageLayoutsRef.current, sectionXmlsRef.current, indexRef.current, change)
    if (locatedPage != null) setPage(locatedPage)
  }

  async function sendChat(overrideText?: string, migratePrior = false, retry = false) {
    const userText = (retry ? lastRequestRef.current?.userText : overrideText ?? draft)?.trim() ?? ''
    if (!userText || streaming) return
    if (!overrideText && !retry) setDraft('')
    const turn = beginChatTurn({
      screenChat: chatRef.current,
      userText,
      retry,
      retryRequestMessages: retry ? lastRequestRef.current?.messages : undefined
    })
    lastRequestRef.current = {
      messages: turn.requestMessages,
      migratePrior: retry ? Boolean(lastRequestRef.current?.migratePrior) : migratePrior,
      userText
    }
    const gen = ++streamGenRef.current
    streamBaseRevisionRef.current = docRevisionRef.current
    acceptChunksRef.current = true
    setChatError('')
    setChatNotice('')
    chatNoticeRef.current = ''
    overwriteNoticeSeenRef.current = false
    setCanRetry(false)
    setChat(turn.screenChat)
    setStreaming(true)
    streamedOpsRef.current = []
    proposalFromStreamRef.current = false
    blockedOverwriteRef.current = []
    try {
      const chatResult = await window.hanEditor.chat({
        projectId: project?.id,
        presetId: presetId || undefined,
        migratePrior: lastRequestRef.current.migratePrior,
        messages: turn.requestMessages
      }) as { blockedOverwriteNodeIds?: string[] } | boolean
      if (chatResult && typeof chatResult === 'object' && Array.isArray(chatResult.blockedOverwriteNodeIds)) {
        blockedOverwriteRef.current = chatResult.blockedOverwriteNodeIds
      }
      if (streamGenRef.current !== gen) return
      acceptChunksRef.current = false
      setChat((prev) => {
        const last = prev[prev.length - 1]
        const textOps = extractPatchOpsFromText(last?.content ?? '') as unknown as PatchOp[]
        const ops = prepareProposalOps(streamedOpsRef.current.length ? streamedOpsRef.current : textOps, indexRef.current)
        if (ops.length) {
          if (isProposalStale(streamBaseRevisionRef.current, docRevisionRef.current)) {
            streamedOpsRef.current = []
            proposalFromStreamRef.current = false
            setProposal(null)
            setStatus(STALE_AI_STREAM_NOTICE)
            return prev
          }
          proposalFromStreamRef.current = true
          setProposal({
            ops,
            raw: last?.content ?? '',
            baseRevision: streamBaseRevisionRef.current,
            blockedOverwriteNodeIds: blockedOverwriteRef.current,
            overwriteNoticeSeen: overwriteNoticeSeenRef.current
          })
          return markAssistantProposalNotice(prev)
        }
        return prev
      })
    } catch (error) {
      if (streamGenRef.current !== gen) return
      rollbackFailedStream(error instanceof Error ? error.message : 'AI 요청에 실패했습니다.')
    } finally {
      if (streamGenRef.current === gen) setStreaming(false)
    }
  }

  async function cancelChat() {
    streamGenRef.current += 1
    await window.hanEditor.cancelChat()
    rollbackFailedStream('요청이 취소되었습니다.')
  }

  async function migratePriorDeliverable() {
    if (!project) {
      showError(new Error('이전 제출본을 이관하려면 참고 자료 허브에서 프로젝트를 먼저 선택하십시오.'), '프로젝트 필요')
      return
    }
    const structured = await window.hanEditor.projectStructured(project.id)
    if (!structured.length) {
      showError(new Error('활성화된 이전 제출본 .hwpx 참고 파일이 없습니다.'), '이전 제출본 없음')
      return
    }
    setRightTab('chat')
    setPresetId(BUILTIN_PROMPT_PRESET_IDS.migratePrior)
    await sendChat('이전 제출본의 구조화된 구역과 표를 현재 서식 슬롯에 매핑해 채워 주세요. 이전 제출본에 없는 값은 [확인 필요: ○○○] 로 남겨 주세요.', true)
  }

  async function applyProposal() {
    if (!proposal) return
    if (isProposalStale(proposal.baseRevision, docRevisionRef.current)) {
      setProposal(null)
      setStatus(STALE_AI_PROPOSAL_NOTICE)
      return
    }
    const selectedOps = filterSelectedOps(proposal.ops, proposalSelected)
    if (selectedOps.length === 0) {
      showError(new Error('적용할 제안 항목을 하나 이상 선택하십시오.'), '선택 항목 없음')
      return
    }
    let selectedPreviews: PatchPreview[]
    try {
      selectedPreviews = (await window.hanEditor.previewOps(selectedOps)) as PatchPreview[]
    } catch (error) {
      showError(error, '패치 미리보기를 만들지 못했습니다.')
      return
    }
    const safe = filterProposalOps(selectedOps, selectedPreviews, proposal.blockedOverwriteNodeIds, index)
    if (safe.ops.length === 0) {
      setProposal(null)
      const notice = noticeAfterProposalFilter(0, safe.droppedOverwrite)
      setStatus(notice)
      setChatNotice(notice)
      return
    }
    try {
      const res = await window.hanEditor.applyOps(safe.ops)
      indexRef.current = res.index
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      bumpDocumentRevision()
      setProposal(null)
      await refreshViewer(res.bytesBase64, true)
      syncDiff([...(changes ?? []), ...res.changes], true)
    } catch (error) {
      showError(error, '패치를 적용하지 못했습니다.')
    }
  }

  async function applyDirectParagraphEdit(nodeId: string, newText: string) {
    const hadProposal = Boolean(proposal)
    const wasStreaming = streaming
    const res = await window.hanEditor.applyOps([buildDirectEditOp(nodeId, newText)])
    indexRef.current = res.index
    setIndex(res.index)
    setUndoCount(res.undoCount)
    setRedoCount(res.redoCount)
    setDirty(true)
    bumpDocumentRevision()
    if (hadProposal || wasStreaming) invalidateStaleAi(wasStreaming ? 'stream' : 'edit')
    else setStatus('직접 편집을 적용했습니다.')
    await refreshViewer(res.bytesBase64, true)
    syncDiff([...(changes ?? []), ...res.changes], true)
  }

  async function commitInlineEdit() {
    const current = inlineEditRef.current
    if (!current || applyingInlineRef.current) return
    applyingInlineRef.current = true
    skipInlineBlurRef.current = true
    setInlineEdit(null)
    try {
      if (!shouldApplyInlineEdit(current.text, current.draft)) return
      await applyDirectParagraphEdit(current.nodeId, current.draft)
    } catch (error) {
      showError(error, '직접 편집을 적용하지 못했습니다.')
    } finally {
      applyingInlineRef.current = false
      skipInlineBlurRef.current = false
    }
  }

  function cancelInlineEdit() {
    skipInlineBlurRef.current = true
    setInlineEdit(null)
    skipInlineBlurRef.current = false
  }

  async function onViewerClick(event: React.MouseEvent<HTMLDivElement>) {
    if (inlineEditRef.current) return
    if (!doc || !index) return
    if (!canDirectEditDocument(doc.kind)) {
      setStatus(HWP_DIRECT_EDIT_NOTICE)
      return
    }
    const svg = pageWrapRef.current?.querySelector('svg')
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    try {
      const bytes = b64ToBytes(currentBytesRef.current || doc.bytesBase64)
      const pageInfoGuess = { width: Number(svg.getAttribute('width')) || rect.width, height: Number(svg.getAttribute('height')) || rect.height }
      const point = clientPointToPagePoint(event.clientX, event.clientY, rect, pageInfoGuess.width, pageInfoGuess.height)
      if (!point) {
        setStatus(UNRESOLVED_EDIT_TARGET_NOTICE)
        return
      }
      const snapshot = await hitTestDocumentPage(bytes, page, point.x, point.y)
      const scaled = clientPointToPagePoint(event.clientX, event.clientY, rect, snapshot.pageInfo.width, snapshot.pageInfo.height)
      if (!scaled) {
        setStatus(UNRESOLVED_EDIT_TARGET_NOTICE)
        return
      }
      snapshot.click = scaled
      const sections = await readHwpxSectionXmls(bytes)
      const resolved = resolveDirectEditTarget(snapshot, sections, index)
      if (!resolved.ok) {
        setStatus(resolved.reason)
        return
      }
      if (proposal || streaming) {
        setStatus(streaming ? STALE_AI_STREAM_NOTICE : STALE_AI_PROPOSAL_NOTICE)
      }
      setInlineEdit({ ...resolved.target, draft: resolved.target.text })
      requestAnimationFrame(() => inlineInputRef.current?.focus())
    } catch (error) {
      showError(error, UNRESOLVED_EDIT_TARGET_NOTICE)
    }
  }

  async function ensureProject(): Promise<ProjectMeta> {
    if (project) return project
    const created = await window.hanEditor.createProject('샘플 프로젝트')
    setProject(created)
    setProjects(await window.hanEditor.listProjects())
    return created
  }

  async function addRefs() {
    try {
      const p = await ensureProject()
      try {
        const next = await window.hanEditor.addProjectFiles(p.id)
        setProject(next)
      } catch (error) {
        setProject(await window.hanEditor.loadProject(p.id))
        showError(error, '참고 파일을 추가하지 못했습니다.')
      }
    } catch (error) {
      showError(error, '참고 파일을 추가하지 못했습니다.')
    }
  }

  async function capture() {
    const perm = await window.hanEditor.capturePermission()
    if (perm.status === 'denied' || perm.status === 'restricted') {
      setPermGuide(perm.guide)
      setPermOpen(true)
      return
    }
    const result = await window.hanEditor.captureScreen()
    if (!result.ok) {
      if (result.permission?.needsPermission || result.permission?.status === 'denied' || result.permission?.status === 'restricted') {
        setPermGuide(result.permission.guide)
        setPermOpen(true)
      }
      return
    }
    const p = await ensureProject()
    await window.hanEditor.addProjectImage(p.id, { base64: result.base64, mimeType: result.mimeType, name: result.name, source: 'capture' })
    setProject(await window.hanEditor.loadProject(p.id))
  }

  async function pickImage() {
    const img = await window.hanEditor.pickImage()
    if (!img) return
    const p = await ensureProject()
    await window.hanEditor.addProjectImage(p.id, { ...img, source: 'upload' })
    setProject(await window.hanEditor.loadProject(p.id))
  }

  async function pasteImage() {
    const img = await window.hanEditor.clipboardImage()
    if (!img) return
    const p = await ensureProject()
    await window.hanEditor.addProjectImage(p.id, { ...img, source: 'clipboard' })
    setProject(await window.hanEditor.loadProject(p.id))
  }

  async function insertImage(imageId: string) {
    if (!project || !index || !doc || doc.kind !== 'hwpx') {
      setStatus('이미지를 넣으려면 편집 가능한 .hwpx 문서를 먼저 여십시오.')
      return
    }
    const image = await window.hanEditor.readProjectImage(project.id, imageId)
    const fallback = index.formSlots[0]?.targetNodeId ?? index.paragraphs.find((p) => !p.inHeaderFooter)?.nodeId
    const nodeId = targetNodeId || fallback
    if (!nodeId) {
      setStatus('이미지를 넣을 대상 노드를 선택하십시오.')
      return
    }
    const res = await window.hanEditor.applyOps([
      {
        type: 'insert_image',
        targetNodeId: nodeId,
        imageDataBase64: image.base64,
        mimeType: image.mimeType,
        caption: image.name
      }
    ])
    indexRef.current = res.index
    setIndex(res.index)
    setUndoCount(res.undoCount)
    setRedoCount(res.redoCount)
    setDirty(true)
    bumpDocumentRevision()
    if (proposal || streaming) invalidateStaleAi(streaming ? 'stream' : 'edit')
    await refreshViewer(res.bytesBase64, true)
    syncDiff([...(changes ?? []), ...res.changes], true)
    setStatus(`${image.name} 이미지를 ${nodeId} 에 삽입했습니다.`)
    setCellImages(await window.hanEditor.listDocumentCellImages())
  }

  async function refreshCellImages() {
    if (!doc || doc.kind !== 'hwpx') {
      setCellImages([])
      return
    }
    setCellImages(await window.hanEditor.listDocumentCellImages())
  }

  async function startCaptureNumbering(input: { label: string; base64: string; mimeType: string; preferredCellId?: string }) {
    if (!index || !doc || doc.kind !== 'hwpx') {
      setStatus('번호 표시를 하려면 편집 가능한 .hwpx 문서를 먼저 여십시오.')
      return
    }
    const target = defaultLayoutTargetNodeId(index, input.preferredCellId || targetNodeId)
    if (typeof target !== 'string') {
      setStatus(target.error)
      return
    }
    setNumberingBusy(true)
    try {
      const preview = await window.hanEditor.previewCapturePng({ base64: input.base64, mimeType: input.mimeType })
      const support = await window.hanEditor.captureVisionSupport()
      let markers: CaptureMarker[] = []
      let notice = support.reason
      if (support.supported) {
        const suggested = await window.hanEditor.suggestCaptureMarkers({ base64: preview.base64, mimeType: 'image/png' })
        if (suggested.ok) {
          markers = suggested.markers
          notice = '비전 모델이 번호 위치를 제안했습니다. HTML/스크립트는 실행하지 않고 마커 데이터만 사용합니다.'
        } else {
          notice = `${suggested.error} 미리보기에서 직접 마커를 찍을 수 있습니다.`
        }
      }
      setNumbering({
        sourceLabel: input.label,
        previewBase64: preview.base64,
        originalBase64: input.base64,
        mimeType: input.mimeType,
        targetNodeId: target,
        descriptionText: descriptionTextForLayoutCell(index, target),
        vision: support.supported,
        visionConfirmed: support.confirmed,
        notice,
        markers
      })
    } catch (error) {
      showError(error, '번호 표시 미리보기를 열지 못했습니다.')
    } finally {
      setNumberingBusy(false)
    }
  }

  async function confirmCaptureNumbering() {
    if (!numbering || !index) return
    setNumberingBusy(true)
    try {
      const rendered = await window.hanEditor.renderNumberedCapture({
        base64: numbering.originalBase64,
        mimeType: numbering.mimeType,
        markers: numbering.markers
      })
      const res = await window.hanEditor.applyOps([
        {
          type: 'insert_image',
          targetNodeId: numbering.targetNodeId,
          imageDataBase64: rendered.base64,
          mimeType: 'image/png',
          widthMm: rendered.widthMm,
          heightMm: rendered.heightMm,
          numberedCapture: true
        }
      ])
      indexRef.current = res.index
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      bumpDocumentRevision()
      if (proposal || streaming) invalidateStaleAi(streaming ? 'stream' : 'edit')
      await refreshViewer(res.bytesBase64, true)
      syncDiff([...(changes ?? []), ...res.changes], true)
      await refreshCellImages()
      setNumbering(null)
      setStatus(`번호 표시 이미지를 ${numbering.targetNodeId} 칸에 넣었습니다. 원본 캡처는 그대로 두었습니다.`)
    } catch (error) {
      showError(error, '번호 표시 이미지를 넣지 못했습니다.')
    } finally {
      setNumberingBusy(false)
    }
  }

  async function startWireframe() {
    if (!index || !doc || doc.kind !== 'hwpx') {
      setStatus('와이어프레임을 그리려면 편집 가능한 .hwpx 문서를 먼저 여십시오.')
      return
    }
    const target = defaultLayoutTargetNodeId(index, targetNodeId)
    if (typeof target !== 'string') {
      setStatus(target.error)
      return
    }
    setWireframeBusy(true)
    try {
      const suggested = await window.hanEditor.suggestWireframe({ projectId: project?.id })
      const parsed = parseWireframeJson(suggested.document)
      const document: WireframeDocument = parsed.ok ? parsed.document : sampleWireframeDocument()
      const notice = suggested.ok
        ? 'AI가 허용 부품 JSON 배치를 제안했습니다. HTML/SVG/스크립트는 실행하지 않고 검증된 배치만 그립니다.'
        : `${suggested.error ?? 'AI 제안을 쓰지 못했습니다.'} 미리보기에서 가상 배치를 고친 뒤 넣을 수 있습니다.`
      setWireframe({
        document,
        targetNodeId: target,
        descriptionText: descriptionTextForLayoutCell(index, target),
        notice
      })
    } catch (error) {
      showError(error, '와이어프레임 미리보기를 열지 못했습니다.')
    } finally {
      setWireframeBusy(false)
    }
  }

  async function confirmWireframe() {
    if (!wireframe || !index) return
    const parsed = parseWireframeJson(wireframe.document)
    if (!parsed.ok) {
      setStatus(parsed.error)
      return
    }
    setWireframeBusy(true)
    try {
      const existingSvg = renderWireframeSvg(parsed.document.existing)
      const changedSvg = renderWireframeSvg(parsed.document.changed)
      const existingPng = await svgToPngBase64(existingSvg, WIREFRAME_SVG_WIDTH, WIREFRAME_SVG_HEIGHT)
      const changedPng = await svgToPngBase64(changedSvg, WIREFRAME_SVG_WIDTH, WIREFRAME_SVG_HEIGHT)
      const size = captureDisplaySizeMm(WIREFRAME_SVG_WIDTH, WIREFRAME_SVG_HEIGHT)
      const res = await window.hanEditor.applyOps([
        {
          type: 'insert_image',
          targetNodeId: wireframe.targetNodeId,
          imageDataBase64: existingPng,
          mimeType: 'image/png',
          widthMm: size.widthMm,
          heightMm: size.heightMm,
          wireframe: 'existing'
        },
        {
          type: 'insert_image',
          targetNodeId: wireframe.targetNodeId,
          imageDataBase64: changedPng,
          mimeType: 'image/png',
          widthMm: size.widthMm,
          heightMm: size.heightMm,
          wireframe: 'changed'
        }
      ])
      indexRef.current = res.index
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      bumpDocumentRevision()
      if (proposal || streaming) invalidateStaleAi(streaming ? 'stream' : 'edit')
      await refreshViewer(res.bytesBase64, true)
      syncDiff([...(changes ?? []), ...res.changes], true)
      await refreshCellImages()
      setWireframe(null)
      setStatus(`와이어프레임 두 장을 ${wireframe.targetNodeId} 칸에 넣었습니다.`)
    } catch (error) {
      showError(error, '와이어프레임을 넣지 못했습니다.')
    } finally {
      setWireframeBusy(false)
    }
  }

  const highlights = useMemo(() => {
    return locateChangeRects(pageLayouts, sectionXmls, index, changes)
      .filter((item) => item.page === page)
      .map((item) => ({
        change: item.change,
        rect: item.rect,
        active: activeChange?.nodeId === item.change.nodeId
      }))
  }, [changes, activeChange, pageLayouts, sectionXmls, index, page])

  const aiCredentialsReady = hasRequiredAiCredentials({
    settings,
    keysPresent,
    chatgpt: chatgptStatus,
    openrouter: openrouterStatus
  })
  const aiUsageLabel = emptyChatUsageLabel(settings)
  const canSaveHwpx = Boolean(doc && doc.kind === 'hwpx')
  const saveDisabledReason = doc?.kind === 'hwp' ? HWP_SAVE_DISABLED_NOTICE : undefined

  return (
    <div className="app" onPaste={(e) => {
      if (e.clipboardData?.files?.length) void pasteImage()
    }}>
      <div className="toolbar">
        <button onClick={() => void openDoc()}>문서 열기</button>
        <button onClick={() => void saveDoc()} disabled={!canSaveHwpx} className={dirty ? 'dirty' : ''} title={saveDisabledReason}>
          저장{dirty ? ' *' : ''}
        </button>
        <button onClick={() => void saveDocAs()} disabled={!canSaveHwpx} title={saveDisabledReason}>
          다른 이름으로 저장
        </button>
        <button onClick={() => void saveDocNewVersion()} disabled={!canSaveHwpx} title={saveDisabledReason}>
          새 판 저장
        </button>
        <button onClick={() => void undo()} disabled={undoCount === 0}>실행 취소 ({undoCount})</button>
        <button onClick={() => void redo()} disabled={redoCount === 0}>다시 실행 ({redoCount})</button>
        <button onClick={() => setViewMode(viewMode === 'page' ? 'diff' : 'page')}>
          {viewMode === 'page' ? '변경 Diff' : '페이지 뷰'}
        </button>
        <span className="spacer" />
        <span className="chip">{status}</span>
        <button onClick={() => void startWireframe()} disabled={!canSaveHwpx || wireframeBusy}>와이어프레임 그리기</button>
        <button onClick={() => setSettingsOpen(true)}>AI 설정</button>
      </div>
      {errorBanner && (
        <div className="error-banner">
          <span>{errorBanner}</span>
          <button onClick={() => setErrorBanner('')}>닫기</button>
        </div>
      )}
      {doc?.hwpNotice && <div className="notice">{doc.hwpNotice}</div>}
      {doc?.kind === 'hwp' && !doc.hwpNotice?.includes(HWP_SAVE_DISABLED_NOTICE) && (
        <div className="notice">{HWP_SAVE_DISABLED_NOTICE}</div>
      )}
      <div className="workspace">
        <section className="pane">
          <div className="pane-head">
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page <= 0}>이전 쪽</button>
            <span>{svgs.length ? `${page + 1} / ${svgs.length}` : '0 / 0'}</span>
            <button onClick={() => setPage((p) => Math.min(svgs.length - 1, p + 1))} disabled={page >= svgs.length - 1}>다음 쪽</button>
            <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.1))}>축소</button>
            <button onClick={() => setZoom((z) => Math.min(2.5, z + 0.1))}>확대</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button onClick={() => jumpDiff('prev')} disabled={changes.length === 0}>이전 변경</button>
            <button onClick={() => jumpDiff('next')} disabled={changes.length === 0}>다음 변경</button>
            <span>{diffLabel}</span>
          </div>
          {viewMode === 'diff' && (
            <div className="pane-head">
              {changes.map((c) => (
                <div key={c.nodeId + c.after} className={`diff-item ${c.kind}`}>
                  <strong>{c.nodeId}</strong> {c.before || '(없음)'} → {c.after || '(삭제)'}
                </div>
              ))}
              {changes.length === 0 && <span className="muted">변경 내역이 없습니다.</span>}
            </div>
          )}
          <div className="viewer" ref={viewerRef}>
            {currentSvg ? (
              <div
                className="page-wrap"
                ref={pageWrapRef}
                style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                onClick={(e) => void onViewerClick(e)}
              >
                <div dangerouslySetInnerHTML={{ __html: currentSvg }} />
                {highlights.map((h) => (
                  <div
                    key={`${h.change.nodeId}-${h.rect.x}-${h.rect.y}`}
                    className={`hl ${h.active ? 'active' : ''}`}
                    style={{
                      left: h.rect.x,
                      top: h.rect.y,
                      width: h.rect.w,
                      height: h.rect.h,
                      background: highlightColor(h.change.kind)
                    }}
                  />
                ))}
                {inlineEdit && (
                  <textarea
                    ref={inlineInputRef}
                    className="inline-edit"
                    data-testid="inline-edit"
                    value={inlineEdit.draft}
                    style={{
                      left: inlineEdit.cursorRect.x,
                      top: inlineEdit.cursorRect.y,
                      width: inlineEdit.cursorRect.w,
                      height: inlineEdit.cursorRect.h
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      const draft = e.target.value
                      setInlineEdit((cur) => (cur ? { ...cur, draft } : cur))
                    }}
                    onKeyDown={(e) => {
                      const action = inlineEditKeyAction({
                        key: e.key,
                        shiftKey: e.shiftKey,
                        isComposing: e.nativeEvent.isComposing,
                        keyCode: e.keyCode
                      })
                      if (action === 'none' && e.key === 'Enter') return
                      if (action === 'newline') return
                      if (action === 'cancel') {
                        e.preventDefault()
                        cancelInlineEdit()
                        return
                      }
                      if (action === 'apply') {
                        e.preventDefault()
                        void commitInlineEdit()
                      }
                    }}
                    onBlur={() => {
                      if (skipInlineBlurRef.current) return
                      void commitInlineEdit()
                    }}
                  />
                )}
              </div>
            ) : (
              <p className="muted">왼쪽에서 .hwpx 또는 .hwp 문서를 여십시오. 문단이나 표 칸을 눌러 .hwpx 텍스트를 바로 고칠 수 있습니다. 렌더링은 로컬 WASM으로 오프라인 동작합니다.</p>
            )}
          </div>
        </section>
        <section className="pane">
          <div className="pane-head">
            <div className="right-tabs">
              <button className={rightTab === 'chat' ? 'active' : ''} onClick={() => setRightTab('chat')}>AI 채팅</button>
              <button className={rightTab === 'refs' ? 'active' : ''} onClick={() => setRightTab('refs')}>참고 자료 허브</button>
            </div>
          </div>
          {rightTab === 'refs' ? (
            <div className="right-body">
              <div className="row">
                <button onClick={() => void ensureProject()}>프로젝트 만들기</button>
                <select value={project?.id ?? ''} onChange={async (e) => setProject(await window.hanEditor.loadProject(e.target.value))}>
                  <option value="">프로젝트 선택</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button onClick={() => void addRefs()}>참고 파일 추가</button>
              </div>
              <p className="muted">{REFERENCE_FILE_FORMAT_HINT}</p>
              {(project?.files ?? []).map((f) => (
                <div className="card row" key={f.id}>
                  <strong>{f.name}</strong>
                  <label><input type="checkbox" checked={f.enabled} onChange={async (e) => setProject(await window.hanEditor.toggleProjectFile(project!.id, f.id, e.target.checked))} /> 참조 {f.enabled ? 'ON' : 'OFF'}</label>
                  <button onClick={async () => setProject(await window.hanEditor.removeProjectFile(project!.id, f.id))}>삭제</button>
                </div>
              ))}
              <div className="row">
                <button onClick={() => void capture()}>화면 캡처</button>
                <button onClick={() => void pickImage()}>이미지 파일</button>
                <button onClick={() => void pasteImage()}>클립보드 붙여넣기</button>
                <button onClick={() => void startWireframe()} disabled={!canSaveHwpx || wireframeBusy}>와이어프레임 그리기</button>
              </div>
              {index && (
                <label className="field">이미지 삽입 대상
                  <select value={targetNodeId} onChange={(e) => setTargetNodeId(e.target.value)}>
                    <option value="">자동 선택</option>
                    {index.formSlots.map((s) => <option key={s.targetNodeId} value={s.targetNodeId}>{s.labelText} ({s.targetNodeId})</option>)}
                    {index.paragraphs.filter((p) => !p.inHeaderFooter).slice(0, 40).map((p) => (
                      <option key={p.nodeId} value={p.nodeId}>{p.nodeId} {p.text.slice(0, 24)}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="gallery">
                {(project?.images ?? []).map((img) => (
                  <div key={img.id} className="card">
                    <div className="muted">{img.name}</div>
                    <div className="muted">{img.mimeType}{img.byteSize != null ? ` · ${img.byteSize} bytes` : ''}</div>
                    {img.source === 'hwpx-bindata' && <div className="muted">이전 제출본 BinData</div>}
                    <div className="row">
                      <button onClick={() => void insertImage(img.id)}>원본 넣기</button>
                      <button onClick={() => void window.hanEditor.readProjectImage(project!.id, img.id).then((image) => startCaptureNumbering({ label: image.name, base64: image.base64, mimeType: image.mimeType }))}>번호 표시</button>
                    </div>
                  </div>
                ))}
              </div>
              {cellImages.length > 0 && (
                <div className="card">
                  <strong>표 칸 이미지</strong>
                  {cellImages.map((img) => (
                    <div key={`${img.cellNodeId}-${img.name}`} className="row">
                      <span className="muted">{img.labelText} ({img.cellNodeId})</span>
                      <button onClick={() => void startCaptureNumbering({ label: img.name, base64: img.base64, mimeType: img.mimeType, preferredCellId: img.cellNodeId })}>번호 표시</button>
                    </div>
                  ))}
                </div>
              )}
              {index && (
                <div className="card">
                  <strong>서식 슬롯</strong>
                  {index.formSlots.map((s) => (
                    <div key={s.slotId} className="muted">{s.labelText} → {s.targetNodeId} ({s.currentText || '빈 칸'})</div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="right-body chat-body">
              <div className="chat-toolbar">
                <label className="chat-preset-field">프리셋
                  <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                    <option value="">기본</option>
                    {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
                  </select>
                </label>
                <button type="button" onClick={() => setPresetId(BUILTIN_PROMPT_PRESET_IDS.koreanBullet)}>공문 개조식</button>
                <button type="button" onClick={() => void migratePriorDeliverable()}>이전 제출본 이관</button>
                <button type="button" onClick={() => setTemplatesOpen((open) => !open)}>
                  {templatesOpen ? '템플릿 닫기' : '템플릿'}
                </button>
              </div>
              {templatesOpen && (
                <div className="card chat-templates">
                  <strong>사용자 프롬프트 템플릿</strong>
                  <label className="field">이름
                    <input value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
                  </label>
                  <label className="field">본문
                    <textarea value={templateBody} onChange={(e) => setTemplateBody(e.target.value)} />
                  </label>
                  <div className="row">
                    <button onClick={async () => {
                      try {
                        await window.hanEditor.savePromptTemplate({ id: editingTemplateId || undefined, name: templateName, body: templateBody })
                        setTemplates(await window.hanEditor.listPromptTemplates())
                        setTemplateName('')
                        setTemplateBody('')
                        setEditingTemplateId('')
                      } catch (error) {
                        showError(error, '템플릿을 저장하지 못했습니다.')
                      }
                    }}>{editingTemplateId ? '템플릿 수정' : '템플릿 저장'}</button>
                  </div>
                  {templates.filter((tpl) => !tpl.builtin).map((tpl) => (
                    <div key={tpl.id} className="row">
                      <span>{tpl.name}</span>
                      <button onClick={() => { setPresetId(tpl.id); setEditingTemplateId(tpl.id); setTemplateName(tpl.name); setTemplateBody(tpl.body) }}>편집</button>
                      <button onClick={async () => setTemplates(await window.hanEditor.deletePromptTemplate(tpl.id))}>삭제</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="chat-log" ref={chatLogRef}>
                {chat.length === 0 && !proposal && (
                  <div className="chat-empty">
                    <p>아직 대화가 없습니다. 서식 작성을 지시해 보세요.</p>
                    <p className="muted">{aiUsageLabel}</p>
                    {!aiCredentialsReady && (
                      <p className="muted">AI 연결이 없습니다. 설정에서 제공자와 모델을 연결해 주세요.</p>
                    )}
                    <button type="button" onClick={() => setSettingsOpen(true)}>AI 설정 열기</button>
                  </div>
                )}
                {chat.map((m, i) => {
                  const display = m.role === 'assistant'
                    ? assistantBubbleText({
                      content: m.content,
                      streaming,
                      isLast: i === chat.length - 1,
                      notice: m.notice
                    })
                    : { text: m.content, placeholder: false }
                  return (
                    <div key={i} className={`bubble ${m.role}${display.placeholder ? ' placeholder' : ''}`}>
                      {display.text}
                    </div>
                  )
                })}
                {proposal && (
                  <div className="card">
                    <strong>패치 제안</strong>
                    {proposal.ops.map((op, i) => {
                      const preview = proposalPreviews[i] ?? localProposalPreview(op)
                      const parts = diffText(preview.before, preview.after)
                      return (
                        <label key={`${op.type}-${i}`} className="proposal-item">
                          <input
                            type="checkbox"
                            checked={proposalSelected[i] !== false}
                            onChange={(e) => {
                              setProposalSelected((prev) => {
                                const next = prev.length === proposal.ops.length ? [...prev] : allSelected(proposal.ops.length)
                                next[i] = e.target.checked
                                return next
                              })
                            }}
                          />
                          <div>
                            <div className="muted">{op.type} {preview.nodeId}</div>
                            <div className="proposal-diff">
                              <div className="proposal-diff-text"><span className="muted">Before</span> {preview.before || '(없음)'}</div>
                              <div className="proposal-diff-text"><span className="muted">After</span> {preview.after || '(삭제)'}</div>
                              <div className="proposal-diff-parts">
                                {parts.map((part, partIndex) => (
                                  <span key={partIndex} className={part.type === 'delete' ? 'diff-del' : part.type === 'insert' ? 'diff-add' : undefined}>
                                    {part.text}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                        </label>
                      )
                    })}
                    <div className="row">
                      <button onClick={() => void applyProposal()}>선택 항목 적용</button>
                      <button onClick={() => setProposal(null)}>거절</button>
                    </div>
                  </div>
                )}
              </div>
              {settings.provider === 'chatgpt' && chatgptStatus.signedIn && chatgptStatus.planUsageEnabled && (
                <div className="chatgpt-plan-row">
                  <span>Using ChatGPT plan</span>
                  <button type="button" onClick={() => void window.hanEditor.chatgptOpenUsage()}>Manage usage</button>
                </div>
              )}
              <div className="chat-composer-bar">
                <textarea
                  className="composer"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (!shouldSubmitComposerKey({
                      key: e.key,
                      shiftKey: e.shiftKey,
                      isComposing: e.nativeEvent.isComposing,
                      keyCode: e.keyCode
                    })) return
                    e.preventDefault()
                    void sendChat()
                  }}
                  placeholder="예: 참고 자료를 바탕으로 과제명과 수행기관 칸을 채워 주세요."
                />
                {chatNotice && <div className="muted">{chatNotice}</div>}
                {chatError && <div className="error-banner"><span>{chatError}</span></div>}
                <div className="row">
                  <button onClick={() => void sendChat()} disabled={streaming}>보내기</button>
                  <button onClick={() => void cancelChat()} disabled={!streaming}>취소</button>
                  <button onClick={() => void sendChat(undefined, false, true)} disabled={streaming || !canRetry}>재시도</button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
      {settingsOpen && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>AI 제공자 설정</h3>
            <label className="field">제공자
              <select value={settings.provider} onChange={(e) => setSettings({ ...settings, provider: e.target.value as AiSettings['provider'] })}>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="xai">xAI</option>
                <option value="gemini">Gemini</option>
                <option value="ollama">Ollama</option>
                <option value="openai-compat">OpenAI-compatible Custom Base URL</option>
                <option value="chatgpt">ChatGPT 계정</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </label>
            {settings.provider === 'chatgpt' && (
              <div className="chatgpt-settings">
                <strong>Use your ChatGPT plan</strong>
                <p className="muted">Complete eligible AI requests in this app with usage included in your ChatGPT plan or credits balance.</p>
                {chatgptStatus.signedIn ? (
                  <div className="card">
                    <div><strong>{chatgptStatus.accountLabel || 'ChatGPT 계정'}</strong></div>
                    <div className="muted">{chatgptStatus.email ?? chatgptStatus.name ?? 'Connected'}</div>
                    <div className={chatgptStatus.planUsageEnabled ? 'ok-text' : 'muted'}>
                      {chatgptStatus.planUsageEnabled ? 'ChatGPT plan usage is enabled.' : 'ChatGPT 플랜 사용 권한이 없습니다. API 키 제공자를 쓰거나 다시 로그인해 권한을 허용해 주세요.'}
                    </div>
                    <div className="row">
                      <button type="button" onClick={() => void window.hanEditor.chatgptOpenUsage()}>Manage usage</button>
                      {!chatgptStatus.planUsageEnabled && (
                        <button type="button" disabled={chatgptBusy} onClick={() => void signInChatGpt({ enablePlanUsage: true })}>Continue with ChatGPT</button>
                      )}
                      <button type="button" disabled={chatgptBusy} onClick={() => void signOutChatGpt()}>로그아웃</button>
                    </div>
                  </div>
                ) : (
                  <div className="row">
                    <button
                      type="button"
                      className="chatgpt-continue"
                      data-oai-siwc-button=""
                      disabled={chatgptBusy || !chatgptStatus.encryptionAvailable}
                      onClick={() => void signInChatGpt()}
                    >
                      Continue with ChatGPT
                    </button>
                    {chatgptBusy && <button type="button" onClick={() => void window.hanEditor.chatgptCancelSignIn()}>취소</button>}
                  </div>
                )}
                {!chatgptStatus.encryptionAvailable && (
                  <span className="muted">OS 보안 저장소(safeStorage)를 사용할 수 없어 ChatGPT 토큰을 저장하지 않습니다.</span>
                )}
                {chatgptStatus.accounts.filter((account) => !account.signedIn).map((account) => (
                  <div key={account.clientId} className="row">
                    <span>{account.label}</span>
                    <button type="button" disabled={chatgptBusy} onClick={() => void signInChatGpt({ clientId: account.clientId })}>다시 로그인</button>
                  </div>
                ))}
                {chatgptStatus.signedIn && (
                  <button type="button" disabled={chatgptBusy} onClick={() => void signInChatGpt({ newProfile: true })}>다른 ChatGPT 계정 추가</button>
                )}
              </div>
            )}
            {settings.provider === 'openrouter' && (
              <div className="openrouter-settings">
                <strong>OpenRouter 계정</strong>
                <p className="muted">시스템 브라우저에서 OpenRouter에 로그인하면 사용자 API 키가 이 앱의 OS 보안 저장소에만 저장됩니다.</p>
                {openrouterStatus.connected ? (
                  <div className="card">
                    <div><strong>OpenRouter</strong></div>
                    <div className="ok-text">연결됨</div>
                    <div className="row">
                      <button type="button" disabled={openrouterBusy} onClick={() => void disconnectOpenRouter()}>연결 해제</button>
                    </div>
                  </div>
                ) : (
                  <div className="row">
                    <button
                      type="button"
                      className="openrouter-login"
                      disabled={openrouterBusy || !openrouterStatus.encryptionAvailable}
                      onClick={() => void signInOpenRouter()}
                    >
                      OpenRouter 로그인
                    </button>
                    {openrouterBusy && <button type="button" onClick={() => void window.hanEditor.openrouterCancelSignIn()}>취소</button>}
                  </div>
                )}
                {!openrouterStatus.encryptionAvailable && (
                  <span className="muted">OS 보안 저장소(safeStorage)를 사용할 수 없어 OpenRouter 키를 저장하지 않습니다.</span>
                )}
              </div>
            )}
            {settings.provider !== 'ollama' && settings.provider !== 'chatgpt' && settings.provider !== 'openrouter' && (
              <label className="field">API 키
                <input
                  type="password"
                  value={keys[settings.provider === 'openai-compat' ? 'custom' : settings.provider] ?? ''}
                  onChange={(e) => setKeys({ ...keys, [settings.provider === 'openai-compat' ? 'custom' : settings.provider]: e.target.value })}
                />
              </label>
            )}
            {settings.provider === 'ollama' && (
              <>
                <label className="field">Ollama 주소
                  <input value={settings.ollamaBaseUrl} onChange={(e) => setSettings({ ...settings, ollamaBaseUrl: e.target.value })} />
                  {!isAllowedOllamaBaseUrl(settings.ollamaBaseUrl) && <span className="muted">http:// 또는 https:// 주소만 사용할 수 있습니다.</span>}
                </label>
                <label className="field">입력 한도(컨텍스트)
                  <select
                    value={String(normalizeOllamaInputLimit(settings.ollamaInputLimit))}
                    onChange={(e) => setSettings({ ...settings, ollamaInputLimit: normalizeOllamaInputLimit(e.target.value) })}
                  >
                    {OLLAMA_INPUT_LIMIT_OPTIONS.map((option) => (
                      <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
                    ))}
                  </select>
                  <span className="muted">한도를 늘리면 메모리와 시간이 더 듭니다. 모델이 지원하는 최대 컨텍스트를 넘지 않습니다.</span>
                </label>
              </>
            )}
            {settings.provider === 'openai-compat' && (
              <label className="field">Custom Base URL
                <input value={settings.customBaseUrl} onChange={(e) => setSettings({ ...settings, customBaseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
                {settings.customBaseUrl && !isAllowedHttpBaseUrl(settings.customBaseUrl, { label: 'Custom Base URL' }) && (
                  <span className="muted">http:// 또는 https:// 주소만 사용할 수 있습니다.</span>
                )}
              </label>
            )}
            <div className="row">
              <button onClick={async () => {
                setModelListError('')
                const result = await window.hanEditor.listModels({ settings, keys }) as { ok: boolean; models: string[]; error?: string }
                if (!result.ok) {
                  setModels([])
                  setModelListError(result.error ?? '모델 목록을 가져오지 못했습니다. 모델 이름을 직접 입력해 주세요.')
                  return
                }
                setModels(result.models)
              }}>모델 목록 불러오기</button>
              {models.length > 0 && (
                <select
                  value={String(settings[modelField(settings.provider)] ?? '')}
                  onChange={(e) => setSettings({ ...settings, [modelField(settings.provider)]: e.target.value })}
                >
                  {[String(settings[modelField(settings.provider)] ?? ''), ...models].filter((v, i, a) => v && a.indexOf(v) === i).map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              )}
            </div>
            <label className="field">모델 이름 (직접 입력)
              <input
                value={String(settings[modelField(settings.provider)] ?? '')}
                onChange={(e) => setSettings({ ...settings, [modelField(settings.provider)]: e.target.value })}
              />
            </label>
            {modelListError && <span className="muted">{modelListError}</span>}
            <div className="row">
              <button onClick={async () => {
                setConnectionStatus('연결 테스트 중...')
                const result = await window.hanEditor.testConnection({ settings, keys }) as { ok: boolean; latencyMs?: number; message: string }
                setConnectionStatus(result.message)
              }}>연결 테스트</button>
              {connectionStatus && <span className={connectionStatus.startsWith('연결 성공') ? 'ok-text' : 'muted'}>{connectionStatus}</span>}
            </div>
            <div className="row">
              <button onClick={async () => {
                if (settings.provider === 'ollama' && !isAllowedOllamaBaseUrl(settings.ollamaBaseUrl)) {
                  showError(new Error('Ollama 주소는 http:// 또는 https:// 만 허용됩니다.'), 'Ollama 주소 오류')
                  return
                }
                if (settings.provider === 'openai-compat' && !isAllowedHttpBaseUrl(settings.customBaseUrl, { label: 'Custom Base URL' })) {
                  showError(new Error('Custom Base URL은 http:// 또는 https:// 만 허용됩니다.'), 'Custom Base URL 오류')
                  return
                }
                const result = await window.hanEditor.saveSettings({ settings, keys }) as { ok: boolean; error?: string }
                if (!result.ok) {
                  showError(new Error(result.error ?? 'API 키를 저장하지 못했습니다.'), '설정 저장 실패')
                  return
                }
                const latest = await window.hanEditor.getSettings() as { settings: AiSettings; keysPresent?: Record<string, boolean>; chatgpt?: ChatGptPublicStatus; openrouter?: OpenRouterPublicStatus }
                setSettings(latest.settings)
                if (latest.keysPresent) setKeysPresent(latest.keysPresent)
                if (latest.chatgpt) setChatgptStatus(latest.chatgpt)
                if (latest.openrouter) setOpenrouterStatus(latest.openrouter)
                setSettingsOpen(false)
              }}>저장</button>
              <button onClick={() => setSettingsOpen(false)}>닫기</button>
            </div>
          </div>
        </div>
      )}
      {chatgptWelcomeOpen && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>You're using your ChatGPT plan</h3>
            <p>Eligible usage in this app uses your ChatGPT plan. Manage usage in your ChatGPT settings.</p>
            <div className="row">
              <button type="button" onClick={() => void window.hanEditor.chatgptOpenUsage()}>Manage usage</button>
              <button type="button" onClick={async () => {
                const status = await window.hanEditor.chatgptWelcomeSeen()
                setChatgptStatus(status)
                setChatgptWelcomeOpen(false)
              }}>Got it</button>
            </div>
          </div>
        </div>
      )}
      {chatgptLimitOpen && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Usage limit reached</h3>
            <p>Review your plan or this app's limit in ChatGPT settings.</p>
            <div className="row">
              <button type="button" onClick={() => void window.hanEditor.chatgptOpenUsage()}>Manage usage</button>
              <button type="button" onClick={() => setChatgptLimitOpen(false)}>닫기</button>
            </div>
          </div>
        </div>
      )}
      {numbering && (
        <CaptureNumberingModal
          session={numbering}
          busy={numberingBusy}
          onChange={(markers) => setNumbering({ ...numbering, markers })}
          onCancel={() => setNumbering(null)}
          onConfirm={() => void confirmCaptureNumbering()}
        />
      )}
      {wireframe && (
        <WireframePreviewModal
          session={wireframe}
          busy={wireframeBusy}
          onChange={(document) => setWireframe({ ...wireframe, document })}
          onCancel={() => setWireframe(null)}
          onConfirm={() => void confirmWireframe()}
        />
      )}
      {permOpen && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>화면 기록 권한 필요</h3>
            <p>{permGuide}</p>
            <div className="row">
              <button onClick={() => void window.hanEditor.openCaptureSettings()}>시스템 설정 열기</button>
              <button onClick={() => setPermOpen(false)}>닫기</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

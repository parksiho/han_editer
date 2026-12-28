import { useEffect, useMemo, useRef, useState } from 'react'
import type { AiSettings, DocumentChange, DocumentIndex, OpenDocumentResult, PatchOp, ProjectMeta, PromptTemplate } from '../../shared/types'
import { BUILTIN_PROMPT_PRESET_IDS, DEFAULT_AI_SETTINGS } from '../../shared/types'
import { DiffNavigator, findTextPage, highlightColor } from '../../shared/diff/navigator'
import { extractPatchOpsFromText } from '../../shared/ai/providers'
import { isAllowedOllamaBaseUrl } from '../../shared/ai/ollama-url'
import { renderDocumentPages } from './rhwp-viewer'

type ChatItem = { role: 'user' | 'assistant'; content: string }
type Proposal = { ops: PatchOp[]; raw: string }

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
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [dirty, setDirty] = useState(false)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [viewMode, setViewMode] = useState<'page' | 'diff'>('page')
  const [changes, setChanges] = useState<DocumentChange[]>([])
  const navRef = useRef(new DiffNavigator())
  const [diffLabel, setDiffLabel] = useState('0 / 0')
  const [activeChange, setActiveChange] = useState<DocumentChange | null>(null)
  const [rightTab, setRightTab] = useState<'chat' | 'refs'>('chat')
  const [projects, setProjects] = useState<ProjectMeta[]>([])
  const [project, setProject] = useState<ProjectMeta | null>(null)
  const [chat, setChat] = useState<ChatItem[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [permOpen, setPermOpen] = useState(false)
  const [permGuide, setPermGuide] = useState('')
  const [settings, setSettings] = useState<AiSettings>(DEFAULT_AI_SETTINGS)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [status, setStatus] = useState('문서를 열어 주세요.')
  const [errorBanner, setErrorBanner] = useState('')
  const [targetNodeId, setTargetNodeId] = useState('')
  const [templates, setTemplates] = useState<PromptTemplate[]>([])
  const [presetId, setPresetId] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [templateBody, setTemplateBody] = useState('')
  const [editingTemplateId, setEditingTemplateId] = useState('')
  const streamedOpsRef = useRef<PatchOp[]>([])

  function showError(error: unknown, fallback: string) {
    const message = error instanceof Error ? error.message : fallback
    setErrorBanner(message || fallback)
    setStatus(message || fallback)
  }

  const currentSvg = svgs[page] ?? ''

  useEffect(() => {
    window.hanEditor.getSettings().then((res: { settings: AiSettings }) => setSettings(res.settings))
    window.hanEditor.listProjects().then(setProjects)
    window.hanEditor.listPromptTemplates().then(setTemplates)
  }, [])

  useEffect(() => {
    void window.hanEditor.setDirty(dirty)
  }, [dirty])

  useEffect(() => {
    const off = window.hanEditor.onAiChunk((chunk) => {
      const c = chunk as { type: string; text?: string; error?: string; toolName?: string; toolArgs?: Record<string, unknown> }
      if (c.type === 'text' && c.text) {
        setChat((prev) => {
          const next = [...prev]
          const last = next[next.length - 1]
          if (last?.role === 'assistant') last.content += c.text
          else next.push({ role: 'assistant', content: c.text ?? '' })
          return next
        })
      }
      if (c.type === 'tool' && c.toolName) {
        const op = { type: c.toolName, ...(c.toolArgs ?? {}) } as PatchOp
        streamedOpsRef.current = [...streamedOpsRef.current, op]
        setProposal({ ops: streamedOpsRef.current, raw: c.toolName })
      }
      if (c.type === 'error') setStatus(c.error ?? 'AI 오류')
    })
    return () => {
      off()
    }
  }, [])

  async function refreshViewer(bytesBase64: string) {
    const rendered = await renderDocumentPages(b64ToBytes(bytesBase64))
    setSvgs(rendered.svgs)
    setPage((p) => Math.min(p, Math.max(0, rendered.pageCount - 1)))
  }

  async function openDoc() {
    try {
      const opened = (await window.hanEditor.openDocument()) as OpenDocumentResult | null
      if (!opened) return
      setDoc(opened)
      setIndex(opened.index)
      setDirty(false)
      setChanges([])
      navRef.current.setChanges([])
      setDiffLabel('0 / 0')
      setErrorBanner('')
      setStatus(opened.hwpNotice ?? `${opened.fileName} 을 열었습니다.`)
      await refreshViewer(opened.bytesBase64)
    } catch (error) {
      showError(error, '문서를 열지 못했습니다.')
    }
  }

  async function saveDoc() {
    try {
      await window.hanEditor.saveDocument()
      setDirty(false)
      setErrorBanner('')
      setStatus('저장했습니다.')
    } catch (error) {
      showError(error, '저장하지 못했습니다.')
    }
  }

  function syncDiff(nextChanges: DocumentChange[]) {
    setChanges(nextChanges)
    navRef.current.setChanges(nextChanges)
    const snap = navRef.current.snapshot()
    setDiffLabel(snap.label)
    setActiveChange(snap.current)
    if (snap.current) setPage(findTextPage(svgs, snap.current.after || snap.current.before))
  }

  async function undo() {
    try {
      const res = await window.hanEditor.undo()
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      await refreshViewer(res.bytesBase64)
      syncDiff(res.changes)
    } catch (error) {
      showError(error, '실행 취소에 실패했습니다.')
    }
  }

  async function redo() {
    try {
      const res = await window.hanEditor.redo()
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      await refreshViewer(res.bytesBase64)
      syncDiff(res.changes)
    } catch (error) {
      showError(error, '다시 실행에 실패했습니다.')
    }
  }

  function jumpDiff(dir: 'prev' | 'next') {
    const change = dir === 'next' ? navRef.current.next() : navRef.current.prev()
    const snap = navRef.current.snapshot()
    setDiffLabel(snap.label)
    setActiveChange(change)
    if (change) setPage(findTextPage(svgs, change.after || change.before))
  }

  async function sendChat(overrideText?: string, migratePrior = false) {
    const userText = (overrideText ?? draft).trim()
    if (!userText) return
    if (!overrideText) setDraft('')
    setChat((prev) => [...prev, { role: 'user', content: userText }, { role: 'assistant', content: '' }])
    setStreaming(true)
    streamedOpsRef.current = []
    try {
      await window.hanEditor.chat({
        projectId: project?.id,
        presetId: presetId || undefined,
        migratePrior,
        messages: [...chat, { role: 'user', content: userText }]
      })
      setChat((prev) => {
        const last = prev[prev.length - 1]
        const textOps = extractPatchOpsFromText(last?.content ?? '') as unknown as PatchOp[]
        const ops = streamedOpsRef.current.length ? streamedOpsRef.current : textOps
        if (ops.length) setProposal({ ops, raw: last?.content ?? '' })
        return prev
      })
    } catch (error) {
      showError(error, 'AI 요청에 실패했습니다.')
    } finally {
      setStreaming(false)
    }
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
    try {
      const res = await window.hanEditor.applyOps(proposal.ops)
      setIndex(res.index)
      setUndoCount(res.undoCount)
      setRedoCount(res.redoCount)
      setDirty(true)
      setProposal(null)
      await refreshViewer(res.bytesBase64)
      syncDiff([...(changes ?? []), ...res.changes])
    } catch (error) {
      showError(error, '패치를 적용하지 못했습니다.')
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
    const p = await ensureProject()
    const next = await window.hanEditor.addProjectFiles(p.id)
    setProject(next)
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
    setIndex(res.index)
    setUndoCount(res.undoCount)
    setRedoCount(res.redoCount)
    setDirty(true)
    await refreshViewer(res.bytesBase64)
    syncDiff([...(changes ?? []), ...res.changes])
    setStatus(`${image.name} 이미지를 ${nodeId} 에 삽입했습니다.`)
  }

  const highlights = useMemo(() => {
    return changes.map((change, i) => ({
      change,
      top: 48 + i * 36,
      active: activeChange?.nodeId === change.nodeId
    }))
  }, [changes, activeChange])

  return (
    <div className="app" onPaste={(e) => {
      if (e.clipboardData?.files?.length) void pasteImage()
    }}>
      <div className="toolbar">
        <button onClick={() => void openDoc()}>문서 열기</button>
        <button onClick={() => void saveDoc()} disabled={!doc || doc.kind !== 'hwpx'} className={dirty ? 'dirty' : ''}>
          저장{dirty ? ' *' : ''}
        </button>
        <button onClick={() => void undo()} disabled={undoCount === 0}>실행 취소 ({undoCount})</button>
        <button onClick={() => void redo()} disabled={redoCount === 0}>다시 실행 ({redoCount})</button>
        <button onClick={() => setViewMode(viewMode === 'page' ? 'diff' : 'page')}>
          {viewMode === 'page' ? '변경 Diff' : '페이지 뷰'}
        </button>
        <span className="spacer" />
        <span className="chip">{status}</span>
        <button onClick={() => setSettingsOpen(true)}>AI 설정</button>
      </div>
      {errorBanner && (
        <div className="error-banner">
          <span>{errorBanner}</span>
          <button onClick={() => setErrorBanner('')}>닫기</button>
        </div>
      )}
      {doc?.hwpNotice && <div className="notice">{doc.hwpNotice}</div>}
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
          <div className="viewer">
            {currentSvg ? (
              <div className="page-wrap" style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}>
                <div dangerouslySetInnerHTML={{ __html: currentSvg }} />
                {highlights.map((h) => (
                  <div
                    key={h.change.nodeId + h.top}
                    className={`hl ${h.active ? 'active' : ''}`}
                    style={{ top: h.top, background: highlightColor(h.change.kind) }}
                  />
                ))}
              </div>
            ) : (
              <p className="muted">왼쪽에서 .hwpx 또는 .hwp 문서를 여십시오. 렌더링은 로컬 WASM으로 오프라인 동작합니다.</p>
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
                  <button key={img.id} className="card" onClick={() => void insertImage(img.id)}>
                    <div className="muted">{img.name}</div>
                  </button>
                ))}
              </div>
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
            <div className="right-body">
              <div className="row">
                <label className="field">프롬프트 프리셋
                  <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                    <option value="">기본</option>
                    {templates.map((tpl) => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}
                  </select>
                </label>
                <button onClick={() => setPresetId(BUILTIN_PROMPT_PRESET_IDS.koreanBullet)}>공문 개조식</button>
                <button onClick={() => void migratePriorDeliverable()}>이전 제출본 이관</button>
              </div>
              <div className="card">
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
              <div className="chat-log">
                {chat.map((m, i) => <div key={i} className={`bubble ${m.role}`}>{m.content}</div>)}
              </div>
              {proposal && (
                <div className="card">
                  <strong>패치 제안</strong>
                  {proposal.ops.map((op, i) => <div key={i} className="muted">{op.type} {(op as { nodeId?: string }).nodeId ?? ''}</div>)}
                  <div className="row">
                    <button onClick={() => void applyProposal()}>적용</button>
                    <button onClick={() => setProposal(null)}>거절</button>
                  </div>
                </div>
              )}
              <textarea className="composer" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="예: 참고 자료를 바탕으로 과제명과 수행기관 칸을 채워 주세요." />
              <button onClick={() => void sendChat()} disabled={streaming}>보내기</button>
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
              </select>
            </label>
            {settings.provider !== 'ollama' && (
              <label className="field">API 키
                <input type="password" value={keys[settings.provider] ?? ''} onChange={(e) => setKeys({ ...keys, [settings.provider]: e.target.value })} />
              </label>
            )}
            {settings.provider === 'ollama' && (
              <>
                <label className="field">Ollama 주소
                  <input value={settings.ollamaBaseUrl} onChange={(e) => setSettings({ ...settings, ollamaBaseUrl: e.target.value })} />
                  {!isAllowedOllamaBaseUrl(settings.ollamaBaseUrl) && <span className="muted">http:// 또는 https:// 주소만 사용할 수 있습니다.</span>}
                </label>
                <div className="row">
                  <button onClick={async () => setOllamaModels(await window.hanEditor.listOllamaModels(settings.ollamaBaseUrl))}>모델 목록 불러오기</button>
                  <select value={settings.ollamaModel} onChange={(e) => setSettings({ ...settings, ollamaModel: e.target.value })}>
                    {[settings.ollamaModel, ...ollamaModels].filter((v, i, a) => a.indexOf(v) === i).map((m) => <option key={m}>{m}</option>)}
                  </select>
                </div>
              </>
            )}
            <div className="row">
              <button onClick={async () => {
                if (settings.provider === 'ollama' && !isAllowedOllamaBaseUrl(settings.ollamaBaseUrl)) {
                  showError(new Error('Ollama 주소는 http:// 또는 https:// 만 허용됩니다.'), 'Ollama 주소 오류')
                  return
                }
                const result = await window.hanEditor.saveSettings({ settings, keys }) as { ok: boolean; error?: string }
                if (!result.ok) {
                  showError(new Error(result.error ?? 'API 키를 저장하지 못했습니다.'), '설정 저장 실패')
                  return
                }
                setSettingsOpen(false)
              }}>저장</button>
              <button onClick={() => setSettingsOpen(false)}>닫기</button>
            </div>
          </div>
        </div>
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

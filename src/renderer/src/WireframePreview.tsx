import { useEffect, useMemo, useState } from 'react'
import { matchMarkersToDescription } from '../../shared/capture/description-check'
import {
  parseWireframeJson,
  wireframeDescriptionMarkers,
  type WireframeCard,
  type WireframeDocument,
  type WireframeScreen
} from '../../shared/wireframe/schema'
import { DEFAULT_WIREFRAME_SIDEBAR, DEFAULT_WIREFRAME_TOPBAR } from '../../shared/wireframe/chrome'
import { renderWireframeSvg, WIREFRAME_SVG_HEIGHT, WIREFRAME_SVG_WIDTH } from '../../shared/wireframe/svg'

export interface WireframeSession {
  document: WireframeDocument
  targetNodeId: string
  descriptionText: string
  notice: string
}

interface Props {
  session: WireframeSession
  busy: boolean
  onChange: (document: WireframeDocument) => void
  onCancel: () => void
  onConfirm: () => void
}

export function WireframePreviewModal({ session, busy, onChange, onCancel, onConfirm }: Props) {
  const [tab, setTab] = useState<'existing' | 'changed'>('changed')
  const parsed = useMemo(() => parseWireframeJson(session.document), [session.document])
  const screen = session.document[tab]
  const svg = parsed.ok ? renderWireframeSvg(screen) : ''
  const [previewUrl, setPreviewUrl] = useState('')
  const match = useMemo(
    () => matchMarkersToDescription(wireframeDescriptionMarkers(session.document), session.descriptionText, { checkNames: true }),
    [session.document, session.descriptionText]
  )

  useEffect(() => {
    if (!svg) {
      setPreviewUrl('')
      return
    }
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [svg])

  function updateScreen(next: WireframeScreen) {
    onChange({ ...session.document, [tab]: next })
  }

  function updateCard(index: number, patch: Partial<WireframeCard>) {
    const cards = screen.cards.map((card, i) => (i === index ? { ...card, ...patch } : card))
    updateScreen({ ...screen, cards })
  }

  return (
    <div className="modal-backdrop">
      <div className="modal wireframe-modal">
        <h3>와이어프레임 미리보기</h3>
        <p className="muted">{session.notice}</p>
        <div className="row">
          <button type="button" className={tab === 'existing' ? 'active' : ''} onClick={() => setTab('existing')}>기존화면</button>
          <button type="button" className={tab === 'changed' ? 'active' : ''} onClick={() => setTab('changed')}>변경화면</button>
        </div>
        {parsed.ok ? (
          <div className="wireframe-preview">
            {previewUrl && (
              <img src={previewUrl} alt={`${tab === 'existing' ? '기존' : '변경'} 와이어프레임`} width={WIREFRAME_SVG_WIDTH} height={WIREFRAME_SVG_HEIGHT} />
            )}
          </div>
        ) : (
          <div className="capture-mismatch">{parsed.error}</div>
        )}
        <label className="field">화면 제목
          <input value={screen.title} onChange={(event) => updateScreen({ ...screen, title: event.target.value })} />
        </label>
        <div className="row">
          <label className="field">
            <input
              type="checkbox"
              checked={Boolean(screen.sidebar)}
              onChange={(event) => {
                if (event.target.checked) {
                  updateScreen({ ...screen, sidebar: { ...DEFAULT_WIREFRAME_SIDEBAR, items: [...DEFAULT_WIREFRAME_SIDEBAR.items] } })
                } else {
                  const { sidebar: _sidebar, ...rest } = screen
                  updateScreen(rest)
                }
              }}
            />
            왼쪽 메뉴
          </label>
          <label className="field">
            <input
              type="checkbox"
              checked={Boolean(screen.topBar)}
              onChange={(event) => {
                if (event.target.checked) updateScreen({ ...screen, topBar: { ...DEFAULT_WIREFRAME_TOPBAR } })
                else {
                  const { topBar: _topBar, ...rest } = screen
                  updateScreen(rest)
                }
              }}
            />
            상단 바
          </label>
        </div>
        {screen.sidebar && (
          <>
            <div className="wireframe-edit-grid">
              <label className="field">로고
                <input value={screen.sidebar.logo} onChange={(event) => updateScreen({ ...screen, sidebar: { ...screen.sidebar!, logo: event.target.value } })} />
              </label>
              <label className="field">사용자명
                <input value={screen.sidebar.userName} onChange={(event) => updateScreen({ ...screen, sidebar: { ...screen.sidebar!, userName: event.target.value } })} />
              </label>
              <label className="field">선택 메뉴
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, screen.sidebar.items.length - 1)}
                  value={screen.sidebar.selected}
                  onChange={(event) => updateScreen({ ...screen, sidebar: { ...screen.sidebar!, selected: Number(event.target.value) } })}
                />
              </label>
              {screen.topBar && (
                <label className="field">알람
                  <input value={screen.topBar.alarm} onChange={(event) => updateScreen({ ...screen, topBar: { ...screen.topBar!, alarm: event.target.value } })} />
                </label>
              )}
            </div>
            <label className="field">메뉴 항목
              <input
                value={screen.sidebar.items.join(', ')}
                onChange={(event) =>
                  updateScreen({
                    ...screen,
                    sidebar: {
                      ...screen.sidebar!,
                      items: event.target.value.split(',').map((item) => item.trim()).filter(Boolean)
                    }
                  })
                }
              />
            </label>
          </>
        )}
        <div className="wireframe-card-list">
          {screen.cards.map((card, index) => (
            <div key={`${tab}-${index}`} className="card wireframe-card-edit">
              <strong>{card.type}{card.n != null ? ` · ${card.n}번` : ''}</strong>
              <label className="field">제목
                <input value={card.title} onChange={(event) => updateCard(index, { title: event.target.value })} />
              </label>
              <div className="wireframe-edit-grid">
                <label className="field">번호
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={card.n ?? ''}
                    onChange={(event) => {
                      const value = event.target.value
                      updateCard(index, { n: value === '' ? undefined : Number(value) })
                    }}
                  />
                </label>
                <label className="field">열
                  <input type="number" value={card.col} onChange={(event) => updateCard(index, { col: Number(event.target.value) })} />
                </label>
                <label className="field">행
                  <input type="number" value={card.row} onChange={(event) => updateCard(index, { row: Number(event.target.value) })} />
                </label>
                <label className="field">열 크기
                  <input type="number" value={card.colSpan} onChange={(event) => updateCard(index, { colSpan: Number(event.target.value) })} />
                </label>
                <label className="field">행 크기
                  <input type="number" value={card.rowSpan} onChange={(event) => updateCard(index, { rowSpan: Number(event.target.value) })} />
                </label>
              </div>
            </div>
          ))}
        </div>
        {match.ok ? (
          <p className="ok-text">주요 항목 설명 번호 줄과 와이어프레임 번호·항목 이름이 맞습니다.</p>
        ) : (
          <div className="capture-mismatch">
            <strong>번호-설명 불일치</strong>
            {match.issues.map((issue) => (
              <div key={issue}>{issue}</div>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" onClick={onCancel} disabled={busy}>취소</button>
          <button type="button" onClick={onConfirm} disabled={busy || !parsed.ok}>확인하고 칸에 넣기</button>
        </div>
      </div>
    </div>
  )
}

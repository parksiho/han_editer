import { useMemo, useRef, useState } from 'react'
import type { CaptureMarker } from '../../shared/capture/marker-schema'
import { nextMarkerNumber, renumberMarkers } from '../../shared/capture/marker-schema'
import { matchMarkersToDescription } from '../../shared/capture/description-check'
import { clientPointToImageRatio } from '../../shared/capture/preview-coords'
import { captureVisionGuide } from '../../shared/capture/vision-guide'

export interface CaptureNumberingSession {
  sourceLabel: string
  previewBase64: string
  originalBase64: string
  mimeType: string
  targetNodeId: string
  descriptionText: string
  vision: boolean
  visionConfirmed: boolean
  notice: string
  markers: CaptureMarker[]
}

interface Props {
  session: CaptureNumberingSession
  busy: boolean
  onChange: (markers: CaptureMarker[]) => void
  onCancel: () => void
  onConfirm: () => void
}

export function CaptureNumberingModal({ session, busy, onChange, onCancel, onConfirm }: Props) {
  const imageRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<number | null>(null)
  const [selected, setSelected] = useState<number | null>(session.markers[0]?.n ?? null)
  const match = useMemo(
    () => matchMarkersToDescription(session.markers, session.descriptionText),
    [session.markers, session.descriptionText]
  )

  function pointToRatio(event: React.PointerEvent | React.MouseEvent): { x: number; y: number } | null {
    const image = imageRef.current
    if (!image) return null
    return clientPointToImageRatio(event.clientX, event.clientY, image.getBoundingClientRect())
  }

  function addMarker(event: React.MouseEvent) {
    if (busy) return
    const point = pointToRatio(event)
    if (!point) return
    const n = nextMarkerNumber(session.markers)
    if (n > 20) return
    const next = [...session.markers, { n, x: point.x, y: point.y, name: `항목 ${n}` }]
    onChange(next)
    setSelected(n)
  }

  function moveMarker(n: number, event: React.PointerEvent) {
    const point = pointToRatio(event)
    if (!point) return
    onChange(session.markers.map((marker) => (marker.n === n ? { ...marker, ...point } : marker)))
  }

  function removeSelected() {
    if (selected == null) return
    const next = renumberMarkers(session.markers.filter((marker) => marker.n !== selected))
    onChange(next)
    setSelected(next[0]?.n ?? null)
  }

  return (
    <div className="modal-backdrop">
      <div className="modal capture-modal">
        <h3>화면 캡처 번호 표시</h3>
        <p className="muted">{session.sourceLabel}</p>
        {captureVisionGuide(session.vision, session.visionConfirmed) && (
          <p className="muted">{captureVisionGuide(session.vision, session.visionConfirmed)}</p>
        )}
        {session.notice && <p className="muted">{session.notice}</p>}
        <div className="capture-preview">
          <div className="capture-preview-stage" onClick={addMarker}>
          <img
            ref={imageRef}
            src={`data:image/png;base64,${session.previewBase64}`}
            alt="캡처 미리보기"
            draggable={false}
          />
          {session.markers.map((marker) => (
            <button
              key={marker.n}
              type="button"
              className={`capture-marker${selected === marker.n ? ' selected' : ''}`}
              style={{ left: `${marker.x * 100}%`, top: `${marker.y * 100}%` }}
              onClick={(event) => {
                event.stopPropagation()
                setSelected(marker.n)
              }}
              onPointerDown={(event) => {
                event.stopPropagation()
                dragRef.current = marker.n
                setSelected(marker.n)
                ;(event.currentTarget as HTMLButtonElement).setPointerCapture(event.pointerId)
              }}
              onPointerMove={(event) => {
                if (dragRef.current !== marker.n) return
                event.stopPropagation()
                moveMarker(marker.n, event)
              }}
              onPointerUp={() => {
                dragRef.current = null
              }}
            >
              {marker.n}
            </button>
          ))}
          </div>
        </div>
        <div className="capture-marker-list">
          {session.markers.map((marker) => (
            <label key={marker.n} className="field">
              {marker.n}번 이름
              <input
                value={marker.name}
                onChange={(event) =>
                  onChange(session.markers.map((item) => (item.n === marker.n ? { ...item, name: event.target.value } : item)))
                }
              />
            </label>
          ))}
        </div>
        {match.ok ? (
          <p className="ok-text">설명 칸 번호 줄과 이미지 마커의 개수·순서가 같습니다.</p>
        ) : (
          <div className="capture-mismatch">
            <strong>번호-설명 불일치</strong>
            {match.issues.map((issue) => (
              <div key={issue}>{issue}</div>
            ))}
          </div>
        )}
        <div className="row">
          <button type="button" onClick={removeSelected} disabled={selected == null || busy}>선택 마커 삭제</button>
          <button type="button" onClick={onCancel} disabled={busy}>취소</button>
          <button type="button" onClick={onConfirm} disabled={busy || session.markers.length === 0}>확인하고 칸에 넣기</button>
        </div>
      </div>
    </div>
  )
}

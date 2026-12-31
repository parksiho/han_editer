import type { WireframeCard, WireframeField, WireframeScreen } from './schema'
import { isStandaloneWireframeScreen } from './chrome'
import { normalizeWireframeScreen } from './normalize'

export const WIREFRAME_SVG_WIDTH = 960
export const WIREFRAME_SVG_HEIGHT = 640
export const WIREFRAME_VALUE_PLACEHOLDER = '-'
export const WIREFRAME_INPUT_HEIGHT = 36

const SIDEBAR_W = 148
const TOPBAR_H = 36
const PAD = 10
const FONT = 'Apple SD Gothic Neo, WenQuanYi Micro Hei, Noto Sans KR, Malgun Gothic, sans-serif'

export function escapeSvgText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
}

function clipToWidth(text: string, width: number, size = 11): string {
  const maxChars = Math.max(1, Math.floor(Math.max(8, width) / Math.max(6, size * 0.72)))
  return clip(text, maxChars)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function textEl(x: number, y: number, text: string, opts?: { size?: number; fill?: string; anchor?: string; weight?: string }): string {
  const size = opts?.size ?? 11
  const fill = opts?.fill ?? '#222'
  const anchor = opts?.anchor ?? 'start'
  const weight = opts?.weight ?? '400'
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeSvgText(text)}</text>`
}

function rect(x: number, y: number, w: number, h: number, fill: string, stroke = '#9a9a9a', sw = 1): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
}

function numberBadge(x: number, y: number, n: number): string {
  return `<circle cx="${x}" cy="${y}" r="8" fill="#111"/>${textEl(x, y + 3.5, String(n), { size: 9, fill: '#fff', anchor: 'middle', weight: '700' })}`
}

function sampleWave(seed: number, count: number, min: number, max: number): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const t = (i / Math.max(1, count - 1)) * Math.PI * 2
    const value = 0.5 + 0.28 * Math.sin(t * (1.2 + (seed % 3) * 0.3) + seed) + 0.12 * Math.sin(t * 3.1 + seed * 0.7)
    out.push(min + (max - min) * Math.min(1, Math.max(0, value)))
  }
  return out
}

function polyline(points: Array<{ x: number; y: number }>, stroke: string, dash?: string): string {
  const d = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')
  const dashAttr = dash ? ` stroke-dasharray="${dash}"` : ''
  return `<polyline points="${d}" fill="none" stroke="${stroke}" stroke-width="1.4"${dashAttr}/>`
}

function drawLineChart(card: WireframeCard, x: number, y: number, w: number, h: number, seed: number): string {
  const legend = card.legend ?? ['계열']
  const plotX = x + 8
  const plotY = y + 28
  const plotW = w - 16
  const plotH = h - 50
  const parts = [rect(plotX, plotY, plotW, plotH, '#f7f7f7', '#c8c8c8')]
  legend.forEach((name, index) => {
    const values = sampleWave(seed + index * 3, 12, plotY + 6, plotY + plotH - 6)
    const points = values.map((vy, i) => ({
      x: plotX + (plotW * i) / Math.max(1, values.length - 1),
      y: vy
    }))
    parts.push(polyline(points, index === 0 ? '#333' : '#777', index === 0 ? undefined : '4 3'))
    const lx = x + 10 + index * 78
    parts.push(`<line x1="${lx}" y1="${y + h - 12}" x2="${lx + 16}" y2="${y + h - 12}" stroke="${index === 0 ? '#333' : '#777'}" stroke-width="1.4"${index === 0 ? '' : ' stroke-dasharray="4 3"'}/>`)
    parts.push(textEl(lx + 20, y + h - 8, clip(name, 8), { size: 9, fill: '#444' }))
  })
  if (card.unit) parts.push(textEl(x + w - 8, y + 18, card.unit, { size: 9, fill: '#555', anchor: 'end' }))
  return parts.join('')
}

function drawBarChart(card: WireframeCard, x: number, y: number, w: number, h: number, seed: number): string {
  const plotX = x + 10
  const plotY = y + 28
  const plotW = w - 20
  const plotH = h - 40
  const bars = 10
  const gap = 4
  const barW = Math.max(4, (plotW - gap * (bars + 1)) / bars)
  const values = sampleWave(seed, bars, 0.25, 0.9)
  const parts = [rect(plotX, plotY, plotW, plotH, '#f7f7f7', '#c8c8c8')]
  values.forEach((ratio, index) => {
    const bh = plotH * ratio
    const bx = plotX + gap + index * (barW + gap)
    const by = plotY + plotH - bh
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${index % 2 === 0 ? '#6b6b6b' : '#9a9a9a'}"/>`)
  })
  if (card.unit) parts.push(textEl(x + w - 8, y + 18, card.unit, { size: 9, fill: '#555', anchor: 'end' }))
  return parts.join('')
}

function drawSpark(card: WireframeCard, x: number, y: number, w: number, h: number, seed: number): string {
  const plotX = x + 8
  const plotY = y + 36
  const plotW = w - 16
  const plotH = Math.max(18, h - 48)
  const values = sampleWave(seed, 10, plotY + 2, plotY + plotH - 2)
  const points = values.map((vy, i) => ({
    x: plotX + (plotW * i) / Math.max(1, values.length - 1),
    y: vy
  }))
  return [
    textEl(x + w / 2, y + 30, WIREFRAME_VALUE_PLACEHOLDER, { size: 12, anchor: 'middle', weight: '700' }),
    polyline(points, '#444'),
    card.unit ? textEl(x + w - 8, y + 18, card.unit, { size: 9, fill: '#555', anchor: 'end' }) : ''
  ].join('')
}

function drawKpi(card: WireframeCard, x: number, y: number, w: number, h: number): string {
  const unit = card.unit ? ` ${card.unit}` : ''
  return [
    textEl(x + w / 2, y + h * 0.52, `${WIREFRAME_VALUE_PLACEHOLDER}${unit}`, { size: 16, anchor: 'middle', weight: '700' }),
    card.compare ? textEl(x + w / 2, y + h * 0.74, clip(card.compare, 16), { size: 9, fill: '#555', anchor: 'middle' }) : ''
  ].join('')
}

function drawTable(card: WireframeCard, x: number, y: number, w: number, h: number): string {
  const headers = card.headers ?? ['항목']
  const rows = card.rows ?? [['항목']]
  const tableX = x + 6
  const tableY = y + 26
  const tableW = w - 12
  const tableH = h - 32
  const rowH = Math.min(24, Math.max(12, tableH / (rows.length + 1)))
  const colW = tableW / headers.length
  const parts = [rect(tableX, tableY, tableW, Math.min(tableH, rowH * (rows.length + 1)), '#fff', '#bdbdbd')]
  headers.forEach((header, index) => {
    const cx = tableX + index * colW
    parts.push(rect(cx, tableY, colW, rowH, '#ececec', '#bdbdbd'))
    parts.push(textEl(cx + colW / 2, tableY + rowH * 0.68, clip(header, 8), { size: 8, anchor: 'middle', weight: '700' }))
  })
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      const cx = tableX + c * colW
      const cy = tableY + (r + 1) * rowH
      parts.push(rect(cx, cy, colW, rowH, r % 2 === 0 ? '#fff' : '#f6f6f6', '#d0d0d0'))
      const isStatus = c === row.length - 1
      const isLabel = c === 0
      const shown = isLabel || isStatus ? cell : WIREFRAME_VALUE_PLACEHOLDER
      parts.push(textEl(cx + colW / 2, cy + rowH * 0.68, clip(shown, 8), { size: 8, anchor: 'middle' }))
    })
  })
  return parts.join('')
}

function drawProgress(card: WireframeCard, x: number, y: number, w: number, h: number, seed: number): string {
  const items = card.items ?? ['항목']
  const parts: string[] = []
  if (card.unit) parts.push(textEl(x + w - 8, y + 18, card.unit, { size: 9, fill: '#555', anchor: 'end' }))
  const top = y + 28
  const rowH = Math.max(16, (h - 36) / items.length)
  items.forEach((item, index) => {
    const iy = top + index * rowH
    parts.push(textEl(x + 8, iy + 11, clip(item, 8), { size: 9 }))
    const barX = x + 62
    const barW = w - 110
    parts.push(rect(barX, iy + 3, barW, 10, '#ececec', '#c0c0c0'))
    const fill = 0.25 + ((seed + index * 17) % 50) / 100
    parts.push(`<rect x="${barX}" y="${iy + 3}" width="${(barW * fill).toFixed(1)}" height="10" fill="#6e6e6e"/>`)
    parts.push(textEl(x + w - 8, iy + 12, WIREFRAME_VALUE_PLACEHOLDER, { size: 9, anchor: 'end' }))
  })
  return parts.join('')
}

function fieldFromCard(card: WireframeCard): WireframeField {
  return { type: card.type as WireframeField['type'], n: card.n, label: card.title, items: card.items }
}

function drawField(field: WireframeField, x: number, y: number, w: number, fullButton = false): { svg: string; height: number } {
  const parts: string[] = []
  const safeW = Math.max(24, w)
  const badge = field.n != null
  const labelX = badge ? x + 22 : x
  const labelW = Math.max(12, safeW - (badge ? 22 : 0))
  if (badge) parts.push(numberBadge(x + 8, y + 8, field.n!))
  if (field.type !== 'button' && field.type !== 'checkbox' && field.type !== 'link') {
    parts.push(textEl(labelX, y + 12, clipToWidth(field.label, labelW, 11), { size: 11, weight: '700' }))
  }
  if (field.type === 'input' || field.type === 'select') {
    const boxY = y + 18
    parts.push(rect(x, boxY, safeW, WIREFRAME_INPUT_HEIGHT, '#f7f7f7', '#9a9a9a'))
    const shown = field.type === 'select' ? (field.items?.[0] ?? WIREFRAME_VALUE_PLACEHOLDER) : WIREFRAME_VALUE_PLACEHOLDER
    parts.push(textEl(x + 8, boxY + 23, clipToWidth(shown, safeW - 24, 11), { size: 11, fill: '#666' }))
    if (field.type === 'select') parts.push(textEl(x + safeW - 14, boxY + 23, '▾', { size: 11, anchor: 'middle' }))
    return { svg: parts.join(''), height: 18 + WIREFRAME_INPUT_HEIGHT }
  }
  if (field.type === 'checkbox') {
    const items = field.items ?? [field.label]
    const boxX = clamp(labelX, x, x + safeW - 12)
    items.forEach((item, index) => {
      const iy = y + index * 20
      parts.push(rect(boxX, iy, 12, 12, '#fff', '#666'))
      parts.push(textEl(boxX + 18, iy + 10, clipToWidth(item, Math.max(12, x + safeW - (boxX + 18)), 10), { size: 10 }))
    })
    return { svg: parts.join(''), height: Math.max(20, items.length * 20) }
  }
  if (field.type === 'link') {
    const shown = clipToWidth(field.label, labelW, 11)
    const textY = y + (badge ? 14 : 12)
    parts.push(`<text x="${labelX}" y="${textY}" font-family="${FONT}" font-size="11" font-weight="400" fill="#333" text-anchor="start" text-decoration="underline">${escapeSvgText(shown)}</text>`)
    return { svg: parts.join(''), height: badge ? 22 : 20 }
  }
  const bh = WIREFRAME_INPUT_HEIGHT
  const bw = fullButton ? safeW : Math.min(safeW, 120)
  const bx = fullButton ? x : x + (safeW - bw) / 2
  const by = field.n != null ? y + 18 : y
  parts.push(rect(bx, by, bw, bh, '#d9d9d9', '#666'))
  parts.push(textEl(bx + bw / 2, by + 23, clipToWidth(field.label, bw - 8, 11), { size: 11, anchor: 'middle', weight: '700' }))
  return { svg: parts.join(''), height: (field.n != null ? 18 : 0) + bh }
}

function drawFormPanel(
  card: WireframeCard,
  x: number,
  y: number,
  w: number,
  opts?: { compact?: boolean; fullButton?: boolean; maxH?: number }
): string {
  const fields = card.fields ?? [fieldFromCard(card)]
  const pad = Math.min(16, Math.max(8, w * 0.06))
  const innerW = Math.max(24, w - pad * 2)
  const maxBottom = opts?.maxH != null ? y + opts.maxH - 6 : Number.POSITIVE_INFINITY
  let cursor = y + 36
  const body: string[] = []
  fields.forEach((field) => {
    const drawn = drawField(field, x + pad, cursor, innerW, Boolean(opts?.fullButton) && field.type === 'button')
    if (cursor + drawn.height > maxBottom) return
    body.push(drawn.svg)
    cursor += drawn.height + 12
  })
  const panelH = opts?.maxH != null ? Math.min(opts.maxH, cursor - y + 4) : cursor - y + 4
  return [
    rect(x, y, w, panelH, '#fff', '#8d8d8d'),
    textEl(x + w / 2, y + 22, clipToWidth(card.title, w - 16, 13), { size: 13, anchor: 'middle', weight: '700' }),
    ...body
  ].join('')
}

function formPanelHeight(card: WireframeCard): number {
  const fields = card.fields ?? [fieldFromCard(card)]
  let height = 40
  for (const field of fields) {
    if (field.type === 'input' || field.type === 'select') height += 18 + WIREFRAME_INPUT_HEIGHT + 12
    else if (field.type === 'checkbox') height += Math.max(20, (field.items ?? [field.label]).length * 20) + 12
    else if (field.type === 'link') height += (field.n != null ? 22 : 20) + 12
    else height += (field.n != null ? 18 : 0) + WIREFRAME_INPUT_HEIGHT + 12
  }
  return height
}

function drawCard(card: WireframeCard, x: number, y: number, w: number, h: number, seed: number): string {
  if (card.type === 'form' || card.type === 'panel') return drawFormPanel(card, x, y, w, { maxH: h })
  if (card.type === 'input' || card.type === 'button' || card.type === 'select' || card.type === 'checkbox' || card.type === 'link') {
    return drawFormPanel({ ...card, type: 'form', fields: [fieldFromCard(card)] }, x, y, Math.min(w, 280), { maxH: h })
  }
  const parts = [rect(x, y, w, h, '#fff', '#8d8d8d')]
  const titleX = card.n != null ? x + 24 : x + 8
  if (card.n != null) parts.push(numberBadge(x + 12, y + 13, card.n))
  parts.push(textEl(titleX, y + 17, clipToWidth(card.title, w - (titleX - x) - 8, 11), { size: 11, weight: '700' }))
  if (card.type === 'kpi') parts.push(drawKpi(card, x, y, w, h))
  else if (card.type === 'table') parts.push(drawTable(card, x, y, w, h))
  else if (card.type === 'line') parts.push(drawLineChart(card, x, y, w, h, seed))
  else if (card.type === 'bar') parts.push(drawBarChart(card, x, y, w, h, seed))
  else if (card.type === 'spark') parts.push(drawSpark(card, x, y, w, h, seed))
  else if (card.type === 'progress') parts.push(drawProgress(card, x, y, w, h, seed))
  else parts.push(drawQuery(card, x, y, w, h))
  return parts.join('')
}

const QUERY_MIN_FIELD_W = 64
const QUERY_BTN_W = 42
const QUERY_BTN_H = 18
const QUERY_GAP = 8
const QUERY_PAD = 8
const QUERY_LABEL_H = 12
const QUERY_INPUT_H = 18

function queryRowCounts(itemCount: number, firstRowW: number, otherRowW: number): number[] {
  const rows: number[] = []
  let remaining = itemCount
  let rowW = Math.max(24, firstRowW)
  while (remaining > 0) {
    let fit = 1
    while (fit < remaining) {
      const needed = (fit + 1) * QUERY_MIN_FIELD_W + fit * QUERY_GAP
      if (needed <= rowW) fit += 1
      else break
    }
    rows.push(fit)
    remaining -= fit
    rowW = Math.max(24, otherRowW)
  }
  return rows
}

function drawQuery(card: WireframeCard, x: number, y: number, w: number, h: number): string {
  const items = card.items ?? ['조건']
  const parts: string[] = []
  const innerX = x + QUERY_PAD
  const innerRight = x + w - QUERY_PAD
  const innerW = Math.max(24, innerRight - innerX)
  const btnW = Math.min(QUERY_BTN_W, innerW)
  const top = y + 26
  const bottom = y + h - 4
  const firstRowW = Math.max(24, innerW - btnW - QUERY_GAP)
  const rowCounts = queryRowCounts(items.length, firstRowW, innerW)
  const availableH = Math.max(QUERY_LABEL_H + 12, bottom - top)
  const rowH = Math.max(QUERY_LABEL_H + 12, Math.min(QUERY_LABEL_H + QUERY_INPUT_H + 6, availableH / Math.max(1, rowCounts.length)))
  const inputH = Math.max(12, Math.min(QUERY_INPUT_H, rowH - QUERY_LABEL_H - 2))

  let itemIndex = 0
  rowCounts.forEach((count, row) => {
    const rowTop = top + row * rowH
    if (rowTop + QUERY_LABEL_H > bottom) return
    const rowW = row === 0 ? firstRowW : innerW
    const fieldW = Math.max(16, (rowW - QUERY_GAP * Math.max(0, count - 1)) / count)
    for (let i = 0; i < count; i++) {
      const item = items[itemIndex++]
      const ix = innerX + i * (fieldW + QUERY_GAP)
      const boxW = Math.min(fieldW, innerRight - ix)
      if (boxW <= 0) continue
      parts.push(textEl(ix, rowTop + 10, clipToWidth(item, boxW, 9), { size: 9 }))
      const boxY = rowTop + QUERY_LABEL_H
      if (boxY + inputH <= bottom + 0.5) {
        parts.push(rect(ix, boxY, boxW, inputH, '#f7f7f7', '#9a9a9a'))
        parts.push(textEl(ix + 6, boxY + inputH * 0.72, WIREFRAME_VALUE_PLACEHOLDER, { size: 10, fill: '#666' }))
      }
    }
  })

  const btnX = clamp(innerRight - btnW, x + QUERY_PAD, innerRight - btnW)
  const btnY = clamp(top + QUERY_LABEL_H, y + 4, Math.max(y + 4, bottom - QUERY_BTN_H))
  parts.push(rect(btnX, btnY, btnW, Math.min(QUERY_BTN_H, Math.max(12, bottom - btnY)), '#d9d9d9', '#666'))
  parts.push(textEl(btnX + btnW / 2, btnY + 13, '조회', { size: 10, anchor: 'middle', weight: '700' }))
  return parts.join('')
}

export interface WireframeCardBox {
  x: number
  y: number
  w: number
  h: number
}

function queryCardHeight(card: WireframeCard, w: number): number {
  const items = card.items ?? ['조건']
  const innerW = Math.max(24, w - QUERY_PAD * 2)
  const firstRowW = Math.max(24, innerW - Math.min(QUERY_BTN_W, innerW) - QUERY_GAP)
  const rows = queryRowCounts(items.length, firstRowW, innerW).length
  const rowH = QUERY_LABEL_H + QUERY_INPUT_H + 6
  return 26 + rows * rowH + 8
}

function overlapsX(a: WireframeCardBox, b: WireframeCardBox): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x
}

function fitQueryCards(screen: WireframeScreen, boxes: WireframeCardBox[], gridBottom: number): WireframeCardBox[] {
  const next = boxes.map((box) => ({ ...box }))
  const queryIndexes = screen.cards.flatMap((card, index) => (card.type === 'query' ? [index] : []))
  if (queryIndexes.length === 0) return next

  for (const index of queryIndexes) {
    const contentH = queryCardHeight(screen.cards[index], next[index].w)
    if (next[index].h > contentH) next[index].h = contentH
  }

  const involved = new Set<number>()
  for (const queryIndex of queryIndexes) {
    involved.add(queryIndex)
    next.forEach((box, index) => {
      if (index !== queryIndex && overlapsX(box, next[queryIndex])) involved.add(index)
    })
  }

  const order = [...involved].sort((a, b) => next[a].y - next[b].y || next[a].x - next[b].x)
  const sideBySide = order.some((index, i) => order.slice(i + 1).some((other) => next[index].y < next[other].y + next[other].h && next[other].y < next[index].y + next[index].h))
  if (!sideBySide) {
    let cursor = Math.min(...order.map((index) => next[index].y))
    for (const index of order) {
      next[index].y = cursor
      cursor = next[index].y + next[index].h + 6
    }
    const last = order[order.length - 1]
    if (next[last].y + next[last].h < gridBottom) {
      next[last].h = Math.max(next[last].h, gridBottom - next[last].y)
    }
  }
  return next
}

export function layoutWireframeCards(screen: WireframeScreen, size?: { width?: number; height?: number }): WireframeCardBox[] {
  const view = normalizeWireframeScreen(screen)
  const width = size?.width ?? WIREFRAME_SVG_WIDTH
  const height = size?.height ?? WIREFRAME_SVG_HEIGHT
  const standaloneLogin = !view.sidebar && !view.topBar && isStandaloneWireframeScreen(view) && view.cards.length === 1 && (view.cards[0].type === 'form' || view.cards[0].type === 'panel')
  if (standaloneLogin) {
    const boxW = 280
    const boxH = formPanelHeight(view.cards[0])
    return [{ x: (width - boxW) / 2, y: (height - boxH) / 2, w: boxW, h: boxH }]
  }
  const hasSidebar = Boolean(view.sidebar)
  const hasTopBar = Boolean(view.topBar)
  const contentX = hasSidebar ? SIDEBAR_W : 0
  const contentW = width - contentX
  const topH = hasTopBar ? TOPBAR_H : 0
  const gridX = contentX + PAD
  const gridY = topH + 28
  const gridW = contentW - PAD * 2
  const gridH = height - gridY - PAD
  const cellW = gridW / view.grid.cols
  const cellH = gridH / view.grid.rows
  const gap = 6
  const boxes = view.cards.map((card) => {
    const x = gridX + card.col * cellW + gap / 2
    const y = gridY + card.row * cellH + gap / 2
    const w = card.colSpan * cellW - gap
    const h = card.rowSpan * cellH - gap
    if (card.type === 'input' || card.type === 'button' || card.type === 'select' || card.type === 'checkbox' || card.type === 'link') {
      return { x, y, w: Math.min(w, 280), h }
    }
    return { x, y, w, h }
  })
  return fitQueryCards(view, boxes, gridY + gridH)
}

export function renderWireframeSvg(screen: WireframeScreen, size?: { width?: number; height?: number }): string {
  const view = normalizeWireframeScreen(screen)
  const width = size?.width ?? WIREFRAME_SVG_WIDTH
  const height = size?.height ?? WIREFRAME_SVG_HEIGHT
  const hasSidebar = Boolean(view.sidebar)
  const hasTopBar = Boolean(view.topBar)
  const contentX = hasSidebar ? SIDEBAR_W : 0
  const contentW = width - contentX
  const topH = hasTopBar ? TOPBAR_H : 0

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    rect(0, 0, width, height, '#f3f3f3', '#f3f3f3', 0)
  ]

  if (view.sidebar) {
    parts.push(rect(0, 0, SIDEBAR_W, height, '#e6e6e6', '#cfcfcf'))
    parts.push(rect(8, 10, 28, 28, '#bdbdbd', '#8a8a8a'))
    parts.push(textEl(42, 28, clip(view.sidebar.logo, 10), { size: 11, weight: '700' }))
    parts.push(textEl(12, 56, clip(view.sidebar.userName, 12), { size: 10, fill: '#444' }))
    view.sidebar.items.forEach((item, index) => {
      const iy = 70 + index * 26
      const selected = index === view.sidebar!.selected
      parts.push(rect(8, iy, SIDEBAR_W - 16, 22, selected ? '#cfcfcf' : '#e6e6e6', selected ? '#666' : '#e6e6e6'))
      if (selected) parts.push(`<rect x="8" y="${iy}" width="4" height="22" fill="#222"/>`)
      parts.push(textEl(18, iy + 15, clip(item, 12), { size: 10, weight: selected ? '700' : '400' }))
    })
  }

  if (view.topBar) {
    parts.push(rect(contentX, 0, contentW, TOPBAR_H, '#fafafa', '#d0d0d0'))
    const chips: string[] = []
    if (view.topBar.temperature) chips.push('온도 -')
    if (view.topBar.humidity) chips.push('습도 -')
    if (view.topBar.time) chips.push('시간 --:--')
    chips.forEach((chip, index) => {
      parts.push(textEl(contentX + 12 + index * 78, 23, chip, { size: 10, fill: '#444' }))
    })
    const alarmX = width - 78
    parts.push(rect(alarmX, 8, 66, 20, '#ddd', '#888'))
    parts.push(textEl(alarmX + 33, 22, clip(view.topBar.alarm, 8), { size: 10, anchor: 'middle' }))
  }

  const standaloneLogin = !view.sidebar && !view.topBar && isStandaloneWireframeScreen(view) && view.cards.length === 1 && (view.cards[0].type === 'form' || view.cards[0].type === 'panel')
  if (standaloneLogin) {
    parts[1] = rect(0, 0, width, height, '#4a4a4a', '#4a4a4a', 0)
    const boxW = 280
    const boxH = formPanelHeight(view.cards[0])
    const boxX = (width - boxW) / 2
    const boxY = (height - boxH) / 2
    parts.push(rect(boxX + boxW / 2 - 16, boxY - 36, 32, 32, '#d0d0d0', '#888'))
    parts.push(drawFormPanel(view.cards[0], boxX, boxY, boxW, { compact: true, fullButton: true }))
  } else {
    parts.push(textEl(contentX + PAD, topH + 20, clip(view.title, 28), { size: 14, weight: '700' }))
    const boxes = layoutWireframeCards(view, size)
    view.cards.forEach((card, index) => {
      const box = boxes[index]
      parts.push(drawCard(card, box.x, box.y, box.w, box.h, index + 1))
    })
  }

  parts.push('</svg>')
  const svg = parts.join('')
  if (/<\s*script\b/i.test(svg) || /\son[a-z]+\s*=/i.test(svg)) {
    throw new Error('와이어프레임 SVG에 스크립트가 포함되어 생성을 중단했습니다.')
  }
  return svg
}

export function renderWireframePair(existing: WireframeScreen, changed: WireframeScreen): { existingSvg: string; changedSvg: string } {
  return {
    existingSvg: renderWireframeSvg(existing),
    changedSvg: renderWireframeSvg(changed)
  }
}

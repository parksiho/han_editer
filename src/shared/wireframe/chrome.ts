import type { WireframeCardType, WireframeDocument, WireframeScreen, WireframeSidebar, WireframeTopBar } from './schema'

export const WIREFRAME_BUSINESS_CARD_TYPES: WireframeCardType[] = ['kpi', 'table', 'line', 'bar', 'spark', 'progress', 'query']
export const WIREFRAME_FORM_CARD_TYPES: WireframeCardType[] = ['form', 'panel', 'input', 'button', 'select', 'checkbox', 'link']

export const DEFAULT_WIREFRAME_SIDEBAR: WireframeSidebar = {
  logo: '로고',
  userName: '사용자명',
  items: ['대시보드', '에너지모니터링', '계측 및 효율', '성과모니터링', '시스템기준정보'],
  selected: 0
}

export const DEFAULT_WIREFRAME_TOPBAR: WireframeTopBar = {
  temperature: true,
  humidity: true,
  time: true,
  alarm: '알람 0'
}

export function isStandaloneWireframeScreen(screen: WireframeScreen): boolean {
  if (screen.cards.some((card) => WIREFRAME_BUSINESS_CARD_TYPES.includes(card.type))) return false
  const formOnly = screen.cards.length > 0 && screen.cards.every((card) => WIREFRAME_FORM_CARD_TYPES.includes(card.type))
  if (!formOnly) return false
  // Title is only an auxiliary signal after the screen is already form-only.
  return /로그인|login/i.test(screen.title) || formOnly
}

export function isBusinessWireframeScreen(screen: WireframeScreen): boolean {
  return !isStandaloneWireframeScreen(screen)
}

export function applyDefaultWireframeChromeToScreen(screen: WireframeScreen): WireframeScreen {
  if (isStandaloneWireframeScreen(screen)) return screen
  const next: WireframeScreen = { ...screen, cards: screen.cards }
  if (!next.sidebar) next.sidebar = { ...DEFAULT_WIREFRAME_SIDEBAR, items: [...DEFAULT_WIREFRAME_SIDEBAR.items] }
  if (!next.topBar) next.topBar = { ...DEFAULT_WIREFRAME_TOPBAR }
  return next
}

export function applyDefaultWireframeChrome(document: WireframeDocument): WireframeDocument {
  return {
    existing: applyDefaultWireframeChromeToScreen(document.existing),
    changed: applyDefaultWireframeChromeToScreen(document.changed)
  }
}

export function wireframeScreenHasChrome(screen: WireframeScreen): boolean {
  return Boolean(screen.sidebar && screen.topBar)
}

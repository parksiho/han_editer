import type { WireframeCard, WireframeDocument, WireframeScreen } from './schema'

export const WIREFRAME_QUERY_BUTTON_LABEL = '조회'

function buttonOnlyLabel(card: WireframeCard): string | null {
  if (card.type === 'button') return card.title
  if ((card.type === 'form' || card.type === 'panel') && card.fields?.length === 1 && card.fields[0].type === 'button') {
    return card.fields[0].label
  }
  return null
}

export function screenHasDuplicateQueryButton(screen: WireframeScreen): boolean {
  if (!screen.cards.some((card) => card.type === 'query')) return false
  return screen.cards.some((card) => buttonOnlyLabel(card) === WIREFRAME_QUERY_BUTTON_LABEL)
}

function renumberWireframeScreen(screen: WireframeScreen): WireframeScreen {
  let next = 1
  const cards = screen.cards.map((card) => {
    const copy: WireframeCard = { ...card }
    if (copy.n != null) copy.n = next++
    if (copy.fields) {
      copy.fields = copy.fields.map((field) => (field.n != null ? { ...field, n: next++ } : { ...field }))
    }
    return copy
  })
  return { ...screen, cards }
}

export function normalizeWireframeScreen(screen: WireframeScreen): WireframeScreen {
  const hasQuery = screen.cards.some((card) => card.type === 'query')
  const cards = screen.cards
    .filter((card) => !(hasQuery && buttonOnlyLabel(card) === WIREFRAME_QUERY_BUTTON_LABEL))
    .map((card) => (card.type === 'query' && card.rowSpan > 1 ? { ...card, rowSpan: 1 } : card))
  return renumberWireframeScreen({ ...screen, cards })
}

export function normalizeWireframeDocument(document: WireframeDocument): WireframeDocument {
  return {
    existing: normalizeWireframeScreen(document.existing),
    changed: normalizeWireframeScreen(document.changed)
  }
}

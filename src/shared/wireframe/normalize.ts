import type { WireframeCard, WireframeDocument, WireframeField, WireframeScreen } from './schema'

export const WIREFRAME_QUERY_BUTTON_LABEL = '조회'

const QUERY_ITEM_DROP = /^(조회|검색|search)$/i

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

export function queryItemsContainSearchAction(screen: WireframeScreen): boolean {
  return screen.cards.some((card) => card.type === 'query' && (card.items ?? []).some((item) => QUERY_ITEM_DROP.test(item.trim())))
}

function stripQueryActionItems(card: WireframeCard): WireframeCard {
  if (card.type !== 'query' || !card.items) return card
  const items = card.items.filter((item) => !QUERY_ITEM_DROP.test(item.trim()))
  return { ...card, items: items.length > 0 ? items : ['조건'] }
}

interface NumberedSlot {
  n: number
  set: (n: number) => void
}

function numberedSlots(cards: WireframeCard[]): NumberedSlot[] {
  const slots: NumberedSlot[] = []
  for (const card of cards) {
    if (card.n != null) {
      slots.push({
        n: card.n,
        set: (n) => {
          card.n = n
        }
      })
    }
    for (const field of card.fields ?? []) {
      if (field.n != null) {
        slots.push({
          n: field.n,
          set: (n) => {
            field.n = n
          }
        })
      }
    }
  }
  return slots
}

function closeNumberGaps(cards: WireframeCard[]): void {
  const slots = numberedSlots(cards).sort((a, b) => a.n - b.n)
  slots.forEach((slot, index) => slot.set(index + 1))
}

function fillMissingChangedNumbers(cards: WireframeCard[]): void {
  const used = new Set<number>()
  for (const card of cards) {
    if (card.n != null) used.add(card.n)
    for (const field of card.fields ?? []) {
      if (field.n != null) used.add(field.n)
    }
  }
  let next = 1
  const take = () => {
    while (used.has(next)) next += 1
    const n = next
    used.add(n)
    next += 1
    return n
  }
  for (const card of cards) {
    const fieldsHaveNumbers = (card.fields ?? []).some((field) => field.n != null)
    if (card.n == null && !fieldsHaveNumbers) card.n = take()
  }
}

function cloneCards(cards: WireframeCard[]): WireframeCard[] {
  return cards.map((card) => ({
    ...card,
    items: card.items ? [...card.items] : undefined,
    fields: card.fields?.map((field: WireframeField) => ({ ...field, items: field.items ? [...field.items] : undefined }))
  }))
}

export function normalizeWireframeScreen(screen: WireframeScreen, options?: { fillMissingNumbers?: boolean }): WireframeScreen {
  const hasQuery = screen.cards.some((card) => card.type === 'query')
  const kept = screen.cards.filter((card) => !(hasQuery && buttonOnlyLabel(card) === WIREFRAME_QUERY_BUTTON_LABEL))
  const removed = kept.length !== screen.cards.length
  const cards = cloneCards(kept).map((card) => {
    const next = stripQueryActionItems(card)
    return next.type === 'query' && next.rowSpan > 1 ? { ...next, rowSpan: 1 } : next
  })
  if (removed) closeNumberGaps(cards)
  if (options?.fillMissingNumbers) fillMissingChangedNumbers(cards)
  return { ...screen, cards }
}

export function normalizeWireframeDocument(document: WireframeDocument): WireframeDocument {
  return {
    existing: normalizeWireframeScreen(document.existing),
    changed: normalizeWireframeScreen(document.changed, { fillMissingNumbers: true })
  }
}

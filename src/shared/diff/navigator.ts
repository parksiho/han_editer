import type { DocumentChange } from '../types'

export interface DiffCursor {
  index: number
  total: number
  current: DocumentChange | null
  label: string
}

export class DiffNavigator {
  changes: DocumentChange[]
  index: number

  constructor(changes: DocumentChange[] = []) {
    this.changes = changes
    this.index = changes.length > 0 ? 0 : -1
  }

  setChanges(changes: DocumentChange[]): void {
    this.changes = changes
    this.index = changes.length > 0 ? 0 : -1
  }

  get total(): number {
    return this.changes.length
  }

  current(): DocumentChange | null {
    if (this.index < 0 || this.index >= this.changes.length) return null
    return this.changes[this.index]
  }

  next(): DocumentChange | null {
    if (this.changes.length === 0) return null
    this.index = (this.index + 1) % this.changes.length
    return this.current()
  }

  prev(): DocumentChange | null {
    if (this.changes.length === 0) return null
    this.index = (this.index - 1 + this.changes.length) % this.changes.length
    return this.current()
  }

  snapshot(): DiffCursor {
    const current = this.current()
    return {
      index: this.index,
      total: this.changes.length,
      current,
      label: this.changes.length === 0 ? '0 / 0' : `${this.index + 1} / ${this.changes.length}`
    }
  }
}

export function highlightColor(kind: DocumentChange['kind']): string {
  if (kind === 'added') return 'rgba(46, 160, 67, 0.28)'
  if (kind === 'deleted') return 'rgba(207, 34, 46, 0.28)'
  return 'rgba(191, 135, 0, 0.30)'
}

export function findTextPage(svgPages: string[], text: string): number {
  const needle = text.trim()
  if (!needle) return 0
  const idx = svgPages.findIndex((svg) => svg.includes(needle))
  return idx >= 0 ? idx : 0
}

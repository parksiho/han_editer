import type { Element as XmlElement, Node as XmlNode } from '@xmldom/xmldom'
import { childElements, directRuns, isElement, localName, sanitizeXmlText } from './xml'

export const DIRECT_EDIT_NBSPACE = '\u00A0'
export const DIRECT_EDIT_FWSPACE = '\u3000'
export const DEFAULT_TAB_ATTRS = { width: '4000', leader: '0', type: '1' } as const

const RUN_CONTROLS = new Set([
  'secPr',
  'ctrl',
  'tbl',
  'pic',
  'ole',
  'equation',
  'chart',
  'container',
  'rect',
  'ellipse',
  'line',
  'arc',
  'polygon',
  'curve',
  'connectLine',
  'textart',
  'btn',
  'checkBtn',
  'radioBtn',
  'comboBox',
  'edit',
  'listBox',
  'scrollBar'
])

type AtomKind = 'text' | 'tab' | 'break' | 'nbsp' | 'fwspace'

interface Atom {
  kind: AtomKind
  text: string
  run: XmlElement
  node: XmlNode
  tabAttrs?: Record<string, string>
}

export interface DirectEditTextResult {
  ok: true
  text: string
}

export interface DirectEditTextError {
  ok: false
  reason: string
}

function isBreakName(name: string): boolean {
  return name === 'lineBreak' || name === 'linebreak'
}

function tabAttrsOf(el: XmlElement): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes.item(i)
    if (attr) out[attr.name] = attr.value
  }
  return out
}

function atomText(kind: AtomKind, text = ''): string {
  if (kind === 'tab') return '\t'
  if (kind === 'break') return '\n'
  if (kind === 'nbsp') return DIRECT_EDIT_NBSPACE
  if (kind === 'fwspace') return DIRECT_EDIT_FWSPACE
  return text
}

function collectTextNodeAtoms(run: XmlElement, t: XmlElement, atoms: Atom[]): string | null {
  for (let i = 0; i < t.childNodes.length; i++) {
    const child = t.childNodes.item(i)
    if (!child) continue
    if (child.nodeType === 3) {
      const text = child.nodeValue ?? ''
      if (text) atoms.push({ kind: 'text', text, run, node: child })
      continue
    }
    if (!isElement(child)) continue
    const name = localName(child)
    if (name === 'tab') {
      atoms.push({ kind: 'tab', text: '\t', run, node: child, tabAttrs: tabAttrsOf(child) })
      continue
    }
    if (isBreakName(name)) {
      atoms.push({ kind: 'break', text: '\n', run, node: child })
      continue
    }
    if (name === 'nbSpace') {
      atoms.push({ kind: 'nbsp', text: DIRECT_EDIT_NBSPACE, run, node: child })
      continue
    }
    if (name === 'fwSpace') {
      atoms.push({ kind: 'fwspace', text: DIRECT_EDIT_FWSPACE, run, node: child })
      continue
    }
    return `hp:t 안의 ${name} 요소를 보존할 수 없습니다.`
  }
  return null
}

export function collectDirectEditAtoms(para: XmlElement): { ok: true; atoms: Atom[]; text: string } | DirectEditTextError {
  const atoms: Atom[] = []
  for (const run of directRuns(para)) {
    for (let i = 0; i < run.childNodes.length; i++) {
      const child = run.childNodes.item(i)
      if (!child) continue
      if (child.nodeType === 3) {
        const text = child.nodeValue ?? ''
        if (text.trim()) return { ok: false, reason: 'run 바로 아래 텍스트를 보존할 수 없습니다.' }
        continue
      }
      if (!isElement(child)) continue
      const name = localName(child)
      if (name === 't') {
        const error = collectTextNodeAtoms(run, child, atoms)
        if (error) return { ok: false, reason: error }
        continue
      }
      if (name === 'tab') {
        atoms.push({ kind: 'tab', text: '\t', run, node: child, tabAttrs: tabAttrsOf(child) })
        continue
      }
      if (isBreakName(name)) {
        atoms.push({ kind: 'break', text: '\n', run, node: child })
        continue
      }
      if (RUN_CONTROLS.has(name) || name === 'linesegarray') continue
      return { ok: false, reason: `문단의 ${name} 요소를 보존할 수 없습니다.` }
    }
  }
  return { ok: true, atoms, text: atoms.map((atom) => atom.text).join('') }
}

export function readDirectEditParagraph(para: XmlElement): DirectEditTextResult | DirectEditTextError {
  const collected = collectDirectEditAtoms(para)
  if (!collected.ok) return collected
  return { ok: true, text: collected.text }
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length)
  let i = 0
  while (i < max && a[i] === b[i]) i += 1
  return i
}

function commonSuffixLength(a: string, b: string, prefix: number): number {
  const max = Math.min(a.length, b.length) - prefix
  let i = 0
  while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i += 1
  return i
}

function createTab(doc: XmlElement['ownerDocument'], attrs?: Record<string, string>): XmlElement {
  const tab = doc!.createElement('hp:tab')
  const source = attrs && Object.keys(attrs).length > 0 ? attrs : DEFAULT_TAB_ATTRS
  for (const [name, value] of Object.entries(source)) tab.setAttribute(name, value)
  return tab
}

function ensureTextHost(run: XmlElement): XmlElement {
  const existing = childElements(run, 't')[0]
  if (existing) return existing
  const t = run.ownerDocument!.createElement('hp:t')
  const firstControl = childElements(run).find((el) => RUN_CONTROLS.has(localName(el)))
  if (firstControl) run.insertBefore(t, firstControl)
  else run.appendChild(t)
  return t
}

function appendAtomNode(run: XmlElement, atom: { kind: AtomKind; text: string; tabAttrs?: Record<string, string> }): void {
  const doc = run.ownerDocument!
  const host = ensureTextHost(run)
  if (atom.kind === 'text') {
    host.appendChild(doc.createTextNode(atom.text))
    return
  }
  if (atom.kind === 'tab') {
    host.appendChild(createTab(doc, atom.tabAttrs))
    return
  }
  if (atom.kind === 'break') {
    host.appendChild(doc.createElement('hp:lineBreak'))
    return
  }
  if (atom.kind === 'nbsp') {
    host.appendChild(doc.createElement('hp:nbSpace'))
    return
  }
  host.appendChild(doc.createElement('hp:fwSpace'))
}

function clearRunTextFlow(run: XmlElement): void {
  const remove: XmlNode[] = []
  for (let i = 0; i < run.childNodes.length; i++) {
    const child = run.childNodes.item(i)
    if (!child) continue
    if (child.nodeType === 3) {
      remove.push(child)
      continue
    }
    if (!isElement(child)) continue
    const name = localName(child)
    if (name === 't' || name === 'tab' || isBreakName(name)) remove.push(child)
  }
  for (const node of remove) run.removeChild(node)
}

function atomsFromPlainText(text: string, run: XmlElement): Array<{ kind: AtomKind; text: string; run: XmlElement; tabAttrs?: Record<string, string> }> {
  const out: Array<{ kind: AtomKind; text: string; run: XmlElement; tabAttrs?: Record<string, string> }> = []
  let buffer = ''
  const flush = () => {
    if (!buffer) return
    out.push({ kind: 'text', text: buffer, run })
    buffer = ''
  }
  for (const ch of text) {
    if (ch === '\t') {
      flush()
      out.push({ kind: 'tab', text: '\t', run })
      continue
    }
    if (ch === '\n') {
      flush()
      out.push({ kind: 'break', text: '\n', run })
      continue
    }
    if (ch === DIRECT_EDIT_NBSPACE) {
      flush()
      out.push({ kind: 'nbsp', text: DIRECT_EDIT_NBSPACE, run })
      continue
    }
    if (ch === DIRECT_EDIT_FWSPACE) {
      flush()
      out.push({ kind: 'fwspace', text: DIRECT_EDIT_FWSPACE, run })
      continue
    }
    buffer += ch
  }
  flush()
  return out
}

function insertionRun(atoms: Atom[], prefix: number, runs: XmlElement[]): XmlElement {
  let cursor = 0
  for (const atom of atoms) {
    const next = cursor + atom.text.length
    if (prefix <= next) return atom.run
    cursor = next
  }
  return atoms[atoms.length - 1]?.run ?? runs[0]
}

export function writeDirectEditParagraph(para: XmlElement, newText: string): void {
  const collected = collectDirectEditAtoms(para)
  if (!collected.ok) throw new Error(collected.reason)
  const runs = directRuns(para)
  if (runs.length === 0) throw new Error('문단에 hp:run이 없습니다.')
  const clean = sanitizeXmlText(newText)
  const oldText = collected.text
  if (oldText === clean) return

  const prefix = commonPrefixLength(oldText, clean)
  const suffix = commonSuffixLength(oldText, clean, prefix)
  const oldMidStart = prefix
  const oldMidEnd = oldText.length - suffix
  const newMid = clean.slice(prefix, clean.length - suffix)

  const prefixAtoms: Atom[] = []
  const suffixAtoms: Atom[] = []
  let cursor = 0
  for (const atom of collected.atoms) {
    const start = cursor
    const end = cursor + atom.text.length
    cursor = end
    if (end <= oldMidStart) {
      prefixAtoms.push(atom)
      continue
    }
    if (start >= oldMidEnd) {
      suffixAtoms.push(atom)
      continue
    }
    if (atom.kind === 'text') {
      const localStart = Math.max(0, oldMidStart - start)
      const localEnd = Math.min(atom.text.length, oldMidEnd - start)
      if (localStart > 0) prefixAtoms.push({ ...atom, text: atom.text.slice(0, localStart) })
      if (localEnd < atom.text.length) suffixAtoms.push({ ...atom, text: atom.text.slice(localEnd) })
    }
  }

  const targetRun = insertionRun(collected.atoms, prefix, runs)
  const nextAtoms = [
    ...prefixAtoms.map((atom) => ({ kind: atom.kind, text: atom.text, run: atom.run, tabAttrs: atom.tabAttrs })),
    ...atomsFromPlainText(newMid, targetRun),
    ...suffixAtoms.map((atom) => ({ kind: atom.kind, text: atom.text, run: atom.run, tabAttrs: atom.tabAttrs }))
  ]

  for (const run of runs) clearRunTextFlow(run)
  if (nextAtoms.length === 0) {
    ensureTextHost(runs[0])
  } else {
    for (const atom of nextAtoms) appendAtomNode(atom.run, atom)
  }

  for (const child of childElements(para, 'linesegarray')) para.removeChild(child)
}

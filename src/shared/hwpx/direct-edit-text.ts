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

const MAX_DIFF_PRODUCT = 250_000
const MAX_DIFF_LENGTH = 4_000

interface TextHunk {
  oldStart: number
  oldEnd: number
  insert: string
}

interface CharRef {
  atom: Atom
  offset: number
}

function createInlineNode(doc: XmlElement['ownerDocument'], kind: AtomKind, text: string, tabAttrs?: Record<string, string>): XmlNode {
  if (kind === 'text') return doc!.createTextNode(text)
  if (kind === 'tab') return createTab(doc, tabAttrs)
  if (kind === 'break') return doc!.createElement('hp:lineBreak')
  if (kind === 'nbsp') return doc!.createElement('hp:nbSpace')
  return doc!.createElement('hp:fwSpace')
}

function plainPieces(text: string): Array<{ kind: AtomKind; text: string }> {
  const out: Array<{ kind: AtomKind; text: string }> = []
  let buffer = ''
  const flush = () => {
    if (!buffer) return
    out.push({ kind: 'text', text: buffer })
    buffer = ''
  }
  for (const ch of text) {
    if (ch === '\t') {
      flush()
      out.push({ kind: 'tab', text: '\t' })
      continue
    }
    if (ch === '\n') {
      flush()
      out.push({ kind: 'break', text: '\n' })
      continue
    }
    if (ch === DIRECT_EDIT_NBSPACE) {
      flush()
      out.push({ kind: 'nbsp', text: DIRECT_EDIT_NBSPACE })
      continue
    }
    if (ch === DIRECT_EDIT_FWSPACE) {
      flush()
      out.push({ kind: 'fwspace', text: DIRECT_EDIT_FWSPACE })
      continue
    }
    buffer += ch
  }
  flush()
  return out
}

function charMap(atoms: Atom[]): CharRef[] {
  const out: CharRef[] = []
  for (const atom of atoms) {
    for (let i = 0; i < atom.text.length; i++) out.push({ atom, offset: i })
  }
  return out
}

function runAtChar(map: CharRef[], index: number, runs: XmlElement[]): XmlElement {
  if (map.length === 0) return runs[0]
  if (index < 0) return map[0].atom.run
  if (index >= map.length) return map[map.length - 1].atom.run
  return map[index].atom.run
}

function insertionRunAt(map: CharRef[], index: number, runs: XmlElement[]): XmlElement {
  // Pure insertion uses the following character's run when one exists, otherwise the last text run.
  if (index < map.length) return map[index].atom.run
  return runAtChar(map, map.length - 1, runs)
}

function replacementRunAt(map: CharRef[], start: number, runs: XmlElement[]): XmlElement {
  return runAtChar(map, start, runs)
}

function prefixSuffixHunk(oldText: string, newText: string): TextHunk[] {
  const prefix = commonPrefixLength(oldText, newText)
  const suffix = commonSuffixLength(oldText, newText, prefix)
  if (prefix === oldText.length && prefix === newText.length) return []
  return [{ oldStart: prefix, oldEnd: oldText.length - suffix, insert: newText.slice(prefix, newText.length - suffix) }]
}

function diffHunks(oldText: string, newText: string): TextHunk[] {
  if (oldText === newText) return []
  if (
    oldText.length > MAX_DIFF_LENGTH ||
    newText.length > MAX_DIFF_LENGTH ||
    oldText.length * newText.length > MAX_DIFF_PRODUCT
  ) {
    return prefixSuffixHunk(oldText, newText)
  }

  const rows = oldText.length + 1
  const cols = newText.length + 1
  const dp: Uint32Array[] = Array.from({ length: rows }, () => new Uint32Array(cols))
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dp[i][j] = oldText[i - 1] === newText[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }

  const matches: Array<{ oldIndex: number; newIndex: number }> = []
  let i = oldText.length
  let j = newText.length
  while (i > 0 && j > 0) {
    if (oldText[i - 1] === newText[j - 1]) {
      matches.push({ oldIndex: i - 1, newIndex: j - 1 })
      i -= 1
      j -= 1
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i -= 1
    } else {
      j -= 1
    }
  }
  matches.reverse()

  const hunks: TextHunk[] = []
  let oldCursor = 0
  let newCursor = 0
  for (const match of matches) {
    if (match.oldIndex > oldCursor || match.newIndex > newCursor) {
      hunks.push({
        oldStart: oldCursor,
        oldEnd: match.oldIndex,
        insert: newText.slice(newCursor, match.newIndex)
      })
    }
    oldCursor = match.oldIndex + 1
    newCursor = match.newIndex + 1
  }
  if (oldCursor < oldText.length || newCursor < newText.length) {
    hunks.push({ oldStart: oldCursor, oldEnd: oldText.length, insert: newText.slice(newCursor) })
  }
  return hunks
}

function hostForAtom(atom: Atom): XmlElement {
  if (atom.node.nodeType === 3) return atom.node.parentNode as XmlElement
  const parent = atom.node.parentNode
  if (parent && isElement(parent) && localName(parent) === 't') return parent
  return atom.run
}

function lastTextHost(run: XmlElement): XmlElement | null {
  const hosts = childElements(run, 't')
  return hosts.length > 0 ? hosts[hosts.length - 1] : null
}

function ensureTrailingTextHost(run: XmlElement): XmlElement {
  const existing = lastTextHost(run)
  if (existing) return existing
  const t = run.ownerDocument!.createElement('hp:t')
  run.appendChild(t)
  return t
}

function deleteRange(map: CharRef[], start: number, end: number): void {
  for (let i = end - 1; i >= start; i--) {
    const ref = map[i]
    const atom = ref.atom
    if (atom.kind === 'text' && atom.node.nodeType === 3) {
      const value = atom.node.nodeValue ?? ''
      atom.node.nodeValue = value.slice(0, ref.offset) + value.slice(ref.offset + 1)
      atom.text = atom.node.nodeValue ?? ''
      continue
    }
    if (atom.node.parentNode) atom.node.parentNode.removeChild(atom.node)
    atom.text = ''
  }
}

function insertPiecesAt(run: XmlElement, map: CharRef[], index: number, pieces: Array<{ kind: AtomKind; text: string }>): void {
  if (pieces.length === 0) return
  const doc = run.ownerDocument!
  let host: XmlElement
  let before: XmlNode | null = null

  const at = index < map.length ? map[index] : null
  if (at && at.atom.run === run) {
    if (at.atom.kind === 'text' && at.atom.node.nodeType === 3 && at.offset > 0) {
      const value = at.atom.node.nodeValue ?? ''
      const after = doc.createTextNode(value.slice(at.offset))
      at.atom.node.nodeValue = value.slice(0, at.offset)
      at.atom.node.parentNode!.insertBefore(after, at.atom.node.nextSibling)
      host = after.parentNode as XmlElement
      before = after
    } else {
      host = hostForAtom(at.atom)
      before = at.atom.node.nodeType === 3 ? at.atom.node : at.atom.node
      if (host === run) {
        const created = doc.createElement('hp:t')
        run.insertBefore(created, at.atom.node)
        host = created
        before = null
      }
    }
  } else {
    let prev: CharRef | null = null
    for (let i = Math.min(index, map.length) - 1; i >= 0; i--) {
      if (map[i].atom.run === run) {
        prev = map[i]
        break
      }
    }
    if (prev) {
      host = hostForAtom(prev.atom)
      if (host === run) host = ensureTrailingTextHost(run)
      before = null
    } else {
      const nextInRun = map.find((ref) => ref.atom.run === run)
      if (nextInRun) {
        host = hostForAtom(nextInRun.atom)
        before = nextInRun.atom.node
        if (host === run) {
          const created = doc.createElement('hp:t')
          run.insertBefore(created, nextInRun.atom.node)
          host = created
          before = null
        }
      } else {
        host = ensureTrailingTextHost(run)
      }
    }
  }

  for (const piece of pieces) {
    const node = createInlineNode(doc, piece.kind, piece.text)
    if (before && before.parentNode === host) host.insertBefore(node, before)
    else host.appendChild(node)
  }
}

function applyHunk(para: XmlElement, hunk: TextHunk): void {
  const collected = collectDirectEditAtoms(para)
  if (!collected.ok) throw new Error(collected.reason)
  const runs = directRuns(para)
  const map = charMap(collected.atoms)
  const run =
    hunk.oldStart === hunk.oldEnd
      ? insertionRunAt(map, hunk.oldStart, runs)
      : replacementRunAt(map, hunk.oldStart, runs)
  if (hunk.oldEnd > hunk.oldStart) deleteRange(map, hunk.oldStart, hunk.oldEnd)
  const refreshed = collectDirectEditAtoms(para)
  if (!refreshed.ok) throw new Error(refreshed.reason)
  insertPiecesAt(run, charMap(refreshed.atoms), hunk.oldStart, plainPieces(hunk.insert))
}

export function writeDirectEditParagraph(para: XmlElement, newText: string): void {
  const collected = collectDirectEditAtoms(para)
  if (!collected.ok) throw new Error(collected.reason)
  const runs = directRuns(para)
  if (runs.length === 0) throw new Error('문단에 hp:run이 없습니다.')
  const clean = sanitizeXmlText(newText)
  const oldText = collected.text
  if (oldText === clean) return

  const hunks = diffHunks(oldText, clean)
  for (let i = hunks.length - 1; i >= 0; i--) applyHunk(para, hunks[i])

  for (const child of childElements(para, 'linesegarray')) para.removeChild(child)
}

export type DocumentKind = 'hwpx' | 'hwp'

export type PatchOpType =
  | 'replace_text'
  | 'update_paragraph'
  | 'fill_table_cell'
  | 'insert_paragraph'
  | 'delete_paragraph'
  | 'insert_image'

export interface ReplaceTextOp {
  type: 'replace_text'
  nodeId: string
  oldText: string
  newText: string
}

export interface UpdateParagraphOp {
  type: 'update_paragraph'
  nodeId: string
  newText: string
}

export interface FillTableCellOp {
  type: 'fill_table_cell'
  nodeId: string
  newText: string
}

export interface InsertParagraphOp {
  type: 'insert_paragraph'
  afterNodeId: string
  text: string
}

export interface DeleteParagraphOp {
  type: 'delete_paragraph'
  nodeId: string
}

export interface InsertImageOp {
  type: 'insert_image'
  targetNodeId: string
  imageDataBase64: string
  mimeType: string
  widthMm?: number
  heightMm?: number
  caption?: string
}

export type PatchOp =
  | ReplaceTextOp
  | UpdateParagraphOp
  | FillTableCellOp
  | InsertParagraphOp
  | DeleteParagraphOp
  | InsertImageOp

export interface IndexedParagraph {
  nodeId: string
  sectionPath: string
  paraId: string
  text: string
  paraPrIDRef: string
  firstCharPrIDRef: string
  inHeaderFooter: boolean
  tableNodeId?: string
  cellNodeId?: string
}

export interface IndexedCell {
  nodeId: string
  sectionPath: string
  tableNodeId: string
  rowAddr: number
  colAddr: number
  rowSpan: number
  colSpan: number
  borderFillIDRef: string
  text: string
  paragraphIds: string[]
}

export interface IndexedTable {
  nodeId: string
  sectionPath: string
  rowCnt: number
  colCnt: number
  cells: IndexedCell[]
}

export interface FormSlot {
  slotId: string
  labelNodeId: string
  targetNodeId: string
  labelText: string
  currentText: string
  headerContext: string[]
  rowAddr: number
  colAddr: number
}

export interface DocumentIndex {
  paragraphs: IndexedParagraph[]
  tables: IndexedTable[]
  cells: IndexedCell[]
  formSlots: FormSlot[]
}

export type ChangeKind = 'modified' | 'added' | 'deleted'

export interface DocumentChange {
  nodeId: string
  kind: ChangeKind
  before: string
  after: string
  pageHint?: number
}

export interface PatchPreview {
  op: PatchOp
  nodeId: string
  before: string
  after: string
}

export interface OpenDocumentResult {
  path: string
  kind: DocumentKind
  fileName: string
  bytesBase64: string
  index: DocumentIndex | null
  hwpNotice?: string
}

export type AiProviderId = 'openai' | 'anthropic' | 'xai' | 'gemini' | 'ollama'

export interface AiSettings {
  provider: AiProviderId
  openaiModel: string
  anthropicModel: string
  xaiModel: string
  geminiModel: string
  ollamaBaseUrl: string
  ollamaModel: string
}

export interface ReferenceFileMeta {
  id: string
  name: string
  ext: string
  enabled: boolean
  addedAt: string
  textPath: string
  sourcePath: string
}

export interface ReferenceImageMeta {
  id: string
  name: string
  mimeType: string
  addedAt: string
  filePath: string
  source: 'capture' | 'upload' | 'clipboard'
}

export interface ProjectMeta {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  files: ReferenceFileMeta[]
  images: ReferenceImageMeta[]
}

export interface CapturePermissionStatus {
  platform: NodeJS.Platform | string
  status: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown' | 'unsupported'
  needsPermission: boolean
  guide: string
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'ollama',
  openaiModel: 'gpt-4o-mini',
  anthropicModel: 'claude-3-5-sonnet-latest',
  xaiModel: 'grok-2-latest',
  geminiModel: 'gemini-2.0-flash',
  ollamaBaseUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.2'
}

export const HWP_VIEW_ONLY_NOTICE =
  '.hwp 바이너리 문서는 보기와 AI 상담만 지원합니다. 레이아웃을 보존한 직접 저장은 .hwpx에서만 가능합니다.'

export const SCREEN_PERMISSION_GUIDE =
  '시스템 설정 > 개인정보 보호 및 보안 > 화면 및 시스템 오디오 녹음에서 앱 권한을 허용한 뒤 앱을 재시작해 주세요.'

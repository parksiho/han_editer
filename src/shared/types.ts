export type DocumentKind = 'hwpx' | 'hwp'

export type PatchOpType =
  | 'replace_text'
  | 'update_paragraph'
  | 'fill_table_cell'
  | 'insert_paragraph'
  | 'delete_paragraph'
  | 'insert_image'
  | 'append_table_row'
  | 'drop_guides'
  | 'set_text_style'
  | 'create_table'
  | 'set_page_number'
  | 'set_alignment'
  | 'set_page_margins'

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
  preserveRuns?: boolean
}

export interface FillTableCellOp {
  type: 'fill_table_cell'
  nodeId?: string
  label?: string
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
  numberedCapture?: boolean
  wireframe?: 'existing' | 'changed'
}

export interface AppendTableRowOp {
  type: 'append_table_row'
  tableId: string
  templateRowIndex?: number
  cells: string[]
}

export interface DropGuidesOp {
  type: 'drop_guides'
  nodeIds?: string[]
  mode?: 'auto' | 'explicit'
}

export interface SetTextStyleOp {
  type: 'set_text_style'
  nodeId: string
  fontName?: string
  fontSizePt?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  textColor?: string
}

export interface CreateTableOp {
  type: 'create_table'
  targetNodeId: string
  anchorNodeId?: string
  position?: 'before' | 'after'
  rows: number
  cols: number
  headers?: string[]
  cells?: string[][]
}

export type PageNumberPos =
  | 'BOTTOM_CENTER'
  | 'BOTTOM_RIGHT'
  | 'BOTTOM_LEFT'
  | 'TOP_CENTER'
  | 'TOP_RIGHT'
  | 'TOP_LEFT'

export type Alignment = 'LEFT' | 'CENTER' | 'RIGHT'

export interface SetPageNumberOp {
  type: 'set_page_number'
  sectionIndex?: number
  enabled?: boolean
  pos?: PageNumberPos
  formatType?: string
  sideChar?: string
}

export interface SetAlignmentOp {
  type: 'set_alignment'
  nodeId: string
  alignment: Alignment
}

export interface SetPageMarginsOp {
  type: 'set_page_margins'
  sectionIndex?: number
  topMm?: number
  bottomMm?: number
  leftMm?: number
  rightMm?: number
  headerMm?: number
  footerMm?: number
}

export type PatchOp =
  | ReplaceTextOp
  | UpdateParagraphOp
  | FillTableCellOp
  | InsertParagraphOp
  | DeleteParagraphOp
  | InsertImageOp
  | AppendTableRowOp
  | DropGuidesOp
  | SetTextStyleOp
  | CreateTableOp
  | SetPageNumberOp
  | SetAlignmentOp
  | SetPageMarginsOp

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

export type AiProviderId = 'openai' | 'anthropic' | 'xai' | 'gemini' | 'ollama' | 'openai-compat' | 'chatgpt' | 'openrouter'

export type OllamaInputLimit = 'auto' | 32768 | 65536 | 131072

export interface AiSettings {
  provider: AiProviderId
  openaiModel: string
  anthropicModel: string
  xaiModel: string
  geminiModel: string
  ollamaBaseUrl: string
  ollamaModel: string
  ollamaInputLimit: OllamaInputLimit
  customBaseUrl: string
  customModel: string
  chatgptModel: string
  openrouterModel: string
}

export interface ChatGptPublicAccount {
  clientId: string
  email?: string
  name?: string
  label: string
  planUsageEnabled: boolean
  signedIn: boolean
}

export interface ChatGptPublicStatus {
  signedIn: boolean
  planUsageEnabled: boolean
  encryptionAvailable: boolean
  welcomeSeen: boolean
  accountLabel: string
  email?: string
  name?: string
  accounts: ChatGptPublicAccount[]
}

export interface OpenRouterPublicStatus {
  connected: boolean
  encryptionAvailable: boolean
}

export interface HwpxStructuredSection {
  heading: string
  paragraphs: string[]
}

export interface HwpxStructuredTable {
  tableId: string
  headers: string[]
  rows: string[][]
  keyValues: Array<{ key: string; value: string }>
}

export interface HwpxBinDataImageMeta {
  path: string
  fileName: string
  ext: string
  mimeType: string
  byteSize: number
  sha256: string
}

export interface HwpxStructuredExtract {
  fileName?: string
  sections: HwpxStructuredSection[]
  tables: HwpxStructuredTable[]
  images: HwpxBinDataImageMeta[]
  plainText: string
}

export interface PromptTemplate {
  id: string
  name: string
  body: string
  builtin?: boolean
  createdAt: string
  updatedAt: string
}

export interface ReferenceFileMeta {
  id: string
  name: string
  ext: string
  enabled: boolean
  addedAt: string
  textPath: string
  sourcePath: string
  structuredPath?: string
  extractedImageIds?: string[]
}

export interface ReferenceImageMeta {
  id: string
  name: string
  mimeType: string
  addedAt: string
  filePath: string
  source: 'capture' | 'upload' | 'clipboard' | 'hwpx-bindata'
  byteSize?: number
  sourceFileId?: string
  originalPath?: string
  sha256?: string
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
  ollamaModel: 'llama3.2',
  ollamaInputLimit: 'auto',
  customBaseUrl: '',
  customModel: '',
  chatgptModel: '',
  openrouterModel: ''
}

export const HWP_VIEW_ONLY_NOTICE =
  '.hwp 바이너리 문서는 보기와 AI 상담만 지원합니다. 레이아웃을 보존한 직접 저장은 .hwpx에서만 가능합니다.'

export const HWP_SAVE_DISABLED_NOTICE =
  '.hwp 문서는 보기 전용이라 .hwpx로 저장할 수 없습니다. 다른 이름으로 저장과 새 판 저장을 사용할 수 없습니다.'

export const SCREEN_PERMISSION_GUIDE =
  '시스템 설정 > 개인정보 보호 및 보안 > 화면 및 시스템 오디오 녹음에서 앱 권한을 허용한 뒤 앱을 재시작해 주세요.'

export const FILE_LOCK_SAVE_ERROR =
  '파일이 한컴오피스 한/글 등 다른 프로그램에서 열려 있어 저장할 수 없습니다. 다른 프로그램에서 파일을 닫은 뒤 다시 저장해 주세요.'

export const BUILTIN_PROMPT_PRESET_IDS = {
  default: 'builtin-default',
  koreanBullet: 'builtin-korean-bullet',
  migratePrior: 'builtin-migrate-prior'
} as const

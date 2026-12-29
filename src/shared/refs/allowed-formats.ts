export const REFERENCE_FILE_EXTENSIONS = [
  'txt',
  'md',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'hwp',
  'hwpx',
  'json',
  'csv'
] as const

export type ReferenceFileExtension = (typeof REFERENCE_FILE_EXTENSIONS)[number]

export const REFERENCE_FILE_DIALOG_FILTERS = [
  { name: '참고 문서', extensions: [...REFERENCE_FILE_EXTENSIONS] }
]

export const REFERENCE_FILE_FORMAT_HINT =
  '지원 형식: TXT, MD, PDF, DOCX, XLSX, PPTX, HWP, HWPX, JSON, CSV'

const ALLOWED = new Set<string>(REFERENCE_FILE_EXTENSIONS.map((ext) => `.${ext}`))

export function normalizeReferenceExt(extOrPath: string): string {
  const raw = extOrPath.trim().toLowerCase()
  if (!raw) return ''
  const base = raw.includes('/') || raw.includes('\\') ? raw.split(/[\\/]/).pop() ?? raw : raw
  const dot = base.lastIndexOf('.')
  if (dot >= 0) return base.slice(dot)
  return base.startsWith('.') ? base : `.${base}`
}

export function isAllowedReferenceExt(extOrPath: string): boolean {
  return ALLOWED.has(normalizeReferenceExt(extOrPath))
}

export function assertAllowedReferenceExt(extOrPath: string): string {
  const ext = normalizeReferenceExt(extOrPath)
  if (!ALLOWED.has(ext)) {
    throw new Error(`지원하지 않는 참고 파일 형식입니다: ${ext || extOrPath}`)
  }
  return ext
}

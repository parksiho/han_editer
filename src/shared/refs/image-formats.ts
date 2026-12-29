export const REFERENCE_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp'] as const

export function mimeTypeFromImageExt(extOrPath: string): string {
  const raw = extOrPath.trim().toLowerCase()
  const base = raw.includes('/') || raw.includes('\\') ? raw.split(/[\\/]/).pop() ?? raw : raw
  const dot = base.lastIndexOf('.')
  const ext = dot >= 0 ? base.slice(dot) : base.startsWith('.') ? base : `.${base}`
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  return 'image/png'
}

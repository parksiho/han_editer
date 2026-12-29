export function normalizeZipPath(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) throw new Error('참고 파일 안의 경로가 올바르지 않습니다.')
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join('/')
}

export function resolveOoxmlTarget(sourcePart: string, target: string): string {
  const cleaned = target.trim().replace(/\\/g, '/')
  if (!cleaned) throw new Error('참고 파일 관계 대상이 비어 있습니다.')
  if (cleaned.startsWith('/')) return normalizeZipPath(cleaned.slice(1))
  const normalizedSource = normalizeZipPath(sourcePart)
  const slash = normalizedSource.lastIndexOf('/')
  const baseDir = slash >= 0 ? normalizedSource.slice(0, slash) : ''
  return normalizeZipPath(baseDir ? `${baseDir}/${cleaned}` : cleaned)
}

export function relsPathFor(partPath: string): string {
  const normalized = normalizeZipPath(partPath)
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash) : ''
  const file = slash >= 0 ? normalized.slice(slash + 1) : normalized
  return dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels`
}

export function relationshipTypeEndsWith(type: string, suffix: string): boolean {
  return type.replace(/\\/g, '/').toLowerCase().endsWith(suffix.toLowerCase())
}

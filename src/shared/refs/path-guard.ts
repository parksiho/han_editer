import { isAbsolute, normalize, resolve, sep } from 'node:path'

const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

export function assertSafeProjectId(projectId: string): string {
  if (!projectId || !PROJECT_ID_RE.test(projectId) || projectId.includes('..') || projectId.includes('/') || projectId.includes('\\')) {
    throw new Error('유효하지 않은 projectId 입니다.')
  }
  return projectId
}

export function normalizeExistingPath(filePath: string): string {
  if (!filePath || filePath.includes('\0')) throw new Error('유효하지 않은 파일 경로입니다.')
  return resolve(normalize(filePath))
}

export function isPathInside(parent: string, child: string): boolean {
  const root = resolve(parent)
  const target = resolve(child)
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
}

export function assertExtractPathAllowed(filePath: string, allowedPaths: Iterable<string>, allowedRoots: Iterable<string> = []): string {
  const normalized = normalizeExistingPath(filePath)
  if (!isAbsolute(normalized)) throw new Error('절대 경로만 추출할 수 있습니다.')
  for (const allowed of allowedPaths) {
    if (normalizeExistingPath(allowed) === normalized) return normalized
  }
  for (const root of allowedRoots) {
    if (isPathInside(root, normalized)) return normalized
  }
  throw new Error('허용되지 않은 파일 경로입니다.')
}

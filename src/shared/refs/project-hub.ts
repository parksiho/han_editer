import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { HwpxStructuredExtract, ProjectMeta, ReferenceFileMeta, ReferenceImageMeta } from '../types'
import { extractBinDataImagesFromHwpx, extFromMimeType, formatBinDataImageList } from '../hwpx/bindata'
import { extractHwpxReference, extractTextFromFile } from './extract-text'
import { formatStructuredExtract } from './format-structure'
import { assertSafeProjectId } from './path-guard'
import { assertAllowedReferenceExt, isReferenceImageExt } from './allowed-formats'
import { readUploadedImage } from './uploaded-image'

function nowIso(): string {
  return new Date().toISOString()
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
}

export class ProjectHub {
  rootDir: string

  constructor(rootDir: string) {
    this.rootDir = rootDir
    mkdirSync(this.rootDir, { recursive: true })
  }

  private projectDir(projectId: string): string {
    return join(this.rootDir, assertSafeProjectId(projectId))
  }

  private metaPath(projectId: string): string {
    return join(this.projectDir(projectId), 'project.json')
  }

  listProjects(): ProjectMeta[] {
    if (!existsSync(this.rootDir)) return []
    return readdirSync(this.rootDir)
      .map((id) => {
        try {
          return this.load(id)
        } catch {
          return null
        }
      })
      .filter((p): p is ProjectMeta => !!p)
  }

  load(projectId: string): ProjectMeta | null {
    assertSafeProjectId(projectId)
    const path = this.metaPath(projectId)
    if (!existsSync(path)) return null
    return JSON.parse(readFileSync(path, 'utf8')) as ProjectMeta
  }

  save(project: ProjectMeta): void {
    project.updatedAt = nowIso()
    mkdirSync(this.projectDir(project.id), { recursive: true })
    mkdirSync(join(this.projectDir(project.id), 'files'), { recursive: true })
    mkdirSync(join(this.projectDir(project.id), 'texts'), { recursive: true })
    mkdirSync(join(this.projectDir(project.id), 'images'), { recursive: true })
    writeFileSync(this.metaPath(project.id), JSON.stringify(project, null, 2), 'utf8')
  }

  createProject(name: string): ProjectMeta {
    const project: ProjectMeta = {
      id: uid('proj'),
      name,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      files: [],
      images: []
    }
    this.save(project)
    return project
  }

  addReferenceImage(projectId: string, sourcePath: string): ReferenceImageMeta {
    this.require(projectId)
    const uploaded = readUploadedImage(sourcePath)
    return this.addImage(projectId, uploaded.bytes, uploaded.mimeType, uploaded.name, 'upload')
  }

  async addReferenceSelection(projectId: string, sourcePath: string): Promise<void> {
    if (isReferenceImageExt(sourcePath)) {
      this.addReferenceImage(projectId, sourcePath)
      return
    }
    await this.addReferenceFile(projectId, sourcePath)
  }

  async addReferenceSelections(
    projectId: string,
    sourcePaths: string[]
  ): Promise<{ project: ProjectMeta; errors: string[] }> {
    const errors: string[] = []
    for (const sourcePath of sourcePaths) {
      try {
        await this.addReferenceSelection(projectId, sourcePath)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push(`${basename(sourcePath)}: ${message}`)
      }
    }
    return { project: this.require(projectId), errors }
  }

  async addReferenceFile(projectId: string, sourcePath: string): Promise<ReferenceFileMeta> {
    this.require(projectId)
    const id = uid('file')
    const ext = assertAllowedReferenceExt(extname(sourcePath).toLowerCase())
    const stored = join(this.projectDir(projectId), 'files', `${id}${ext}`)
    copyFileSync(sourcePath, stored)
    const textPath = join(this.projectDir(projectId), 'texts', `${id}.txt`)
    let structuredPath: string | undefined
    const extractedImageIds: string[] = []
    let text: string
    try {
      text = await extractTextFromFile(sourcePath, readFileSync(stored))
      if (ext === '.hwpx') {
        const extracted = await extractHwpxReference(sourcePath, readFileSync(stored))
        text = extracted.text
        structuredPath = join(this.projectDir(projectId), 'texts', `${id}.structure.json`)
        writeFileSync(structuredPath, JSON.stringify(extracted.structured, null, 2), 'utf8')
        const images = await extractBinDataImagesFromHwpx(readFileSync(stored))
        for (const image of images) {
          const storedImage = this.addImage(
            projectId,
            image.bytes,
            image.mimeType,
            image.fileName,
            'hwpx-bindata',
            { sourceFileId: id, originalPath: image.path, sha256: image.sha256 }
          )
          extractedImageIds.push(storedImage.id)
        }
      }
      writeFileSync(textPath, text, 'utf8')
    } catch (error) {
      if (existsSync(stored)) rmSync(stored)
      if (existsSync(textPath)) rmSync(textPath)
      if (structuredPath && existsSync(structuredPath)) rmSync(structuredPath)
      throw error
    }
    const meta: ReferenceFileMeta = {
      id,
      name: basename(sourcePath),
      ext,
      enabled: true,
      addedAt: nowIso(),
      textPath,
      sourcePath: stored,
      structuredPath,
      extractedImageIds
    }
    const latest = this.require(projectId)
    latest.files.push(meta)
    this.save(latest)
    return meta
  }

  setFileEnabled(projectId: string, fileId: string, enabled: boolean): ProjectMeta {
    const project = this.require(projectId)
    const file = project.files.find((f) => f.id === fileId)
    if (!file) throw new Error('참고 파일을 찾을 수 없습니다.')
    file.enabled = enabled
    this.save(project)
    return project
  }

  removeFile(projectId: string, fileId: string): ProjectMeta {
    const project = this.require(projectId)
    const file = project.files.find((f) => f.id === fileId)
    if (file) {
      if (existsSync(file.sourcePath)) rmSync(file.sourcePath)
      if (existsSync(file.textPath)) rmSync(file.textPath)
      if (file.structuredPath && existsSync(file.structuredPath)) rmSync(file.structuredPath)
      const extracted = new Set(file.extractedImageIds ?? [])
      project.images = project.images.filter((image) => {
        const owned = extracted.has(image.id) || image.sourceFileId === fileId
        if (owned && existsSync(image.filePath)) rmSync(image.filePath)
        return !owned
      })
    }
    project.files = project.files.filter((f) => f.id !== fileId)
    this.save(project)
    return project
  }

  enabledContext(projectId: string): string {
    const project = this.require(projectId)
    return project.files
      .filter((f) => f.enabled)
      .map((f) => {
        const text = existsSync(f.textPath) ? readFileSync(f.textPath, 'utf8') : ''
        const images = project.images.filter((image) => image.sourceFileId === f.id)
        const imageBlock =
          images.length > 0
            ? `\n${formatBinDataImageList(
                images.map((image) => ({
                  path: image.originalPath ?? image.name,
                  fileName: image.name,
                  ext: extFromMimeType(image.mimeType),
                  mimeType: image.mimeType,
                  byteSize: image.byteSize ?? 0,
                  sha256: image.sha256 ?? ''
                })),
                f.name
              )}`
            : ''
        return `# ${f.name}\n${text}${imageBlock}`
      })
      .join('\n\n')
  }

  enabledStructuredHwpx(projectId: string): HwpxStructuredExtract[] {
    const project = this.require(projectId)
    return project.files
      .filter((f) => f.enabled && f.ext === '.hwpx' && f.structuredPath && existsSync(f.structuredPath))
      .map((f) => JSON.parse(readFileSync(f.structuredPath!, 'utf8')) as HwpxStructuredExtract)
  }

  enabledStructuredContext(projectId: string): string {
    return this.enabledStructuredHwpx(projectId).map((extract) => formatStructuredExtract(extract)).join('\n\n')
  }

  addImage(
    projectId: string,
    bytes: Buffer,
    mimeType: string,
    name: string,
    source: ReferenceImageMeta['source'],
    extra?: Pick<ReferenceImageMeta, 'sourceFileId' | 'originalPath' | 'sha256'>
  ): ReferenceImageMeta {
    const project = this.require(projectId)
    const id = uid('img')
    const ext = extFromMimeType(mimeType)
    const filePath = join(this.projectDir(projectId), 'images', `${id}${ext}`)
    writeFileSync(filePath, bytes)
    const meta: ReferenceImageMeta = {
      id,
      name,
      mimeType,
      addedAt: nowIso(),
      filePath,
      source,
      byteSize: bytes.length,
      sourceFileId: extra?.sourceFileId,
      originalPath: extra?.originalPath,
      sha256: extra?.sha256
    }
    project.images.push(meta)
    this.save(project)
    return meta
  }

  registeredPaths(projectId?: string): string[] {
    const projects = projectId ? [this.load(projectId)].filter((p): p is ProjectMeta => !!p) : this.listProjects()
    return projects.flatMap((p) => [
      ...p.files.flatMap((f) => [f.sourcePath, f.textPath, f.structuredPath].filter((v): v is string => Boolean(v))),
      ...p.images.map((i) => i.filePath)
    ])
  }

  readImage(projectId: string, imageId: string): { base64: string; mimeType: string; name: string } {
    const project = this.require(projectId)
    const image = project.images.find((i) => i.id === imageId)
    if (!image) throw new Error('이미지를 찾을 수 없습니다.')
    return {
      base64: readFileSync(image.filePath).toString('base64'),
      mimeType: image.mimeType,
      name: image.name
    }
  }

  private require(projectId: string): ProjectMeta {
    assertSafeProjectId(projectId)
    const project = this.load(projectId)
    if (!project) throw new Error(`프로젝트를 찾을 수 없습니다: ${projectId}`)
    return project
  }
}

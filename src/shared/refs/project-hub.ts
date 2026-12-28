import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ProjectMeta, ReferenceFileMeta, ReferenceImageMeta } from '../types'
import { extractTextFromFile } from './extract-text'
import { assertSafeProjectId } from './path-guard'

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

  async addReferenceFile(projectId: string, sourcePath: string): Promise<ReferenceFileMeta> {
    const project = this.require(projectId)
    const id = uid('file')
    const ext = extname(sourcePath).toLowerCase()
    const stored = join(this.projectDir(projectId), 'files', `${id}${ext}`)
    copyFileSync(sourcePath, stored)
    const text = await extractTextFromFile(sourcePath, readFileSync(stored))
    const textPath = join(this.projectDir(projectId), 'texts', `${id}.txt`)
    writeFileSync(textPath, text, 'utf8')
    const meta: ReferenceFileMeta = {
      id,
      name: basename(sourcePath),
      ext,
      enabled: true,
      addedAt: nowIso(),
      textPath,
      sourcePath: stored
    }
    project.files.push(meta)
    this.save(project)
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
    }
    project.files = project.files.filter((f) => f.id !== fileId)
    this.save(project)
    return project
  }

  enabledContext(projectId: string): string {
    const project = this.require(projectId)
    return project.files
      .filter((f) => f.enabled)
      .map((f) => `# ${f.name}\n${existsSync(f.textPath) ? readFileSync(f.textPath, 'utf8') : ''}`)
      .join('\n\n')
  }

  addImage(projectId: string, bytes: Buffer, mimeType: string, name: string, source: ReferenceImageMeta['source']): ReferenceImageMeta {
    const project = this.require(projectId)
    const id = uid('img')
    const ext = mimeType.includes('jpeg') ? '.jpg' : '.png'
    const filePath = join(this.projectDir(projectId), 'images', `${id}${ext}`)
    writeFileSync(filePath, bytes)
    const meta: ReferenceImageMeta = {
      id,
      name,
      mimeType,
      addedAt: nowIso(),
      filePath,
      source
    }
    project.images.push(meta)
    this.save(project)
    return meta
  }

  registeredPaths(projectId?: string): string[] {
    const projects = projectId ? [this.load(projectId)].filter((p): p is ProjectMeta => !!p) : this.listProjects()
    return projects.flatMap((p) => [...p.files.flatMap((f) => [f.sourcePath, f.textPath]), ...p.images.map((i) => i.filePath)])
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

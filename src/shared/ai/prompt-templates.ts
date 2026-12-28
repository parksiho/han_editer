import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PromptTemplate } from '../types'
import { BUILTIN_PROMPT_PRESET_IDS } from '../types'
import { KOREAN_BULLET_STYLE_PRESET, MIGRATE_PRIOR_DELIVERABLE_PRESET } from './prompt'

function nowIso(): string {
  return new Date().toISOString()
}

export function builtinPromptTemplates(): PromptTemplate[] {
  const stamp = '2026-01-01T00:00:00.000Z'
  return [
    {
      id: BUILTIN_PROMPT_PRESET_IDS.koreanBullet,
      name: '공문 개조식',
      body: KOREAN_BULLET_STYLE_PRESET,
      builtin: true,
      createdAt: stamp,
      updatedAt: stamp
    },
    {
      id: BUILTIN_PROMPT_PRESET_IDS.migratePrior,
      name: '이전 제출본 이관',
      body: MIGRATE_PRIOR_DELIVERABLE_PRESET,
      builtin: true,
      createdAt: stamp,
      updatedAt: stamp
    }
  ]
}

export class PromptTemplateStore {
  constructor(private readonly filePath: string) {}

  list(): PromptTemplate[] {
    return [...builtinPromptTemplates(), ...this.readCustom()]
  }

  get(id: string): PromptTemplate | undefined {
    return this.list().find((item) => item.id === id)
  }

  save(input: { id?: string; name: string; body: string }): PromptTemplate {
    const name = input.name.trim()
    const body = input.body.trim()
    if (!name) throw new Error('템플릿 이름이 필요합니다.')
    if (!body) throw new Error('템플릿 본문이 필요합니다.')
    const custom = this.readCustom()
    const stamp = nowIso()
    if (input.id) {
      if (builtinPromptTemplates().some((item) => item.id === input.id)) {
        throw new Error('기본 제공 템플릿은 수정할 수 없습니다.')
      }
      const idx = custom.findIndex((item) => item.id === input.id)
      if (idx < 0) throw new Error('수정할 템플릿을 찾을 수 없습니다.')
      custom[idx] = { ...custom[idx], name, body, updatedAt: stamp }
      this.writeCustom(custom)
      return custom[idx]
    }
    const created: PromptTemplate = {
      id: `tpl-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name,
      body,
      createdAt: stamp,
      updatedAt: stamp
    }
    custom.push(created)
    this.writeCustom(custom)
    return created
  }

  delete(id: string): PromptTemplate[] {
    if (builtinPromptTemplates().some((item) => item.id === id)) {
      throw new Error('기본 제공 템플릿은 삭제할 수 없습니다.')
    }
    const next = this.readCustom().filter((item) => item.id !== id)
    this.writeCustom(next)
    return this.list()
  }

  private readCustom(): PromptTemplate[] {
    if (!existsSync(this.filePath)) return []
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as PromptTemplate[]
      return Array.isArray(parsed) ? parsed.filter((item) => item && item.id && !item.builtin) : []
    } catch {
      return []
    }
  }

  private writeCustom(items: PromptTemplate[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, JSON.stringify(items, null, 2), 'utf8')
  }
}

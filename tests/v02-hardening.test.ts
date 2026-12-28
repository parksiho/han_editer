import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { PatchError } from '../src/shared/hwpx/patcher'
import { indexHwpxPackage, resolveFormSlotTarget, SlotResolveError } from '../src/shared/hwpx/indexer'
import { parseXml, serializeXml, descendants, attr, childElements } from '../src/shared/hwpx/xml'
import { sanitizeSvg } from '../src/shared/hwpx/svg-sanitizer'
import { friendlySaveError, timestamp, uniqueBackupPath } from '../src/shared/hwpx/file-safety'
import { FILE_LOCK_SAVE_ERROR } from '../src/shared/types'
import { extractStructuredHwpx } from '../src/shared/refs/hwpx-structure'
import { createAnthropicToolUseAssembler } from '../src/shared/ai/providers'
import {
  ANTI_FABRICATION_RULE,
  KOREAN_BULLET_STYLE_PRESET,
  PROMPT_INJECTION_DEFENSE_RULE,
  buildSystemPrompt
} from '../src/shared/ai/prompt'
import { PromptTemplateStore } from '../src/shared/ai/prompt-templates'
import { validateOllamaBaseUrl } from '../src/shared/ai/ollama-url'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')
const temps: string[] = []

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  return { bytes, pkg: await loadHwpxPackage(bytes) }
}

function mutateSection(pkg: Awaited<ReturnType<typeof loadFixture>>['pkg'], mutator: (xml: string) => string) {
  pkg.setData('Contents/section0.xml', mutator(pkg.getText('Contents/section0.xml')))
}

describe('v0.2 features and P2 hardening', () => {
  it('append_table_row increments rowCnt, updates cellAddr/height, preserves template styles', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const table = history.index().tables[0]
    expect(table.rowCnt).toBe(6)
    const beforeXml = history.current.getText('Contents/section0.xml')
    const beforeHeight = Number(/<hp:tbl[\s\S]*?<hp:sz[^>]*height="(\d+)"/.exec(beforeXml)?.[1] ?? '0')

    await history.applyTurn([
      {
        type: 'append_table_row',
        tableId: table.nodeId,
        cells: ['추가 성과 항목']
      }
    ])

    const xml = history.current.getText('Contents/section0.xml')
    const doc = parseXml(xml)
    const tbl = descendants(doc, 'tbl')[0]
    expect(attr(tbl, 'rowCnt')).toBe('7')
    const rows = childElements(tbl, 'tr')
    expect(rows).toHaveLength(7)
    const newCells = childElements(rows[6], 'tc')
    expect(newCells.length).toBeGreaterThan(0)
    const addr = descendants(newCells[0], 'cellAddr')[0]
    expect(attr(addr, 'rowAddr')).toBe('6')
    expect(attr(newCells[0], 'borderFillIDRef')).toBe('2')
    expect(descendants(newCells[0], 'cellSz')[0]).toBeTruthy()
    expect(descendants(newCells[0], 'cellMargin')[0]).toBeTruthy()
    const afterHeight = Number(attr(childElements(tbl, 'sz')[0], 'height', '0'))
    expect(afterHeight).toBeGreaterThan(beforeHeight)
    expect(history.index().cells.some((c) => c.rowAddr === 6 && c.text.includes('추가 성과 항목'))).toBe(true)
    expect(xml).toContain('charPrIDRef=')
    expect(xml).toContain('paraPrIDRef=')
  })

  it('append_table_row fail-closes when the template row has vertical rowSpan > 1', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const table = history.index().tables[0]
    const snapshot = history.current.getText('Contents/section0.xml')
    await expect(
      history.applyTurn([
        {
          type: 'append_table_row',
          tableId: table.nodeId,
          templateRowIndex: 4,
          cells: ['라벨', '값']
        }
      ])
    ).rejects.toBeInstanceOf(PatchError)
    expect(history.current.getText('Contents/section0.xml')).toBe(snapshot)
  })

  it('inherits neighbor styles on empty cells and normalizes guide text to body charPr', async () => {
    const { pkg, bytes } = await loadFixture()
    mutateSection(pkg, (xml) => {
      const doc = parseXml(xml)
      const cells = descendants(doc, 'tc')
      const empty = cells.find((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        return addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '1'
      })
      const neighbor = cells.find((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        return addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '0'
      })
      const emptyRun = descendants(empty!, 'run')[0]
      emptyRun.removeAttribute('charPrIDRef')
      descendants(neighbor!, 'run')[0].setAttribute('charPrIDRef', '1')
      const guide = cells.find((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        return addr && attr(addr, 'rowAddr') === '2' && attr(addr, 'colAddr') === '1'
      })
      descendants(guide!, 't')[0].textContent = '[작성 예시: 수행기관명을 적으십시오]'
      descendants(guide!, 'run')[0].setAttribute('charPrIDRef', '1')
      return serializeXml(doc)
    })
    pkg.setData(
      'Contents/header.xml',
      pkg.getText('Contents/header.xml').replace(
        '</hh:charProperties>',
        '<hh:charPr id="7" height="1000" textColor="#808080" shadeColor="none"><hh:italic/></hh:charPr></hh:charProperties>'
      )
    )

    const history = new PatchHistory(pkg, bytes)
    const empty = history.index().cells.find((c) => c.rowAddr === 1 && c.colAddr === 1)!
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: empty.nodeId, newText: '샘플 EMS 구축 과제' }])
    const filledPara = history.index().paragraphs.find((p) => p.cellNodeId === empty.nodeId)
    expect(filledPara?.firstCharPrIDRef).toBe('1')
    expect(filledPara?.paraPrIDRef).toBe('0')

    const guide = history.index().cells.find((c) => c.rowAddr === 2 && c.colAddr === 1)!
    await history.applyTurn([{ type: 'fill_table_cell', nodeId: guide.nodeId, newText: '(주)샘플기업' }])
    const guidePara = history.index().paragraphs.find((p) => p.cellNodeId === guide.nodeId)
    expect(guidePara?.text).toBe('(주)샘플기업')
    expect(guidePara?.firstCharPrIDRef).toBe('0')
  })

  it('drop_guides removes placeholder text without touching real content', async () => {
    const { pkg, bytes } = await loadFixture()
    mutateSection(pkg, (xml) =>
      xml
        .replace('본 문서는 가상 기관의 에너지관리시스템(EMS) 구축 과제 산출 서식 예시입니다. 수행기관은 (주)샘플기업입니다.', '※ 작성요령: 과제 개요를 기재하십시오.')
        .replace('>수행기관</hp:t>', '>수행기관</hp:t>')
    )
    mutateSection(pkg, (xml) => {
      const doc = parseXml(xml)
      const cell = descendants(doc, 'tc').find((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        return addr && attr(addr, 'rowAddr') === '3' && attr(addr, 'colAddr') === '1'
      })
      descendants(cell!, 't')[0].textContent = '[작성 예시: 12.5%]'
      return serializeXml(doc)
    })
    const history = new PatchHistory(pkg, bytes)
    expect(history.index().paragraphs.some((p) => p.text.includes('작성요령'))).toBe(true)
    await history.applyTurn([{ type: 'drop_guides', mode: 'auto' }])
    const after = history.index()
    expect(after.paragraphs.some((p) => p.text.includes('작성요령'))).toBe(false)
    expect(after.cells.find((c) => c.rowAddr === 3 && c.colAddr === 1)?.text ?? '').toBe('')
    expect(after.cells.some((c) => c.text.includes('과제명'))).toBe(true)
    expect(after.paragraphs.some((p) => p.text.includes('샘플 EMS 구축 과제'))).toBe(true)
  })

  it('extracts structured sections and tables from a prior HWPX deliverable', async () => {
    const structured = await extractStructuredHwpx(readFileSync(fixturePath), 'sample-ems-deliverable.hwpx')
    expect(structured.sections.length).toBeGreaterThan(0)
    expect(structured.tables.length).toBeGreaterThan(0)
    expect(structured.tables[0].headers.join(' ')).toContain('샘플 EMS 구축 과제 성과 보고서')
    expect(structured.tables[0].keyValues.some((kv) => kv.key === '과제명')).toBe(true)
    expect(structured.plainText).toContain('(주)샘플기업')
    const prompt = buildSystemPrompt(indexHwpxPackage((await loadFixture()).pkg), undefined, {
      migratePrior: true,
      priorExtracts: [structured]
    })
    expect(prompt).toContain('이전 제출본')
    expect(prompt).toContain('[확인 필요: ○○○]')
  })

  it('fail-closes on missing nodeId and ambiguous label matches', async () => {
    const { pkg } = await loadFixture()
    const index = indexHwpxPackage(pkg)
    expect(() => resolveFormSlotTarget(index, { nodeId: 'sec0:tblord:0:r9c9' })).toThrow(SlotResolveError)
    expect(() => resolveFormSlotTarget(index, { label: '없는라벨' })).toThrow(/찾지 못했습니다/)

    const ambiguous = {
      ...index,
      formSlots: [
        { ...index.formSlots[0], labelText: '중복라벨', targetNodeId: 'sec0:tblord:0:r1c1', slotId: 'a' },
        { ...index.formSlots[0], labelText: '중복라벨', targetNodeId: 'sec0:tblord:0:r2c1', slotId: 'b' }
      ]
    }
    expect(() => resolveFormSlotTarget(ambiguous, { label: '중복라벨' })).toThrow(/여러 개/)

    const history = new PatchHistory(pkg, readFileSync(fixturePath))
    await expect(history.applyTurn([{ type: 'fill_table_cell', nodeId: 'sec0:tblord:0:r9c9', newText: '실패' }])).rejects.toBeInstanceOf(
      PatchError
    )
  })

  it('reassembles Anthropic SSE tool_use content blocks', () => {
    const assembler = createAnthropicToolUseAssembler()
    expect(
      assembler.push({
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', name: 'fill_table_cell' }
      })
    ).toBeNull()
    assembler.push({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"nodeId":"sec0:' } })
    assembler.push({
      type: 'content_block_delta',
      index: 1,
      delta: { type: 'input_json_delta', partial_json: 'tblord:0:r1c1","newText":"샘플 EMS 구축 과제"}' }
    })
    expect(assembler.push({ type: 'content_block_stop', index: 1 })).toEqual({
      name: 'fill_table_cell',
      args: { nodeId: 'sec0:tblord:0:r1c1', newText: '샘플 EMS 구축 과제' }
    })
  })

  it('includes prompt-injection defense, Korean bullet preset, and persists custom templates', async () => {
    const { pkg } = await loadFixture()
    const prompt = buildSystemPrompt(indexHwpxPackage(pkg), undefined, { extraPreset: KOREAN_BULLET_STYLE_PRESET })
    expect(prompt).toContain(PROMPT_INJECTION_DEFENSE_RULE)
    expect(prompt).toContain('신뢰할 수 없는 데이터')
    expect(prompt).toContain(ANTI_FABRICATION_RULE)
    expect(prompt).toContain('□')
    expect(prompt).toContain('명사형')

    const dir = mkdtempSync(join(tmpdir(), 'han-tpl-'))
    temps.push(dir)
    const store = new PromptTemplateStore(join(dir, 'prompt-templates.json'))
    const created = store.save({ name: '샘플 개조식', body: '□ 항목을 유지함' })
    expect(store.list().some((item) => item.id === created.id)).toBe(true)
    store.save({ id: created.id, name: '샘플 개조식 수정', body: '○ 세부 항목을 유지함' })
    const reloaded = new PromptTemplateStore(join(dir, 'prompt-templates.json'))
    expect(reloaded.get(created.id)?.name).toBe('샘플 개조식 수정')
    reloaded.delete(created.id)
    expect(reloaded.get(created.id)).toBeUndefined()
    expect(reloaded.list().some((item) => item.name === '공문 개조식')).toBe(true)
  })

  it('sanitizes SVG scripts, event handlers, and javascript URLs while keeping geometry', () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect x="1" y="2" width="10" height="12"/><text x="4" y="8">샘플</text><a href="javascript:alert(1)">x</a><foreignObject><div>bad</div></foreignObject><circle cx="5" cy="5" r="3" onclick="steal()"/></svg>`
    const clean = sanitizeSvg(dirty)
    expect(clean).not.toMatch(/<script/i)
    expect(clean).not.toMatch(/\sonload=/i)
    expect(clean).not.toMatch(/\sonclick=/i)
    expect(clean).not.toMatch(/javascript:/i)
    expect(clean).not.toMatch(/foreignObject/i)
    expect(clean).toContain('<rect')
    expect(clean).toContain('샘플')
    expect(clean).toContain('<circle')
  })

  it('allows only http/https Ollama base URLs', () => {
    expect(validateOllamaBaseUrl('http://localhost:11434')).toBe('http://localhost:11434')
    expect(validateOllamaBaseUrl('https://ollama.example.local')).toContain('https://ollama.example.local')
    expect(() => validateOllamaBaseUrl('file:///etc/passwd')).toThrow(/http/)
    expect(() => validateOllamaBaseUrl('javascript:alert(1)')).toThrow(/http/)
    expect(() => validateOllamaBaseUrl('not a url')).toThrow(/URL/)
  })

  it('maps EBUSY/EPERM to a Korean lock error and writes millisecond-unique backups', () => {
    const locked = Object.assign(new Error('busy'), { code: 'EBUSY' })
    expect(friendlySaveError(locked).message).toBe(FILE_LOCK_SAVE_ERROR)
    const perm = Object.assign(new Error('perm'), { code: 'EPERM' })
    expect(friendlySaveError(perm).message).toBe(FILE_LOCK_SAVE_ERROR)

    const stamp = timestamp(new Date('2026-12-28T07:08:09.123Z'))
    expect(stamp).toMatch(/^\d{8}-\d{6}-123$/)
    const dir = mkdtempSync(join(tmpdir(), 'han-bak-'))
    temps.push(dir)
    const target = join(dir, 'doc.hwpx')
    writeFileSync(target, 'one')
    const first = uniqueBackupPath(target, new Date('2026-12-28T07:08:09.123Z'))
    writeFileSync(first, 'backup')
    const second = uniqueBackupPath(target, new Date('2026-12-28T07:08:09.123Z'))
    expect(second).not.toBe(first)
    expect(first).toContain('.bak.hwpx')
    expect(second).toContain('-1.bak.hwpx')
  })
})

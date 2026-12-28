import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadHwpxPackage } from '../src/shared/hwpx/package'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { PatchError, dryRunOps } from '../src/shared/hwpx/patcher'
import { parseXml, serializeXml, descendants, attr, childElements, directRuns, paragraphDirectText } from '../src/shared/hwpx/xml'

const fixturePath = join(process.cwd(), 'tests/fixtures/sample-ems-deliverable.hwpx')

async function loadFixture() {
  const bytes = readFileSync(fixturePath)
  return { bytes, pkg: await loadHwpxPackage(bytes) }
}

function bodyParagraphs(history: PatchHistory) {
  return history.index().paragraphs.filter((p) => !p.cellNodeId && !p.inHeaderFooter)
}

describe('HWPX patch hotfix', () => {
  it('keeps original paragraph targets when insert_paragraph shifts later ordinals in the same batch', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const body = bodyParagraphs(history)
    const intro = body.find((p) => p.text.includes('본 문서는 가상 기관'))
    const note = body.find((p) => p.text.includes('작성 안내'))
    const image = body.find((p) => p.text.includes('샘플 구성도'))
    expect(intro && note && image).toBeTruthy()

    await history.applyTurn([
      { type: 'insert_paragraph', afterNodeId: intro!.nodeId, text: '삽입된 안내 문단' },
      { type: 'update_paragraph', nodeId: note!.nodeId, newText: '작성 안내만 수정' },
      { type: 'replace_text', nodeId: image!.nodeId, oldText: '샘플 구성도', newText: '샘플 구성도 수정' }
    ])

    const xml = history.current.getText('Contents/section0.xml')
    const after = history.index()
    expect(xml).toContain('삽입된 안내 문단')
    expect(after.paragraphs.some((p) => p.text === '작성 안내만 수정')).toBe(true)
    expect(after.paragraphs.some((p) => p.text.includes('샘플 구성도 수정'))).toBe(true)
    expect(after.paragraphs.some((p) => p.text.includes('본 문서는 가상 기관'))).toBe(true)
    expect(xml).not.toContain('작성 안내: ')
    expect(after.paragraphs.filter((p) => p.text.includes('샘플 EMS 구축 과제 성과 보고서')).length).toBeGreaterThan(0)
  })

  it('keeps original paragraph targets when delete_paragraph shifts later ordinals in the same batch', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const body = bodyParagraphs(history)
    const intro = body.find((p) => p.text.includes('본 문서는 가상 기관'))
    const note = body.find((p) => p.text.includes('작성 안내'))
    const image = body.find((p) => p.text.includes('샘플 구성도'))
    expect(intro && note && image).toBeTruthy()

    await history.applyTurn([
      { type: 'delete_paragraph', nodeId: intro!.nodeId },
      { type: 'replace_text', nodeId: note!.nodeId, oldText: '작성 안내', newText: '작성 요령' },
      { type: 'update_paragraph', nodeId: image!.nodeId, newText: '샘플 구성도 유지 수정' }
    ])

    const after = history.index()
    expect(after.paragraphs.some((p) => p.text.includes('본 문서는 가상 기관'))).toBe(false)
    expect(after.paragraphs.some((p) => p.text.includes('작성 요령'))).toBe(true)
    expect(after.paragraphs.some((p) => p.text === '샘플 구성도 유지 수정')).toBe(true)
    expect(after.paragraphs.some((p) => p.text.includes('샘플 구성도') && p.text !== '샘플 구성도 유지 수정')).toBe(false)
  })

  it('rejects a later batch op that targets a paragraph deleted earlier in the same turn', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const intro = bodyParagraphs(history).find((p) => p.text.includes('본 문서는 가상 기관'))
    expect(intro).toBeTruthy()
    const snapshot = history.current.getText('Contents/section0.xml')

    expect(() =>
      dryRunOps(history.current, [
        { type: 'delete_paragraph', nodeId: intro!.nodeId },
        { type: 'update_paragraph', nodeId: intro!.nodeId, newText: '삭제된 문단 수정' }
      ])
    ).toThrow(PatchError)

    await expect(
      history.applyTurn([
        { type: 'delete_paragraph', nodeId: intro!.nodeId },
        { type: 'update_paragraph', nodeId: intro!.nodeId, newText: '삭제된 문단 수정' }
      ])
    ).rejects.toBeInstanceOf(PatchError)
    expect(history.current.getText('Contents/section0.xml')).toBe(snapshot)
  })

  it('inserts hp:lineBreak inside the replaced run and preserves untouched run charPrIDRef', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const title = history.index().paragraphs.find((p) => p.text.includes('성과 산출 서식') && !p.cellNodeId && !p.inHeaderFooter)
    expect(title).toBeTruthy()

    const beforeDoc = parseXml(history.current.getText('Contents/section0.xml'))
    const beforePara = descendants(beforeDoc, 'p').find((p) => paragraphDirectText(p).includes('성과 산출 서식'))
    const beforeRuns = directRuns(beforePara!).map((run) => ({
      charPr: attr(run, 'charPrIDRef'),
      text: childElements(run, 't')
        .map((t) => t.textContent ?? '')
        .join('')
    }))
    expect(beforeRuns.some((r) => r.charPr === '1' && r.text.includes('샘플 EMS 구축 과제'))).toBe(true)
    expect(beforeRuns.some((r) => r.charPr === '0' && r.text.includes('성과 산출 서식'))).toBe(true)

    await history.applyTurn([
      {
        type: 'replace_text',
        nodeId: title!.nodeId,
        oldText: '샘플 EMS 구축 과제',
        newText: '샘플\r\nEMS 과제\u0001'
      }
    ])

    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
    const afterDoc = parseXml(xml)
    const afterPara = descendants(afterDoc, 'p').find((p) => paragraphDirectText(p).includes('EMS 과제'))
    expect(afterPara).toBeTruthy()
    expect(paragraphDirectText(afterPara!)).toBe('샘플\nEMS 과제 성과 산출 서식')

    const afterRuns = directRuns(afterPara!)
    const replaced = afterRuns.find((run) => attr(run, 'charPrIDRef') === '1' && (run.textContent ?? '').includes('샘플'))
    const untouched = afterRuns.find((run) => attr(run, 'charPrIDRef') === '0' && (run.textContent ?? '').includes('성과 산출 서식'))
    expect(replaced).toBeTruthy()
    expect(untouched).toBeTruthy()
    expect(childElements(replaced!, 'lineBreak').length).toBe(1)
    expect(
      childElements(replaced!, 't')
        .map((t) => t.textContent ?? '')
        .join('|')
    ).toBe('샘플|EMS 과제')
    expect(attr(untouched!, 'charPrIDRef')).toBe('0')
    expect(
      childElements(untouched!, 't')
        .map((t) => t.textContent ?? '')
        .join('')
    ).toBe(' 성과 산출 서식')
    expect(serializeXml(afterDoc)).toContain('charPrIDRef="1"')
    expect(serializeXml(afterDoc)).toContain('charPrIDRef="0"')
  })
})

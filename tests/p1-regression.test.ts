import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHwpxPackage, saveHwpxPackage } from '../src/shared/hwpx/package'
import { firstZipEntry } from '../src/shared/hwpx/zip-inspect'
import { indexHwpxPackage } from '../src/shared/hwpx/indexer'
import { PatchHistory } from '../src/shared/hwpx/transaction'
import { parseXml, serializeXml } from '../src/shared/hwpx/xml'
import { descendants, attr } from '../src/shared/hwpx/xml'
import { ProjectHub } from '../src/shared/refs/project-hub'
import { assertExtractPathAllowed, assertSafeProjectId } from '../src/shared/refs/path-guard'
import { createOpenAiToolCallAssembler, geminiToolsPayload } from '../src/shared/ai/providers'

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

describe('P1 regression', () => {
  it('indexes duplicate hp:p id="0" with unique document-order nodeIds and patches the intended paragraph', async () => {
    const { pkg, bytes } = await loadFixture()
    mutateSection(pkg, (xml) => xml.replace(/<hp:p id="[^"]*"/g, '<hp:p id="0"'))
    const history = new PatchHistory(pkg, bytes)
    const index = history.index()
    const ids = index.paragraphs.map((p) => p.nodeId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => /^sec0:pord:\d+$/.test(id))).toBe(true)
    const target = index.paragraphs.find((p) => p.text.includes('작성 안내'))
    expect(target).toBeTruthy()
    await history.applyTurn([{ type: 'update_paragraph', nodeId: target!.nodeId, newText: '중복 ID 문단만 수정' }])
    const after = history.index()
    expect(after.paragraphs.find((p) => p.nodeId === target!.nodeId)?.text).toBe('중복 ID 문단만 수정')
    expect(after.paragraphs.filter((p) => p.text.includes('샘플 EMS 구축 과제')).length).toBeGreaterThan(0)
  })

  it('fill_table_cell clears residual text in 2nd+ paragraphs of a cell', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const cell = history.index().cells.find((c) => c.rowAddr === 1 && c.colAddr === 1)!
    mutateSection(history.current, (xml) => {
      const doc = parseXml(xml)
      const cells = descendants(doc, 'tc')
      const target = cells.find((tc) => {
        const addr = descendants(tc, 'cellAddr')[0]
        return addr && attr(addr, 'rowAddr') === '1' && attr(addr, 'colAddr') === '1'
      })
      const sub = descendants(target!, 'subList')[0]
      const extra = parseXml(
        '<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>잔여 텍스트</hp:t></hp:run></hp:p>'
      ).documentElement
      sub.appendChild(extra!)
      return serializeXml(doc)
    })
    const refreshed = new PatchHistory(history.current, bytes)
    const target = refreshed.index().cells.find((c) => c.rowAddr === 1 && c.colAddr === 1)!
    expect(target.text).toContain('잔여 텍스트')
    await refreshed.applyTurn([{ type: 'fill_table_cell', nodeId: target.nodeId, newText: '샘플 EMS 구축 과제' }])
    const after = refreshed.index().cells.find((c) => c.nodeId === target.nodeId)!
    expect(after.text).toBe('샘플 EMS 구축 과제')
    expect(after.text).not.toContain('잔여 텍스트')
    expect(refreshed.current.getText('Contents/section0.xml')).not.toContain('잔여 텍스트')
  })

  it('replace_text stays inside the target paragraph and preserves untouched run formatting', async () => {
    const { pkg, bytes } = await loadFixture()
    mutateSection(pkg, (xml) => {
      const doc = parseXml(xml)
      const para = descendants(doc, 'p').find((p) => (p.textContent ?? '').includes('본 문서는 가상 기관'))
      const run = descendants(para!, 'run')[0]
      const t = descendants(run, 't')[0]
      t.textContent = '앞부분 '
      const nested = parseXml(
        '<hp:tbl xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" id="7777" rowCnt="1" colCnt="1"><hp:tr><hp:tc borderFillIDRef="2"><hp:subList><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>중첩표텍스트</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="1000" height="1000"/></hp:tc></hp:tr></hp:tbl>'
      ).documentElement
      run.appendChild(nested!)
      const tail = para!.ownerDocument!.createElement('hp:t')
      tail.textContent = ' 뒷부분'
      run.appendChild(tail)
      return serializeXml(doc)
    })
    const history = new PatchHistory(pkg, bytes)
    const para = history.index().paragraphs.find((p) => p.text.includes('앞부분'))
    expect(para).toBeTruthy()
    expect(para!.text).not.toContain('중첩표텍스트')
    await history.applyTurn([{ type: 'replace_text', nodeId: para!.nodeId, oldText: '앞부분', newText: '교체됨' }])
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('교체됨')
    expect(xml).toContain('중첩표텍스트')
    expect(xml).toContain('뒷부분')

    const formatted = history.index().paragraphs.find((p) => p.text.includes('성과 산출 서식'))
    expect(formatted).toBeTruthy()
    const beforeXml = history.current.getText('Contents/section0.xml')
    expect(beforeXml).toContain('charPrIDRef="1"')
    await history.applyTurn([{ type: 'replace_text', nodeId: formatted!.nodeId, oldText: '성과 산출 서식', newText: '결과 서식' }])
    const afterXml = history.current.getText('Contents/section0.xml')
    expect(afterXml).toContain('결과 서식')
    expect(afterXml).toContain('charPrIDRef="1"')
  })

  it('insert_image avoids BinData/content.hpf/instId collisions and undo removes orphan BinData', async () => {
    const { pkg, bytes } = await loadFixture()
    pkg.setData('BinData/image2.jpg', Buffer.from('fake-jpg'))
    pkg.setData(
      'Contents/content.hpf',
      pkg.getText('Contents/content.hpf').replace('</opf:manifest>', '<opf:item id="image2" href="BinData/image2.jpg" media-type="image/jpeg"/></opf:manifest>')
    )
    const history = new PatchHistory(pkg, bytes)
    const target = history.index().paragraphs.find((p) => p.text.includes('작성 안내'))!
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: target.nodeId,
        imageDataBase64: png.toString('base64'),
        mimeType: 'image/png'
      }
    ])
    const names = history.current.listNames()
    expect(names).toContain('BinData/image2.jpg')
    expect(names.some((n) => n.startsWith('BinData/image3.'))).toBe(true)
    expect(history.current.getText('Contents/content.hpf')).toContain('id="image3"')
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).toContain('binaryItemIDRef="image3"')
    const newPic = [...xml.matchAll(/<hp:pic[\s\S]*?<\/hp:pic>/g)].map((m) => m[0]).find((pic) => pic.includes('binaryItemIDRef="image3"'))
    expect(newPic).toBeTruthy()
    expect(newPic).not.toContain('instid="8001"')

    await history.undo()
    const undone = history.current.listNames().filter((n) => n.startsWith('BinData/') && !n.endsWith('/'))
    expect(undone.sort()).toEqual(['BinData/image1.png', 'BinData/image2.jpg'].sort())
    expect(history.current.getText('Contents/content.hpf')).not.toContain('id="image3"')
  })

  it('clamps inserted image width to table cell width while preserving aspect ratio', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const cell = history.index().cells.find((c) => c.rowAddr === 2 && c.colAddr === 1)!
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await history.applyTurn([
      {
        type: 'insert_image',
        targetNodeId: cell.nodeId,
        imageDataBase64: png.toString('base64'),
        mimeType: 'image/png',
        widthMm: 80,
        heightMm: 40
      }
    ])
    const xml = history.current.getText('Contents/section0.xml')
    const pic = /<hp:pic[\s\S]*?<\/hp:pic>/.exec(xml)?.[0] ?? ''
    const width = Number(/<hp:curSz width="(\d+)"/.exec(pic)?.[1] ?? '0')
    const height = Number(/<hp:curSz width="\d+" height="(\d+)"/.exec(pic)?.[1] ?? '0')
    expect(width).toBeGreaterThan(0)
    expect(width).toBeLessThanOrEqual(13260 - 140 - 140)
    expect(Math.abs(width / height - 2)).toBeLessThan(0.05)
  })

  it('strips illegal XML control characters and stores multiline cell text as separate paragraphs', async () => {
    const { pkg, bytes } = await loadFixture()
    const history = new PatchHistory(pkg, bytes)
    const cell = history.index().formSlots.find((s) => s.labelText === '과제명')!.targetNodeId
    await history.applyTurn([
      {
        type: 'fill_table_cell',
        nodeId: cell,
        newText: '첫줄\u0001\n둘째줄\u0008'
      }
    ])
    const xml = history.current.getText('Contents/section0.xml')
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/)
    expect(history.index().cells.find((c) => c.nodeId === cell)?.text).toBe('첫줄\n둘째줄')
    expect(history.index().cells.find((c) => c.nodeId === cell)?.paragraphIds.length).toBe(2)
  })

  it('rejects projectId path traversal and unregistered extract paths', async () => {
    expect(() => assertSafeProjectId('../etc')).toThrow()
    expect(() => assertSafeProjectId('foo/bar')).toThrow()
    expect(() => assertSafeProjectId('foo\\bar')).toThrow()
    const dir = mkdtempSync(join(tmpdir(), 'han-guard-'))
    temps.push(dir)
    const hub = new ProjectHub(dir)
    expect(() => hub.load('../escape')).toThrow()
    expect(() => assertExtractPathAllowed('/etc/passwd', [], [dir])).toThrow()
    const project = hub.createProject('샘플 프로젝트')
    expect(assertSafeProjectId(project.id)).toBe(project.id)
  })

  it('saved mimetype is the exact 19-byte application/hwp+zip STORE entry', async () => {
    const { pkg } = await loadFixture()
    const saved = await saveHwpxPackage(pkg)
    const first = firstZipEntry(saved)
    expect(first?.name).toBe('mimetype')
    expect(first?.compressionMethod).toBe(0)
    const mime = (await loadHwpxPackage(saved)).get('mimetype')!.data
    expect(mime.equals(Buffer.from('application/hwp+zip'))).toBe(true)
    expect(mime.length).toBe(19)
  })

  it('xmldom round-trip preserves HWPX namespaces', async () => {
    const { pkg } = await loadFixture()
    const original = pkg.getText('Contents/section0.xml')
    const roundTrip = serializeXml(parseXml(original))
    expect(roundTrip).toContain('http://www.hancom.co.kr/hwpml/2011/paragraph')
    expect(roundTrip).toContain('hp:tbl')
    expect(roundTrip).toContain('hp:cellAddr')
    expect(parseXml(roundTrip).documentElement?.nodeName).toMatch(/sec$/)
  })

  it('reassembles fragmented OpenAI tool_calls and exposes Gemini functionDeclarations', () => {
    const assembler = createOpenAiToolCallAssembler()
    assembler.push([{ index: 0, function: { name: 'fill_table_cell', arguments: '{"nodeId":"sec0:' } }])
    assembler.push([{ index: 0, function: { arguments: 'tblord:0:r1c1","newText":"(주)샘플기업"}' } }])
    expect(assembler.finish()).toEqual([
      { name: 'fill_table_cell', args: { nodeId: 'sec0:tblord:0:r1c1', newText: '(주)샘플기업' } }
    ])
    const tools = geminiToolsPayload()
    expect(tools[0].functionDeclarations.some((t) => t.name === 'fill_table_cell')).toBe(true)
  })
})

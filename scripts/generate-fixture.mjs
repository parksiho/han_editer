import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const templates = join(root, 'resources')
const outPath = join(root, 'tests/fixtures/sample-ems-deliverable.hwpx')

const NS =
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

function escapeXml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function lineseg() {
  return '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>'
}

function p(id, runs, paraPr = '0') {
  return `<hp:p id="${id}" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}${lineseg()}</hp:p>`
}

function run(text, charPr = '0') {
  return `<hp:run charPrIDRef="${charPr}"><hp:t>${escapeXml(text)}</hp:t></hp:run>`
}

function cell({ col, row, colSpan = 1, rowSpan = 1, text, header = '0', charPr = '0', width, height, paraId }) {
  return `<hp:tc name="" header="${header}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p(paraId, run(text, charPr))}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/><hp:cellSz width="${width}" height="${height}"/><hp:cellMargin left="140" right="140" top="140" bottom="140"/></hp:tc>`
}

const COL_W = [8000, 13260, 8000, 13260]
const ROW_H = 1800

function tableXml() {
  const rows = []
  rows.push(
    `<hp:tr>${cell({
      col: 0,
      row: 0,
      colSpan: 4,
      text: '샘플 EMS 구축 과제 성과 보고서',
      header: '1',
      charPr: '1',
      width: 42520,
      height: ROW_H,
      paraId: 2001
    })}</hp:tr>`
  )
  rows.push(
    `<hp:tr>${cell({ col: 0, row: 1, text: '과제명', header: '1', width: COL_W[0], height: ROW_H, paraId: 2002 })}${cell({
      col: 1,
      row: 1,
      colSpan: 3,
      text: '',
      width: COL_W[1] + COL_W[2] + COL_W[3],
      height: ROW_H,
      paraId: 2003
    })}</hp:tr>`
  )
  rows.push(
    `<hp:tr>${cell({ col: 0, row: 2, text: '수행기관', header: '1', width: COL_W[0], height: ROW_H, paraId: 2004 })}${cell({
      col: 1,
      row: 2,
      text: '',
      width: COL_W[1],
      height: ROW_H,
      paraId: 2005
    })}${cell({ col: 2, row: 2, text: '담당자', header: '1', width: COL_W[2], height: ROW_H, paraId: 2006 })}${cell({
      col: 3,
      row: 2,
      text: '',
      width: COL_W[3],
      height: ROW_H,
      paraId: 2007
    })}</hp:tr>`
  )
  rows.push(
    `<hp:tr>${cell({ col: 0, row: 3, text: '전력 절감률', header: '1', width: COL_W[0], height: ROW_H, paraId: 2008 })}${cell({
      col: 1,
      row: 3,
      text: '',
      width: COL_W[1],
      height: ROW_H,
      paraId: 2009
    })}${cell({ col: 2, row: 3, text: '구축 기간', header: '1', width: COL_W[2], height: ROW_H, paraId: 2010 })}${cell({
      col: 3,
      row: 3,
      text: '',
      width: COL_W[3],
      height: ROW_H,
      paraId: 2011
    })}</hp:tr>`
  )
  rows.push(
    `<hp:tr>${cell({
      col: 0,
      row: 4,
      rowSpan: 2,
      text: '주요 성과',
      header: '1',
      width: COL_W[0],
      height: ROW_H * 2,
      paraId: 2012
    })}${cell({
      col: 1,
      row: 4,
      colSpan: 3,
      text: '',
      width: COL_W[1] + COL_W[2] + COL_W[3],
      height: ROW_H,
      paraId: 2013
    })}</hp:tr>`
  )
  rows.push(
    `<hp:tr>${cell({
      col: 1,
      row: 5,
      colSpan: 3,
      text: '',
      width: COL_W[1] + COL_W[2] + COL_W[3],
      height: ROW_H,
      paraId: 2014
    })}</hp:tr>`
  )

  return `<hp:tbl id="9001" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="6" colCnt="4" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="42520" widthRelTo="ABSOLUTE" height="10800" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="140" right="140" top="140" bottom="140"/>${rows.join('')}</hp:tbl>`
}

function picXml() {
  const w = 7200
  const h = 2400
  return `<hp:pic id="8001" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="8001" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${w / 2}" centerY="${h / 2}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect><hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${w}" dimheight="${h}"/><hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
}

function headerFooter() {
  return `<hp:ctrl><hp:header id="header-both" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p(3001, run('샘플 EMS 구축 과제 — 산출 서식', '1'))}</hp:subList></hp:header></hp:ctrl><hp:ctrl><hp:footer id="footer-both" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p(3002, run('가상 샘플 문서 · 대외비 아님'))}</hp:subList></hp:footer></hp:ctrl>`
}

function sectionXml() {
  const empty = readFileSync(join(templates, 'empty_section0.xml'), 'utf8')
  const secPrMatch = empty.match(/<hp:secPr[\s\S]*?<\/hp:secPr><hp:ctrl>[\s\S]*?<\/hp:ctrl>/)
  if (!secPrMatch) throw new Error('empty_section0.xml missing secPr')
  const first = `<hp:p id="1000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${secPrMatch[0]}</hp:run>${headerFooter()}<hp:run charPrIDRef="1"><hp:t>샘플 EMS 구축 과제</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t> 성과 산출 서식</hp:t></hp:run>${lineseg()}</hp:p>`
  const intro = p(1001, run('본 문서는 가상 기관의 에너지관리시스템(EMS) 구축 과제 산출 서식 예시입니다. 수행기관은 (주)샘플기업입니다.'))
  const tablePara = `<hp:p id="1002" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${tableXml()}<hp:t/></hp:run>${lineseg()}</hp:p>`
  const note = p(1003, `${run('작성 안내: ', '1')}${run('빈 칸은 참고 자료에 근거해 작성하고, 수치가 없으면 [확인 필요: ○○○] 형식을 사용합니다.')}`)
  const imagePara = `<hp:p id="1004" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${picXml()}<hp:t>샘플 구성도</hp:t></hp:run>${lineseg()}</hp:p>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hs:sec ${NS}>${first}${intro}${tablePara}${note}${imagePara}</hs:sec>`
}

function contentHpf() {
  const base = readFileSync(join(templates, 'empty_content.hpf'), 'utf8')
  return base.replace(
    '</opf:manifest>',
    '<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'
  )
}

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/><ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/></ocf:rootfiles></ocf:container>`

const CONTAINER_RDF = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/header.xml"/></rdf:Description><rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description><rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/section0.xml"/></rdf:Description><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description><rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description></rdf:RDF>`

const MANIFEST_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`

async function main() {
  const zip = new JSZip()
  zip.file('mimetype', 'application/hwp+zip', { compression: 'STORE' })
  zip.file('version.xml', readFileSync(join(templates, 'version.xml')))
  zip.file('settings.xml', readFileSync(join(templates, 'settings.xml')))
  zip.file('META-INF/container.xml', CONTAINER_XML)
  zip.file('META-INF/container.rdf', CONTAINER_RDF)
  zip.file('META-INF/manifest.xml', MANIFEST_XML)
  zip.file('Contents/header.xml', readFileSync(join(templates, 'empty_header.xml')))
  zip.file('Contents/content.hpf', contentHpf())
  zip.file('Contents/section0.xml', sectionXml())
  zip.file('BinData/image1.png', PNG_1X1)
  zip.file('Preview/PrvText.txt', '샘플 EMS 구축 과제\r\n')
  zip.file('Preview/PrvImage.png', PNG_1X1)

  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  })
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, buf)
  console.log('wrote', outPath, buf.length, 'bytes')
}

await main()

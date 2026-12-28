import type { HwpxStructuredExtract } from '../types'
import { formatBinDataImageList } from '../hwpx/bindata'

export function formatStructuredExtract(extract: HwpxStructuredExtract): string {
  const lines: string[] = []
  if (extract.fileName) lines.push(`# 이전 제출본: ${extract.fileName}`)
  lines.push('## 구역')
  if (extract.sections.length === 0) lines.push('(구역 없음)')
  for (const section of extract.sections) {
    lines.push(`### ${section.heading}`)
    for (const para of section.paragraphs) lines.push(`- ${para}`)
  }
  lines.push('## 표')
  if (extract.tables.length === 0) lines.push('(표 없음)')
  for (const table of extract.tables) {
    lines.push(`### ${table.tableId}`)
    if (table.headers.length) lines.push(`헤더: ${table.headers.join(' | ')}`)
    for (const kv of table.keyValues) lines.push(`- ${kv.key}: ${kv.value}`)
    for (const row of table.rows) lines.push(`행: ${row.join(' | ')}`)
  }
  lines.push(formatBinDataImageList(extract.images ?? [], extract.fileName))
  return lines.join('\n')
}

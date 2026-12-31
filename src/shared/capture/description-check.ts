import type { CaptureMarker } from './marker-schema'

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

export interface NumberedDescriptionLine {
  n: number
  text: string
  raw: string
}

export interface DescriptionMatchResult {
  ok: boolean
  descriptionLines: NumberedDescriptionLine[]
  markerCount: number
  descriptionCount: number
  issues: string[]
}

function circledNumber(char: string): number | null {
  const index = CIRCLED.indexOf(char)
  return index >= 0 ? index + 1 : null
}

export function parseNumberedDescriptionLines(text: string): NumberedDescriptionLine[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const out: NumberedDescriptionLine[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const circled = circledNumber(line[0] ?? '')
    if (circled) {
      out.push({ n: circled, text: line.slice(1).trim(), raw: line })
      continue
    }
    const dotted = /^(\d{1,2})[.)]\s+(.*)$/.exec(line)
    if (dotted) {
      out.push({ n: Number(dotted[1]), text: dotted[2].trim(), raw: line })
    }
  }
  return out
}

function normalizeItemName(text: string): string {
  return text
    .split(/[:：(\[]/)[0]
    .toLowerCase()
    .replace(/[\s·・,./_-]+/g, '')
}

export function descriptionItemRoughlyMatches(cardTitle: string, descriptionText: string): boolean {
  const title = normalizeItemName(cardTitle)
  const item = normalizeItemName(descriptionText)
  if (!title || !item) return false
  return title.includes(item) || item.includes(title)
}

export function matchMarkersToDescription(
  markers: CaptureMarker[],
  descriptionText: string,
  options?: { checkNames?: boolean }
): DescriptionMatchResult {
  const descriptionLines = parseNumberedDescriptionLines(descriptionText)
  const issues: string[] = []
  const markerCount = markers.length
  const descriptionCount = descriptionLines.length

  if (markerCount !== descriptionCount) {
    issues.push(`이미지 마커 ${markerCount}개와 설명 번호 줄 ${descriptionCount}개가 다릅니다.`)
  }

  const markerNumbers = markers.map((marker) => marker.n)
  const descriptionNumbers = descriptionLines.map((line) => line.n)
  const expected = Array.from({ length: Math.max(markerCount, descriptionCount) }, (_, i) => i + 1)

  if (markerNumbers.some((n, i) => n !== i + 1) && markerCount > 0) {
    issues.push(`이미지 마커 순서가 1부터 이어지지 않습니다: ${markerNumbers.join(', ')}`)
  }
  if (descriptionNumbers.some((n, i) => n !== i + 1) && descriptionCount > 0) {
    issues.push(`설명 번호 줄 순서가 1부터 이어지지 않습니다: ${descriptionNumbers.join(', ')}`)
  }

  const compareLen = Math.min(markerCount, descriptionCount)
  for (let i = 0; i < compareLen; i++) {
    if (markerNumbers[i] !== descriptionNumbers[i]) {
      issues.push(`순서 ${i + 1}에서 마커 번호 ${markerNumbers[i]}와 설명 번호 ${descriptionNumbers[i]}가 다릅니다.`)
    }
  }

  if (markerCount === descriptionCount && markerCount > 0) {
    for (let i = 0; i < markerCount; i++) {
      if (markerNumbers[i] !== expected[i] || descriptionNumbers[i] !== expected[i]) {
        if (!issues.some((issue) => issue.includes('순서'))) {
          issues.push('번호 순서가 이미지 마커와 설명 줄에서 일치하지 않습니다.')
        }
        break
      }
    }
  }

  if (options?.checkNames) {
    const byNumber = new Map(descriptionLines.map((line) => [line.n, line]))
    for (const marker of markers) {
      const line = byNumber.get(marker.n)
      if (!line) continue
      if (!descriptionItemRoughlyMatches(marker.name, line.text)) {
        issues.push(`번호 ${marker.n} 카드 제목 "${marker.name}"과 설명 항목 "${line.text}"이 대략 맞지 않습니다.`)
      }
    }
  }

  return {
    ok: issues.length === 0,
    descriptionLines,
    markerCount,
    descriptionCount,
    issues
  }
}

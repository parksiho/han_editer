import type { DocumentIndex, FormSlot } from '../types'

export const ANTI_FABRICATION_RULE =
  '참고 문서나 사용자 메시지에 없는 수치, 날짜, 사양, 성능 지표를 절대 만들어내지 마십시오. 필요한 수치나 세부 정보가 참고 자료에서 확인되지 않으면 반드시 정확한 자리표시자 형식 `[확인 필요: ○○○]` 을 넣으십시오. 예: `[확인 필요: 전력 절감률 %]`.'

export function buildSystemPrompt(index: DocumentIndex | null, slots: FormSlot[] = index?.formSlots ?? []): string {
  const slotLines = slots
    .slice(0, 80)
    .map(
      (s) =>
        `- slot ${s.slotId} | label="${s.labelText}" | target=${s.targetNodeId} | current="${s.currentText}" | headers=${s.headerContext.join(' / ')}`
    )
    .join('\n')

  return [
    '당신은 한글 HWPX 공공 산출 서식을 원본 레이아웃과 스타일을 유지한 채 채우는 보조 편집기입니다.',
    '표 셀 주소(hp:cellAddr), 병합(hp:cellSpan), 크기(hp:cellSz), 테두리(borderFillIDRef), 머리말/꼬리말은 절대 바꾸지 마십시오.',
    '텍스트는 fill_table_cell, update_paragraph, replace_text 도구로만 제안하십시오.',
    ANTI_FABRICATION_RULE,
    '확인되지 않은 값은 빈칸으로 두지 말고 `[확인 필요: ○○○]` 형식으로 남기십시오.',
    '응답은 설명 후 JSON 도구 호출 목록을 포함하십시오.',
    '사용 가능한 서식 슬롯:',
    slotLines || '(슬롯 없음)'
  ].join('\n')
}

export const PATCH_TOOLS = [
  {
    name: 'replace_text',
    description: '지정 노드의 hp:t 텍스트를 교체합니다.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        oldText: { type: 'string' },
        newText: { type: 'string' }
      },
      required: ['nodeId', 'oldText', 'newText']
    }
  },
  {
    name: 'update_paragraph',
    description: '문단 텍스트를 교체하고 첫 run 스타일을 유지합니다.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        newText: { type: 'string' }
      },
      required: ['nodeId', 'newText']
    }
  },
  {
    name: 'fill_table_cell',
    description: '표 셀 텍스트만 채웁니다. 병합/주소/테두리는 변경하지 않습니다.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' },
        newText: { type: 'string' }
      },
      required: ['nodeId', 'newText']
    }
  },
  {
    name: 'insert_paragraph',
    description: '지정 문단 뒤에 새 문단을 삽입합니다.',
    parameters: {
      type: 'object',
      properties: {
        afterNodeId: { type: 'string' },
        text: { type: 'string' }
      },
      required: ['afterNodeId', 'text']
    }
  },
  {
    name: 'delete_paragraph',
    description: '본문 문단을 삭제합니다.',
    parameters: {
      type: 'object',
      properties: {
        nodeId: { type: 'string' }
      },
      required: ['nodeId']
    }
  },
  {
    name: 'insert_image',
    description: '대상 노드에 이미지를 삽입합니다.',
    parameters: {
      type: 'object',
      properties: {
        targetNodeId: { type: 'string' },
        imageDataBase64: { type: 'string' },
        mimeType: { type: 'string' },
        widthMm: { type: 'number' },
        heightMm: { type: 'number' },
        caption: { type: 'string' }
      },
      required: ['targetNodeId', 'imageDataBase64', 'mimeType']
    }
  }
]

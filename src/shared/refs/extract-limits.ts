export const MAX_OOXML_ARCHIVE_BYTES = 25 * 1024 * 1024
export const MAX_OOXML_ENTRIES = 4096
export const MAX_OOXML_ENTRY_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
export const MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024
export const MAX_EXTRACTED_TEXT_CHARS = 200_000
export const EXTRACTED_TEXT_TRUNCATION_MARK = '\n\n[추출 텍스트가 상한을 넘어 이후 내용은 생략되었습니다.]'

export const ZIP_BOMB_ERROR = '참고 파일의 압축 해제 크기가 허용 한도를 초과했습니다.'
export const ZIP_CORRUPT_ERROR = '참고 파일을 열 수 없습니다. 손상되었거나 올바른 Office 문서가 아닙니다.'

export function capExtractedText(text: string, maxChars = MAX_EXTRACTED_TEXT_CHARS): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}${EXTRACTED_TEXT_TRUNCATION_MARK}`
}

export function wrapExtractError(kind: 'xlsx' | 'pptx', error: unknown): Error {
  if (error instanceof Error) {
    if (
      error.message === ZIP_BOMB_ERROR ||
      error.message === ZIP_CORRUPT_ERROR ||
      error.message.startsWith('xlsx ') ||
      error.message.startsWith('pptx ') ||
      error.message.startsWith('참고 파일') ||
      error.message.startsWith('지원하지 않는')
    ) {
      return error
    }
    return new Error(`${kind} 텍스트 추출에 실패했습니다: ${error.message}`)
  }
  return new Error(`${kind} 텍스트 추출에 실패했습니다: ${String(error)}`)
}

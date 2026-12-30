export function captureVisionGuide(vision: boolean, confirmed: boolean): string | null {
  if (vision) return '비전 모델이 제안한 번호입니다. 미리보기에서 옮기거나 지운 뒤 확인하면 칸에 넣습니다.'
  if (!confirmed) return null
  return '비전 기능이 없는 모델입니다. 미리보기를 눌러 마커를 직접 찍으십시오.'
}

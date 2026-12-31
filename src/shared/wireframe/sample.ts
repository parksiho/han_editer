import type { WireframeDocument, WireframeScreen } from './schema'

const MENU = ['대시보드', '에너지모니터링', '계측 및 효율', '성과모니터링', '시스템기준정보']

function existingScreen(): WireframeScreen {
  return {
    title: '대시보드 (기존)',
    sidebar: { logo: '로고', userName: '사용자명', items: MENU, selected: 0 },
    topBar: { temperature: true, humidity: true, time: true, alarm: '알람 0' },
    grid: { cols: 3, rows: 4 },
    cards: [
      { type: 'kpi', title: '에너지사용량', col: 0, row: 0, colSpan: 1, rowSpan: 1, unit: 'toe', compare: '전일 대비' },
      { type: 'kpi', title: '생산원단위', col: 1, row: 0, colSpan: 1, rowSpan: 1, unit: 'kWh', compare: '전월 대비' },
      { type: 'kpi', title: '외기환경 정보', col: 2, row: 0, colSpan: 1, rowSpan: 1, unit: '℃', compare: '현재' },
      { type: 'bar', title: '온실가스배출량', col: 0, row: 1, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'line', title: '현재 전력', col: 1, row: 1, colSpan: 1, rowSpan: 1, unit: 'kW', legend: ['현재', '기준'] },
      { type: 'line', title: '피크관리', col: 2, row: 1, colSpan: 1, rowSpan: 1, unit: '%', legend: ['목표', '실적'] },
      { type: 'bar', title: '압축공기 생산 단가', col: 0, row: 2, colSpan: 1, rowSpan: 1 },
      { type: 'bar', title: '일별 에너지 사용량', col: 1, row: 2, colSpan: 1, rowSpan: 1 },
      { type: 'bar', title: '월별 에너지 사용량', col: 2, row: 2, colSpan: 1, rowSpan: 1 },
      { type: 'bar', title: '설비별 에너지 사용량', col: 0, row: 3, colSpan: 2, rowSpan: 1 },
      { type: 'bar', title: '공압기 현황', col: 2, row: 3, colSpan: 1, rowSpan: 1, unit: 'kW' }
    ]
  }
}

function changedScreen(): WireframeScreen {
  return {
    title: '대시보드',
    sidebar: { logo: '로고', userName: '사용자명', items: MENU, selected: 0 },
    topBar: { temperature: true, humidity: true, time: true, alarm: '알람 0' },
    grid: { cols: 6, rows: 5 },
    cards: [
      { type: 'kpi', n: 1, title: '현재 총부하', col: 0, row: 0, colSpan: 1, rowSpan: 1, unit: 'kW', compare: '전일 동시간 대비' },
      { type: 'kpi', title: '금일 최대전력', col: 1, row: 0, colSpan: 1, rowSpan: 1, unit: 'kW', compare: '발생시간' },
      { type: 'kpi', title: '금일 사용량', col: 2, row: 0, colSpan: 1, rowSpan: 1, unit: 'kWh', compare: '전일 동시간 대비' },
      { type: 'kpi', title: '당월 사용량', col: 3, row: 0, colSpan: 1, rowSpan: 1, unit: 'kWh', compare: '전월 동기간 대비' },
      { type: 'kpi', title: '당월 전기요금', col: 4, row: 0, colSpan: 1, rowSpan: 1, unit: '만원', compare: '전월 동기간 대비' },
      { type: 'kpi', title: '당월 온실가스', col: 5, row: 0, colSpan: 1, rowSpan: 1, unit: 'tCO2eq', compare: '전월 동기간 대비' },
      {
        type: 'table',
        n: 2,
        title: '동별 전력 사용 현황',
        col: 0,
        row: 1,
        colSpan: 3,
        rowSpan: 2,
        headers: ['동 구분', '현재부하', '기준부하', '금일', '당월', '전일대비', '상태'],
        rows: [
          ['A동', '-', '-', '-', '-', '-', '정상'],
          ['B동', '-', '-', '-', '-', '-', '정상'],
          ['C동', '-', '-', '-', '-', '-', '정상'],
          ['D동', '-', '-', '-', '-', '-', '정상'],
          ['E동', '-', '-', '-', '-', '-', '정상'],
          ['P동', '-', '-', '-', '-', '-', '주의'],
          ['S공동', '-', '-', '-', '-', '-', '정상']
        ]
      },
      { type: 'line', n: 3, title: '사업장 전체전력 추이', col: 3, row: 1, colSpan: 3, rowSpan: 1, legend: ['금일', '전일'] },
      { type: 'bar', n: 4, title: '계약전력 대비 현황', col: 3, row: 2, colSpan: 3, rowSpan: 1, unit: 'kW' },
      { type: 'bar', n: 5, title: '동별 사용량 비교', col: 0, row: 3, colSpan: 3, rowSpan: 1 },
      {
        type: 'progress',
        n: 6,
        title: '공압기 현황',
        col: 3,
        row: 3,
        colSpan: 3,
        rowSpan: 1,
        unit: 'kW',
        items: ['1호기', '2호기', '3호기']
      },
      { type: 'spark', n: 7, title: 'A동', col: 0, row: 4, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'spark', title: 'B동', col: 1, row: 4, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'spark', title: 'C동', col: 2, row: 4, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'spark', title: 'D동', col: 3, row: 4, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'spark', title: 'E동', col: 4, row: 4, colSpan: 1, rowSpan: 1, unit: '%' },
      { type: 'spark', n: 8, title: 'P동', col: 5, row: 4, colSpan: 1, rowSpan: 1, unit: '%' }
    ]
  }
}

function loginScreen(title: string): WireframeScreen {
  return {
    title,
    grid: { cols: 1, rows: 1 },
    cards: [
      {
        type: 'form',
        title,
        col: 0,
        row: 0,
        colSpan: 1,
        rowSpan: 1,
        fields: [
          { type: 'input', n: 1, label: '아이디' },
          { type: 'input', n: 2, label: '비밀번호' },
          { type: 'checkbox', label: '아이디 저장', items: ['아이디 저장'] },
          { type: 'button', n: 3, label: '로그인' },
          { type: 'link', label: '비밀번호 찾기' }
        ]
      }
    ]
  }
}

export function sampleWireframeDocument(): WireframeDocument {
  return { existing: existingScreen(), changed: changedScreen() }
}

export function sampleLoginWireframeDocument(): WireframeDocument {
  return { existing: loginScreen('로그인 (기존)'), changed: loginScreen('로그인') }
}

export const SAMPLE_WIREFRAME_DESCRIPTION = [
  '① 요약 지표: 사업장 전체의 실시간 총부하, 금일 최대전력, 금일/당월 누적 사용량, 전기요금, 온실가스 배출량을 표시함',
  '② 동별 전력 사용 현황: 7개 동(A동, B동, C동, D동, E동, P동, S공동)별 사용량 및 기준부하 대비 전력부하 현황과 상태를 실시간 표시함',
  '③ 사업장 전체전력 추이: 금일·전일 전력을 그래프로 표시함',
  '④ 계약전력 대비 현황: 계약전력 대비 현재 전력을 표시함',
  '⑤ 동별 사용량 비교: 동별 사용량을 막대 그래프로 비교함',
  '⑥ 공압기 현황: 공압기 부하와 상태를 진행 막대로 표시함',
  '⑦ 동별 부하 상세: 주요 동의 작은 추이 그래프를 표시함',
  '⑧ 피크 동 상세: 피크 관리 대상 동의 작은 추이 그래프를 표시함'
].join('\n')

# HWP/HWPX AI Editor

크로스 플랫폼(macOS, Windows) 데스크톱 앱으로, 한글 `.hwpx` / `.hwp` 산출 서식을 열고 원본 레이아웃을 유지한 채 AI 보조로 표·문단을 채웁니다. v0.2는 서식 행 추가, 안내 문구 정리, 이전 제출본 이관, 보안·저장 하드닝을 포함합니다.

이 저장소는 MIT 라이선스로 공개됩니다.

## 주요 기능

- Electron + React 분할 화면: 왼쪽 문서 뷰어, 오른쪽 AI 채팅과 프로젝트 참고 자료 허브
- `@rhwp/core` WASM을 앱에 포함해 `.hwp` / `.hwpx`를 **오프라인** 페이지 SVG로 렌더링
- `.hwpx` 무손실 편집: `hp:cellAddr` / `hp:cellSpan` / 머리말·꼬리말·글자 스타일을 유지한 채 셀 텍스트만 패치
- 왼쪽 문서 화면에서 문단·표 칸을 눌러 인라인으로 직접 편집 (`.hwp`는 읽기 전용)
- AI 한 턴의 패치를 단일 트랜잭션으로 적용하고 Undo/Redo
- 저장 전 자동 백업과 임시 파일 + `fsync` + rename 원자적 저장
- **다른 이름으로 저장**과 **새 판 저장**. 새 판은 파일명 판 번호를 올려 같은 폴더에 덮어쓰지 않고 저장하며, 원본은 그대로 둡니다
- 프로젝트 단위 참고 파일(TXT, MD, PDF, DOCX, XLSX, PPTX, HWP, HWPX, JSON, CSV)과 참조 ON/OFF
- **참고 파일 추가**에서 PNG, JPG, JPEG, GIF, WEBP 이미지도 고를 수 있으며, 이미지는 허브 이미지 목록으로 들어갑니다
- 화면 캡처, 이미지 파일, 클립보드 붙여넣기 (macOS 화면 기록 권한 안내 포함)
- OpenAI, Anthropic, xAI, Gemini API 키는 Electron `safeStorage`로 저장
- ChatGPT 계정 제공자: API 키 없이 Sign in with ChatGPT로 로그인해 구독 사용량으로 Responses API를 호출
- Ollama 기본 주소는 `http://localhost:11434`이며 설정에서 변경 가능
- 참고 자료에 없는 수치는 `[확인 필요: ○○○]` 자리표시자로 남기도록 시스템 프롬프트에 고정
- `append_table_row`로 템플릿 행을 복제해 표를 늘리고, `drop_guides`로 작성 안내/플레이스홀더를 정리
- 이전 제출 `.hwpx`에서 구역·표를 구조화 추출한 뒤 **이전 제출본 이관** 프리셋으로 새 서식 슬롯에 매핑
- 공문 개조식 프리셋과 사용자 정의 프롬프트 템플릿, 참고 문서 프롬프트 인젝션 방어
- CSP, 렌더러 sandbox, SVG 살균, Ollama `http`/`https` 주소 검증
- 파일 잠금 저장 오류 안내, 저장 실패 배너, 미저장 종료 확인, 밀리초 단위 백업 파일명

`.hwp` 바이너리 파일은 보기와 AI 상담만 지원합니다. 레이아웃을 보존한 직접 저장 대상은 `.hwpx`입니다.

## 아키텍처

```
src/main          Electron 메인: 파일 입출력, 백업, 캡처, safeStorage, IPC
src/preload       contextBridge API
src/renderer      React UI, @rhwp/core 페이지 뷰어
src/shared/hwpx   HWPX ZIP 패키지, 인덱서, FormSlot, 패치, 트랜잭션
src/shared/ai     시스템 프롬프트, 스트리밍/도구 호출 프로바이더
src/shared/refs   참고 파일 텍스트 추출, 프로젝트 허브
src/shared/diff   다중 변경 탐색
tests             Vitest Stage 1 검증
```

HWPX 저장 규칙:

- `mimetype`은 ZIP의 첫 엔트리이며 압축하지 않습니다 (`STORE`)
- 수정하지 않은 `BinData/*`, `Contents/header.xml`, `META-INF/*` 내용은 그대로 유지합니다
- 변경된 문단에서만 `hp:linesegarray`를 제거해 한글이 줄바꿈을 다시 계산하게 합니다

## 설치와 개발

필요 환경: Node.js 20+ (권장 22), npm.

```bash
npm install
npm run dev
```

`npm install` 이후 `postinstall`이 `@rhwp/core`의 `rhwp_bg.wasm`을 `src/renderer/public/`으로 복사합니다. 렌더러는 CDN 없이 이 로컬 WASM만 사용합니다.

## 테스트와 빌드

```bash
npm run typecheck
npm run test
npm run build
```

패키징:

```bash
npm run build:mac   # macOS .dmg
npm run build:win   # Windows NSIS .exe
```

Windows 설치 파일은 Windows 또는 해당 타깃 빌드 환경에서 생성하는 것을 권장합니다.

## 사용 방법

1. **문서 열기**로 `.hwpx` 또는 `.hwp`를 엽니다. `.hwpx`는 왼쪽 화면에서 문단이나 표 칸을 눌러 바로 고칠 수 있습니다. Enter로 적용, Shift+Enter로 줄바꿈, Esc로 취소합니다.
2. 오른쪽 **참고 자료 허브**에서 프로젝트를 만들고 참고 파일을 추가합니다. 지원 형식은 TXT, MD, PDF, DOCX, XLSX, PPTX, HWP, HWPX, JSON, CSV와 PNG, JPG, JPEG, GIF, WEBP입니다. 문서 파일마다 **참조 ON/OFF**를 선택할 수 있고, 이미지는 허브 이미지 목록에 추가됩니다.
3. 화면 캡처, **이미지 파일**, 클립보드 붙여넣기로도 이미지를 허브에 모을 수 있습니다.
4. AI 채팅에 서식 작성을 지시합니다. 제안 카드에서 대상 `nodeId`를 확인한 뒤 적용하거나 거절합니다.
5. **저장**하면 `.hwpx`만 현재 경로에 기록됩니다. 첫 저장 전에 `*.bak.hwpx` 백업이 생성됩니다. **다른 이름으로 저장**은 저장 대화상자에서 고른 `.hwpx` 경로에 기록하고, 이후 저장 대상도 그 파일로 바꿉니다. **새 판 저장**은 `보고서_V1.0.hwpx`를 `보고서_V1.1.hwpx`처럼 같은 폴더의 새 파일로 저장하며, 같은 이름이 있으면 다음 번호를 씁니다. 미저장 변경이 있는 상태에서 다른 문서를 열면 저장 여부를 묻습니다. `.hwp`는 보기 전용이라 이 저장 동작을 쓸 수 없습니다.
6. **AI 설정**에서 외부 API 키, ChatGPT 계정 로그인, 또는 Ollama 주소/모델을 지정합니다. ChatGPT 계정은 **Continue with ChatGPT**로 시스템 브라우저에서 로그인합니다.

macOS에서 화면 캡처가 거부되면 **시스템 설정 > 개인정보 보호 및 보안 > 화면 및 시스템 오디오 녹음**에서 앱을 허용한 뒤 재시작하세요.

## 테스트 픽스처

`tests/fixtures/`의 `.hwpx`, `.md`, `.txt`는 모두 가상 샘플입니다. 과제명은 `샘플 EMS 구축 과제`, 수행기관은 `(주)샘플기업`처럼 실제 개인·기관 정보를 사용하지 않습니다.

픽스처를 다시 만들려면:

```bash
npm run generate:fixture
```

## Stage 1 제한 사항

- `@rhwp/core` SVG는 OWPML `nodeId`를 포함하지 않습니다. 변경 하이라이트는 페이지 위 오버레이와 텍스트 기반 쪽 이동으로 표시합니다.
- Node 테스트 환경에는 Canvas가 없어 `measureTextWidth` 대체 측정과 `OffscreenCanvas` 폴리필을 사용합니다. 실제 앱 렌더러는 브라우저 Canvas로 측정합니다.
- 패치는 DOM에서 대상 노드만 수정하지만, 저장 시 구역 XML은 직렬화됩니다. `hp:cellAddr`, `hp:cellSpan`, `borderFillIDRef`, 머리말/꼬리말, `charPrIDRef` 보존은 테스트로 확인합니다.

## 라이선스

MIT. 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.

서드파티 고지:

- `@rhwp/core` — MIT
- `jszip` — MIT 또는 GPL-3.0-or-later (이 프로젝트는 MIT로 사용)
- `@xmldom/xmldom` — MIT
- `mammoth` — BSD-2-Clause
- `unpdf` — MIT
- `jose` — MIT
- Electron, React, Vite, electron-vite, electron-builder, Vitest — MIT 계열

"한글", "한컴", "HWP", "HWPX"는 주식회사 한글과컴퓨터의 등록 상표입니다. 이 프로젝트는 한글과컴퓨터와 제휴 관계가 없습니다.

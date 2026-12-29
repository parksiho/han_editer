---
name: project-goals
description: EMS 산출물 양식 작성 목표와 영역별 성공 기준·현재 상태. 기능 범위를 정할 때 읽는다.
---

# 프로젝트 목표

전체 목표: EMS 산출물 양식을 참고 자료와 화면 캡처로 채운다.
장기 목표: 회사 전체가 한글 프로그램 없이 한글 양식을 작성한다.

기준 커밋: `423ad121b51f392c89ca07131185f8d3e2cb3aa1` (`main`, PR #14).
현재 상태는 코드·테스트·CI에서 확인된 사실만 적는다. 확인하지 못한 것은 **미확인**이다.

## 문서 엔진

성공 기준:
- 패치 후 저장한 `.hwpx`가 `mimetype` STORE, 미수정 ZIP 엔트리 해시, 셀 주소·병합·머리말/꼬리말·`charPrIDRef`를 유지한다.
- 모호한 대상은 패치를 거부한다.
- 저장한 파일을 한글 프로그램에서 열어 서식·구조가 유지된다.

현재:
- 위 패키지·서식 보존과 모호 대상 거부는 Vitest로 확인됨 (`tests/stage1-poc.test.ts`, `tests/v02-hardening.test.ts` 등).
- 저장 시 구역 XML은 직렬화된다 (README Stage 1 제한).
- 한글에서 열림: **미확인**. CI와 테스트는 한글 프로그램을 실행하지 않는다.

## AI 편집 품질

성공 기준:
- 제안은 사용자가 확인한 뒤에만 적용된다.
- 근거 없는 값은 `[확인 필요: ○○○]`로 남는다.
- 채울 서식 칸이 빠짐없이 AI에 전달된다.
- 실제 양식에서 잘못된 칸 수정·날조가 허용 한도 이하다.

현재:
- 제안 카드에서 선택 적용·거절 (`src/renderer/src/App.tsx`).
- 시스템 프롬프트에 `[확인 필요: ○○○]`와 모호 대상 금지 (`src/shared/ai/prompt.ts`). 테스트는 프롬프트 문구를 확인한다.
- `buildSystemPrompt`는 서식 칸을 `.slice(0, 80)`만 넣는다. 81번째 이후 칸은 AI에 전달되지 않는다.
- 실제 모델의 작성 품질(날조율·칸 정확도): **미확인**.

## AI 연결

성공 기준:
- 공식 API 키 또는 공식 OAuth로 연결되고, 키·토큰은 `safeStorage`에만 저장된다.
- 실제 계정으로 로그인·추론이 된다.

현재:
- 제공자: OpenAI, Anthropic, xAI, Gemini, Ollama, OpenAI 호환, ChatGPT, OpenRouter (`AiProviderId`).
- 연결·모델 목록·SSE·OAuth PKCE는 모의 fetch 테스트로 확인됨. `safeStorage` 불가 시 평문 저장을 거부한다.
- 실제 계정 로그인: **미확인**. 테스트는 실제 제공자 계정에 접속하지 않는다.

## 참고 자료 추출

성공 기준:
- 지원 형식에서 텍스트(및 HWPX 구조)를 추출하고, 참조 ON/OFF와 인젝션 격리가 동작한다.
- 실제 업무 파일에서도 필요한 값이 빠지지 않는다.

현재:
- 문서: TXT, MD, PDF, DOCX, XLSX, PPTX, HWP, HWPX, JSON, CSV. 이미지: PNG, JPG, JPEG, GIF, WEBP.
- 허브 저장, ON/OFF, XLSX/PPTX 추출, 추출 상한(200,000자), 참고 자료 `<reference_data>` 격리는 테스트로 확인됨.
- 실제 업무 파일 추출 품질: **미확인**. 픽스처는 가상 샘플이다.

## 뷰어·직접 편집

성공 기준:
- `.hwp`/`.hwpx`를 오프라인으로 페이지 렌더한다.
- `.hwpx`는 화면에서 문단·표 칸을 직접 고칠 수 있고, `.hwp`는 읽기 전용이다.
- 미저장 상태에서 다른 문서를 열 때 변경이 사라지지 않는다.

현재:
- `@rhwp/core` WASM 오프라인 SVG 렌더는 테스트로 확인됨.
- 직접 편집·`.hwp` 읽기 전용은 단위 테스트로 확인됨 (`tests/pr12-direct-edit.test.ts`). 실제 창에서의 클릭 편집: **미확인**.
- 창 닫기에는 미저장 확인이 있다. `문서 열기`(`openDoc`)는 dirty 확인 없이 문서를 바꾸고 dirty를 해제한다. 저장 전 다른 문서 열기 시 유실: 코드로 확인됨.

## 배포

성공 기준:
- macOS `.dmg`와 Windows NSIS 설치 파일이 있고, 사용자가 설치해 실행할 수 있다.

현재:
- `package.json`에 `build:mac`/`build:win`, `electron-builder.yml`에 dmg/NSIS 설정이 있다.
- CI(`.github/workflows/ci.yml`)는 `typecheck`, `test`, `build`(electron-vite)만 실행한다. 설치 파일 빌드는 없다.
- GitHub Releases: 없음 (조회 결과 빈 목록).
- 배포 설치 파일: 없음.
- 설치 후 실행: **미확인**.

## 알려진 미해결

- 한글에서 열림 미검증
- 실제 계정 로그인 미검증
- 저장 전 다른 문서 열기 시 유실
- AI에 서식 칸 최대 80개만 전달
- 배포 설치 파일 없음

기준 커밋 CI: `main` push 워크플로 성공 (typecheck, test, build).

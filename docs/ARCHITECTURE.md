# 설계

## 참고한 것

글로벌셀의 챌똑이(`whitecubeinc/hermes-home`)에서 두 가지를 가져왔습니다.

- **Slack Socket Mode**: 공개 엔드포인트 없이 맥북·사내 서버에서 봇을 운영
- **멀티유저 쓰기 게이트**: 승인된 사람만 코드·배포를 바꿀 수 있고, 머지·배포는 관리자의 요청(검사·리뷰 통과 시 자동, 0033) 또는 관리자의 [배포] 버튼이 필요

챌똑이는 범용 에이전트(Hermes)가 Slack에서 무엇이든 하는 구조라면, pipeline은 **앱 하나 = 레포 하나 = Slack 채널 하나 = Vercel 프로젝트 하나**로 고정된 흐름에 집중합니다. 그래서 둘이 같이 써도 상태가 꼬이지 않고, 매번 같은 방식으로 배포돼요.

## 구성 요소

```
Slack (mujuhoney)
  │  Socket Mode
  ▼
파피 = pipeline 봇 (Node 22, 이 레포)
  ├─ src/slack/app.ts        /newapp, /apps, @멘션, 배포·닫기 버튼, 권한 확인
  ├─ src/flows/launch.ts     아이디어 → 스펙 → 레포 → 채널 → Vercel → AWS 설정 → 첫 MVP
  ├─ src/flows/propose.ts    앱 채널 요청의 입구: 바로 할지 판단, 읽기 전용 에이전트로 현황·추천안 → [이대로 개발] → change.ts (0029). 고칠 일이 아닌 질문은 이슈 없이 답만 (0031)
  ├─ src/flows/todo.ts       "할 일: …" → 앱 레포 `todo` 라벨 이슈로 저장·목록·끝 (0039)
  ├─ src/flows/writing.ts    조사·글 초안: propose 가 앱 정보를 모으고, 웹 검색만 되는 실행이 쓴다 (0039)
  ├─ src/flows/mockup.ts     추천안의 화면 시안(HTML 조각) → 휴대폰 크기 그림 → 스레드. 확정하면 개발 에이전트에게 파일로 (0038)
  ├─ src/flows/change.ts     요구사항 → 브랜치 → 에이전트 → PR → 프리뷰 → 승인/머지
  ├─ src/integrations/toolserver.ts + agenttools.ts  에이전트용 읽기 전용 도구 서버 (Slack 글·이미지, 이 레포 이슈, 127.0.0.1 MCP, 작업마다 비밀값)
  ├─ src/integrations/browser.ts                     헤드리스 Chromium 스크린샷 도구 (휴대폰 폭, 찍은 화면은 스레드에 올림, 0011)
  ├─ src/integrations/slackimages.ts  Slack 첨부 이미지 받기 (형식은 바이트로 확인, 큰 것·HEIC 는 썸네일). PRD 는 봇이 받아 넘기고, 에이전트·리비는 slack_read_image 로 연다
  ├─ src/integrations/
  │    claude.ts             아이디어 → AppSpec (로컬 `claude -p --json-schema`, 또는 Messages API)
  │    agent.ts              클론한 레포를 Claude가 직접 수정·빌드
  │                            - claude-cli(기본): 로컬에 로그인된 Claude Code(구독)를 `claude -p` 로 실행
  │                            - sdk: Claude Agent SDK + API 키 (상시 서버용)
  │    github.ts             레포 생성, clone/push, PR, 머지, Actions 변수·시크릿
  │    vercel.ts             프로젝트 생성(GitHub 연동), 환경변수, 배포 상태 대기
  ├─ src/flows/automerge.ts  관리자 요청이면 위험 파일 확인(changerisk.ts) → 검사 다시 → 자동 머지 (0033)
  │                          머지 뒤 앱 업데이트는 appupdate.ts, "되돌려줘"는 revert.ts
  │                          여러 PR 을 묶어 내기는 bundle.ts, 심사 빌드 바꾸기는 reviewswap.ts (docs/plans/0040)
  ├─ src/flows/iosbuild.ts   앱 채널 "iOS/안드로이드/앱 빌드해줘" 또는 앱 코드가 바뀐 PR 머지 뒤 → 대상 고르기 [iOS]/[Android]/[모두] → 앱 레포 <대상>-build.yml 실행(EAS → TestFlight·Play 내부 테스트) → 결과 알림 (0016~0018)
  ├─ src/flows/testers.ts    "테스터 초대 …" → App Store Connect 팀 초대 → 수락하면 내부 그룹에 추가 (0034)
  ├─ src/flows/appsettings.ts "서버 설정 …" → pipeline-app-ops 의 정해 둔 설정만 (0034)
  ├─ src/flows/playtest.ts   "비공개 테스트에 올려줘" → AAB 빌드 → integrations/googleplay.ts (0034)
  ├─ src/flows/appstatus.ts  "가입자 몇 명이야?"·"서버 로그 보여줘" → root 스크립트 pipeline-app-ops 의 고정 집계·가린 로그만 (관리자, 0032)
  ├─ src/flows/appsetup.ts  "앱 출시 준비해줘" → 앱 레포 Secrets·Expo 프로젝트(integrations/expo.ts)·설정 PR → 첫 iOS 빌드 안내·[완료] (0022)
  ├─ src/flows/release.ts    출시 필수 기능 점검(main 클론 → 문자열로 탈퇴·약관·애플 로그인 찾기) → 점검표·[빠진 필수 기능 만들기](→ requestChange)·사람 할 일 안내 (0023)
  ├─ src/flows/store.ts      "스토어 제출 준비해줘"·출시 준비 → main 의 store/ 점검(형식·라벨 유형·스크린샷 크기·수출 규정) → 점검표·라벨 답안 안내·[스토어 정보 초안 만들기](→ requestChange) (0024)
  ├─ src/flows/storesync.ts  [App Store Connect 에 반영] → integrations/appstoreconnect.ts(ES256 JWT, 앱을 볼 수 있는 키 고르기)로 store/ 덮어쓰기 → 빌드 버튼 → [빌드 선택] (0025)
  ├─ src/flows/storereview.ts  "심사 제출해줘" 제출 전 검사(권한 문구·빌드·연락처·심사 중) → [심사 제출] → 30분마다 상태 확인(store_reviews 표) → 승인 [출시]·[제출 취소] (0030)
  ├─ src/flows/design.ts     (선택) 디피 페르소나: 스토리 → 상세페이지 초안 이미지·문구 (src/design/detailpage.ts, docs/DESIGNER.md)
  ├─ src/flows/review.ts     (선택) 리뷰어 페르소나: push 마다 Codex 리뷰 → 파피 반영 왕복 (docs/REVIEWER.md)
  ├─ src/integrations/codex.ts  `codex exec --sandbox read-only` + JSON 스키마 판정
  ├─ src/store.ts            SQLite: apps, changes (스레드 ↔ 브랜치 ↔ PR), proposals (개발 전 추천안), reviews (라운드별 리뷰·반영)
  └─ templates/app/          새 앱 템플릿
       web/                  Next.js 15 + Tailwind  → Vercel (rootDirectory=web)
       backend/ infra/       (APPS_BACKEND=lambda) Lambda + API Gateway + DynamoDB (Terraform)
       legal.json            약관에 들어가는 사업자 정보·수집 항목 (서버 .env LEGAL_* 에서, 0023)
       docs/release-essentials.md  출시 필수 기능 기준과 구현 순서 (0023)
       docs/store.md         store/ 스토어 정보·라벨 답안·스크린샷 형식 (0024)
  └─ templates/ec2/          (APPS_BACKEND=ec2, 기본) 기존 EC2 위 Node 서버 + shared-postgres (docs/plans/0008)
       backend/src/legal.mjs /terms·/privacy·/account-deletion·/support (backend/legal.json 으로 그림, 0023·0024)
       backend/src/account/  카카오 unlink·애플 로그인 검증·토큰 철회·구글 철회 도우미 (0023)
       backend/src/appkit.mjs·inquiry.mjs  앱 오류 보고, 개발자에게 문의하기 (0035)
       .github/workflows/    main 머지 시 OIDC로 terraform apply → API URL 을 Vercel env 로
       CLAUDE.md             에이전트가 읽는 레포 규칙
  └─ templates/mobile/kit/   휴대폰 앱 시작 코드 (Expo + 공통 키트). EC2 앱 레포에 mobile-kit/ 으로 들어간다 (0035)

infra/bootstrap/             AWS 1회 설정: GitHub OIDC, 배포 역할, tfstate 버킷
```

## 페르소나

| 페르소나 | Slack 앱 | 실행 | 권한 |
|---|---|---|---|
| 파피 | `slack-manifest.yaml` | Claude Code (`claude -p`) | 코드 수정·push·PR·배포·서버/콘솔 작업 |
| 리뷰어 | `slack-reviewer-manifest.yaml` | Codex (`codex exec`, 읽기 전용) | 리뷰 코멘트만 (Slack 스레드 + PR 댓글) |

두 앱은 한 프로세스에서 Socket Mode 연결 두 개로 돌아요. 봇끼리는 Slack 이벤트가 아니라 코드(`src/flows/review.ts`)로 순서를 주고받아요. 새 페르소나(예: 일정·할 일 담당)도 같은 방식으로 Slack 앱 + 토큰 + flow 를 하나씩 더하면 돼요.

## 비용 구조

| 단계 | 무엇으로 | 과금 |
|---|---|---|
| 아이디어 → 스펙 | 로컬 Claude Code 구독 (`claude -p --json-schema`) | 구독 요금 안에서 |
| 코드 수정 | 로컬 Claude Code 구독 (`claude -p`) | 구독 요금 안에서 (API 과금 없음) |
| PR 리뷰 (선택) | 서버 Codex 로그인 (`codex exec`) | ChatGPT/OpenAI 요금제 안에서 |
| (서버용 `AGENT_RUNNER=sdk`) | Messages API + Agent SDK + API 키 | 종량제, 작업당 `AGENT_MAX_BUDGET_USD` 상한 |

구독 로그인을 쓰려면 봇이 그 로그인이 있는 머신(지금은 Evan 맥)에서 돌아야 해요.

## 상태 모델

- `apps`: slug, repo, Slack 채널, Vercel 프로젝트, 백엔드 여부
- `changes`: Slack 스레드(ts) 하나가 브랜치 하나·PR 하나. 상태 `running → preview → merged | closed`, 실패 시 `failed` (같은 스레드에서 다시 요청 가능)

## 배포 경로

| 대상 | 언제 | 누가 |
|---|---|---|
| Vercel 프리뷰 | PR 브랜치에 push 될 때마다 | Vercel GitHub 연동 |
| Vercel 프로덕션 | main 머지 | Vercel GitHub 연동 |
| 앱 백엔드 (EC2, 기본) | 자동 머지·[배포] 머지 후, 또는 "운영 배포해줘" → [운영 배포] (연결 앱은 먼저 "백엔드 연결 <포트>", 0019) | 봇이 `sudo -n pipeline-app-deploy` → pipeline-bot 의 systemd `app-<slug>` (Cloudflare Tunnel `api-<slug>.earnandrich.co.kr`) |
| AWS 백엔드 (lambda) | main 에 backend/·infra/ 변경 머지 | 앱 레포의 GitHub Actions (OIDC) |
| 앱인토스 테스트 번들 | PR 커밋마다 (`apps-in-toss.config.*` 있는 레포) | 봇 서버가 `build:ait` → `ait deploy`(키) 또는 콘솔 MCP |
| 앱인토스 main 번들 | [배포] 머지 후 | 봇 서버. 출시하기는 콘솔에서 사람 |
| 휴대폰 앱 PR 미리보기 (EAS Update) | 파피가 PR 에 push 할 때마다 | 앱 레포 GitHub Actions `preview.yml` → 파피가 링크를 스레드에 (0021) |
| iOS·Android 앱 (TestFlight·Play 내부 테스트·설치용 APK·EAS 업데이트) | 앱 채널 "앱 빌드해줘" 또는 mobile/ 을 바꾼 PR 머지 뒤 뜨는 대상 고르기 버튼 | 앱 레포 GitHub Actions `ios-build.yml`·`android-build.yml`·`eas-update.yml` → EAS 클라우드 빌드·제출·업데이트 (0016, 0018, 0026, 0027) |
| 앱인토스 콘솔 작업 | Slack `@파피 콘솔 …` | 봇 서버 `claude -p` + 콘솔 MCP (조회 바로, 바뀌는 작업은 [실행] 후) |

AWS 자격증명은 파피(pipeline 봇)에 두지 않습니다. 봇은 앱 레포에 역할 ARN 같은 **변수**만 넣고, 실제 AWS 접근은 GitHub Actions가 OIDC로 짧게 받아서 합니다.

## 다음 단계 후보

- 앱 채널에서 "에러 로그 봐줘" → Vercel/CloudWatch 로그를 읽어 원인 분석 (유지보수)
- 도메인 연결 (`/domain app.example.com`)
- 프리뷰 스크린샷을 스레드에 첨부
- 봇을 상시 서버(EC2)로 옮기는 Terraform

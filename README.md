# pipeline

Slack에서 **아이디어 → 앱 출시 → 요구사항 → 코드 수정 → 배포**까지 한 번에 하는 봇 **파피**(Slack 표시 이름 `파피`, 사용자 이름 `papi`). 레포·서버·systemd 서비스 이름은 그대로 `pipeline` 이에요.
Evan과 동업자가 같은 Slack(mujuhoney)에서 같이 씁니다.

```
/newapp 동네 러닝 크루를 모집하는 앱        (또는 아무 채널에서 @파피 동네 러닝 크루… → [PRD 만들기])
   │
   └─ 그 메시지 아래 🧵 스레드 = 이 아이디어의 PRD 방
        ├─ Claude가 PRD v1 정리 (기능·페이지·백엔드 필요 여부·열린 질문)
        ├─ 스레드에 답하며 PRD 수정 ("로그인은 빼자", "알림 기능 추가")  → PRD v2, v3…
        │    └─ 답은 대화하듯 + "바뀐 점"만 (➕/➖/✏️/✅). 맨 위 PRD 메시지는 늘 최신 버전으로 바뀜
        │       질문만 하면 답만 (버전 그대로). 전체가 보고 싶으면 [📋 전체 PRD 보기]
        │    대화는 DB에 쌓여 매번 같이 넘어가서 맥락이 유지돼요
        └─ [🚀 이대로 출시]
             ├─ GitHub 레포 + 템플릿 + SPEC.md (PRD 대화 기록 포함)
             │    이슈 템플릿·PR 템플릿·docs/plans 규칙 + GitHub Project 보드
             ├─ #app-<이름> 채널 생성, 멤버 초대, PRD 스레드 링크
             ├─ Vercel 프로젝트 → 프로덕션 URL
             ├─ (백엔드) GitHub Actions ↔ AWS OIDC 배포 설정
             └─ 앱 채널에서 "PRD대로 MVP 구현" 작업 시작
                  │
#app-<이름> 에서  @파피 로그인 페이지 추가해줘
   ├─ 그 메시지 아래 스레드에서 작업: 이슈 등록 → 브랜치 + 계획 문서(docs/plans) → Claude가 코드 수정·빌드 확인
   │    → PR(Closes #이슈) → Vercel 프리뷰 (이슈·PR은 Project 보드에 In Progress)
   ├─ (리뷰어 켜면) 리비(Codex)가 같은 스레드에 리뷰 → 파피가 반영 → 다시 리뷰 (최대 2번, PR 댓글에도)
   ├─ 같은 스레드에서 @파피 버튼 더 크게  → 같은 PR에 이어서 수정
   └─ [🚀 배포] 버튼 → main 머지 → Vercel 프로덕션 (+ 백엔드: 기존 EC2 + shared-postgres) 자동 배포
```

자세한 설계는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 처음 설정 (1회)

1. **Slack 앱** — api.slack.com/apps → *From a manifest* → [`slack-manifest.yaml`](slack-manifest.yaml) 붙여넣기 → mujuhoney에 설치
   - Bot token(`xoxb-`) → `SLACK_BOT_TOKEN`
   - Basic Information → App-Level Token(`connections:write`) → `SLACK_APP_TOKEN`
2. **GitHub** — fine-grained PAT (`.env.example` 의 권한 목록) → `GITHUB_TOKEN`, 레포를 만들 계정/조직 → `GITHUB_OWNER`
3. **Vercel** — 토큰 발급, 그리고 Vercel GitHub App 이 `GITHUB_OWNER` 의 레포에 접근 가능해야 함 (All repositories 권장)
4. **AWS** (백엔드 필요한 앱용, 선택)
   ```bash
   cd infra/bootstrap
   terraform init && terraform apply -var github_owner=<GITHUB_OWNER>
   ```
   출력된 `deploy_role_arn`, `state_bucket` → `.env`
5. **앱인토스** (토스 미니앱으로도 낼 앱이 있을 때, 선택) — 아래 [앱인토스](#앱인토스-토스-미니앱) 참고. 콘솔 '키' 메뉴의 API 키 → `APPS_IN_TOSS_API_KEY`
6. **Claude Code 로그인** — 봇을 돌릴 머신에서 `claude` 실행 후 `/login` (구독 계정). 스펙 정리와 코드 수정 모두 이 로그인으로 돌아서 Anthropic API 키가 필요 없어요 (`AGENT_RUNNER=claude-cli`, 기본값). 상시 서버에서 API로 돌리려면 `AGENT_RUNNER=sdk` + `ANTHROPIC_API_KEY`

## 실행

```bash
cp .env.example .env   # 값 채우기
npm install
npm start              # Socket Mode라 공개 URL·포트 개방 불필요
```

Node 22+, git 이 필요합니다. 맥북에서 띄워도 되고, 상시 운영은 서버에서 systemd 로 돌리면 됩니다: [deploy/README.md](deploy/README.md)

## Slack 사용법

| 어디서 | 무엇을 | 결과 |
|---|---|---|
| 아무 채널 | `/newapp <아이디어>` | 그 아래 스레드에 PRD 초안 |
| 아무 채널 | `@파피 <아이디어>` | 먼저 "PRD를 만들까요?"를 묻고, [PRD 만들기]를 누르면 그 스레드에 PRD 초안. [아니요]면 다른 방법 안내 |
| 봇이 있는 채널 | `파피 …` / `파피야 …` (멘션 없이 그냥 글자로) | `@파피 …` 멘션과 같게 처리. 자동완성 멘션을 안 써도 봇이 메시지 앞머리를 보고 알아들어요. 이름은 `BOT_CALL_NAMES` (기본 `파피`). 공개 채널만 (비공개 채널은 Slack 앱에 `message.groups` 이벤트를 추가해야 해요) |
| 아무 채널 | `@파피 콘솔 …` (`토스 콘솔 …`, `앱인토스 콘솔 …`도 됨) | 앱인토스 콘솔 작업 (아래 '앱인토스') |
| PRD 스레드 | 답글 (멘션 없어도 됨) | PRD 수정·질문, 맥락 유지. 답은 바뀐 점만 보여주고 전체 PRD는 다시 올리지 않음 |
| PRD 카드 | 🚀 이대로 출시 / 📋 전체 PRD 보기 / 접기 | 레포 → 채널 → Vercel → (AWS) → MVP 구현 PR |
| 앱 채널 | `@파피 테스터 초대 홍길동 hong@example.com` | (관리자) 아이폰 테스터: 팀 초대 메일 → 수락하면 TestFlight 내부 그룹에 자동으로 추가 |
| 앱 채널 | `@파피 서버 설정 보여줘` / `@파피 서버 설정 INQUIRY_FROM=2027-01-08` | (관리자) 정해 둔 설정만 바꾸고 재시작. 서버가 답하지 않으면 원래 값으로 되돌림 |
| 앱 채널 | `@파피 플레이 비공개 테스트에 올려줘` (AAB 링크를 붙여도 됨) | (관리자) 빌드해서 Play 비공개 테스트에 바로 올림 |
| 앱 채널 | `@파피 iOS 빌드해줘` / `안드로이드 빌드해줘` / `apk 뽑아줘` / `앱 업데이트해줘` | 관리자가 대상을 하나 정해 말하면 버튼 없이 바로 시작. `앱 빌드해줘` 는 고르는 버튼 |
| 앱 채널 | `@파피 가입자 몇 명이야?` / `@파피 서버 로그 보여줘` (`3시간 에러 로그`, `서버 상태`) | 가입자·접속자·사진 등의 개수, 서버 상태와 오류 묶음. 관리자만. 이름·이메일·글 내용은 DB 권한으로 막혀 있고 로그의 토큰·이메일은 가려서 와요 ([준비](deploy/README.md#앱-상태-읽기-docsplans0032)) |
| 앱 채널 | `@파피 할 일: 내용` / `… 할 일에 넣어줘` / `할 일 보여줘` / `할 일 12번 끝` | 나중에 할 일을 앱 레포 이슈(`todo` 라벨)로 저장·보기·끝내기. `남은 일 뭐야?` 는 운영 문서와 함께 정리 ([0039](docs/plans/0039-todo-and-writing.md)) |
| 앱 채널 | `@파피 테스터 모집 글 써줘` / `마케팅 어떻게 시작해?` | 웹에서 확인하고 답과 복사해 쓸 초안을 스레드에. 올리거나 보내지는 않아요 |
| 아무 곳 | `/myapps` | 만든 앱 목록 (실패한 앱 포함) |
| 기존 서비스 채널 | `/connectapp <레포>` | 이미 있는 레포(예: mujuhoney)를 이 채널에 연결 → 이후 멘션으로 수정·배포 |
| 아무 곳 | `/deleteapp <앱>` | 확인 후 GitHub 레포·Vercel 프로젝트 삭제, 채널 보관 (테스트·실패한 앱 정리) |
| `#app-*` | `@파피 <요구사항>` | 새 기능·동작 변경이면 먼저 현재 상황·추천안을 보여 주고 [이대로 개발]을 기다려요. 명확한 버그·문구 수정이면 바로 새 브랜치·PR·프리뷰 |
| 추천안 스레드 | 답글 (멘션 없어도 됨) | 추천안을 고쳐 다시 보여 줘요. `진행해` = [이대로 개발], `그만둬` = [그만두기] |
| 그 스레드 | `@파피 <추가 요구>` | 같은 PR에 이어서 수정 |
| 결과 메시지 | 🚀 배포 / 닫기 | 머지 후 프로덕션 배포 / PR 닫기 |
| PR 스레드 | `@리비` / `리비야 …` | (리뷰어 켰을 때) 다시 리뷰. 리비는 PR 마다 자동으로도 리뷰해요 → [docs/REVIEWER.md](docs/REVIEWER.md) |

**디피 (상세페이지)**: 세 번째 Slack 앱 디피에게 `@디피 제품 이야기…`(+ 제품 사진)를 보내면 스마트스토어 상세페이지 860px 초안 이미지와 미리캔버스에 붙일 문구를 스레드에 올려요. 같은 스레드 답글로 고쳐요. 벌꿀툰은 다음 단계 → [docs/DESIGNER.md](docs/DESIGNER.md)

**개발 전 확인**: `@파피 앨범에 사진 다운로드 기능이 없어` 처럼 새 기능이나 동작 변경을 말하면, 파피가 코드를 읽기만 하고 현재 상황 → 추천 → 다른 방법을 올려요. 확정 전에는 이슈·브랜치·PR 을 만들지 않고, 확정한 방향은 GitHub 이슈와 개발 요청에 들어가요. `바로 해줘` 라고 하거나 열린 PR 스레드에서 이어 말하면 묻지 않고 바로 해요. 화면이 달라지는 요청이면 휴대폰 크기 시안 그림을 추천안 위에 같이 올려요. 답하면 시안도 고치고, 확정하면 그 시안을 보고 만들어요 ([0038](docs/plans/0038-screen-mockups.md)). 끄려면 `CHANGE_CONFIRM=false` ([0029](docs/plans/0029-confirm-before-build.md)).

**질문**: 앱 채널에서 `@파피 안드로이드 출시하려면 뭐가 남았어?` 처럼 묻기만 하면 이슈·PR 없이 답만 해요. 앱 레포의 `docs/ops.md`(운영 상태·결정), SPEC·README·계획 문서와 코드를 읽고 답하고, 레포에서 알 수 없는 것은 모른다고 해요 ([0031](docs/plans/0031-answer-questions.md)).

**스크린샷**: PRD 아이디어·PRD 스레드 답·코드 수정 요청에 이미지(png·jpg·gif·webp, HEIC 는 Slack 썸네일로)를 붙이면 파피가 같이 봐요. 메시지 하나에 5장까지, 글 없이 이미지만 올려도 돼요. 코드 수정 에이전트와 리비는 스레드 앞쪽에 올린 스크린샷도 `slack_read_image` 도구로 직접 열어요. 이미 있는 `files:read` 권한만 써요 ([0010](docs/plans/0010-slack-images.md)).

**휴대폰 화면 확인**: 파피는 화면을 고치면 작업 서버의 헤드리스 Chromium 으로 휴대폰 폭(390px) 화면을 직접 찍어 보고, 찍은 화면을 스레드에 올려요. GitHub·Vercel 로그인이 없어도 결과를 볼 수 있어요. 리비도 그 스크린샷으로 리뷰해요. 파피 Slack 앱에 `files:write` 권한이 필요해요 ([0011](docs/plans/0011-browser-screenshots.md), 서버 준비는 deploy/README.md '브라우저').

**GitHub 에서 직접 머지해도 괜찮아요**: 다음에 그 스레드에서 말하거나 [배포] 를 누르면 파피가 알아채서 백엔드 배포를 마저 하고, 새 요청은 main 에서 새 PR 로 이어 가요. 스레드에서 `@파피 배포해줘` 라고 하면 [배포] 버튼을 다시 띄워요 (말만으로 머지하지는 않아요, [0012](docs/plans/0012-merged-outside-followup.md)).

**Slack 에서 배포까지**: 앱 채널에서 `@파피 앱 빌드해줘` → [🍎 iOS → TestFlight] [🤖 Android → Play 내부 테스트] [📲 Android APK (폰 설치용)] [⚡ EAS 업데이트 → 깔린 앱] [모두 빌드] 중 골라 누르기 ([0018](docs/plans/0018-slack-mrkdwn-build-choices.md), APK 는 [0026](docs/plans/0026-android-apk-build.md), EAS 업데이트는 앱 레포에 `eas-update.yml` 이 있을 때 [0027](docs/plans/0027-eas-update-button.md)). `@파피 운영 배포해줘` → main 의 `backend/` 를 서버에 올리는 [운영 배포] ([0019](docs/plans/0019-backend-deploy-from-slack.md)). 서버에 이미 돌던 연결 앱 백엔드는 관리자가 한 번 `@파피 백엔드 연결 <포트>` 로 묶으면, 그 뒤 [배포](머지) 때 백엔드도 같이 올라가요.

**휴대폰 앱 출시 준비**: 앱 채널에서 `@파피 앱 출시 준비해줘` → iOS·안드로이드를 고르면 레포 Secrets, Expo 프로젝트, 설정 PR 을 만들어요. 첫 iOS 빌드는 맥에서 한 번, 안드로이드는 Play Console 앱 만들기를 사람이 해요. 관리자만 ([0022](docs/plans/0022-app-release-setup.md)). 시작할 때 출시 필수 기능(앱 안 탈퇴, 약관·개인정보처리방침, Sign in with Apple, 토큰 철회) 점검표를 보여 주고, 빠진 게 있으면 [빠진 필수 기능 만들기] 로 새 스레드에서 수정 요청을 열어요. 설정 PR 뒤에는 사람이 할 일(애플 .p8 키, 서버 `.env`, 새 iOS 빌드, 스토어 URL)을 안내해요 ([0023](docs/plans/0023-release-essentials.md)).

**App Store 제출 준비**: `@파피 스토어 제출 준비해줘` (출시 준비 때도 함께) → 앱 레포 main 의 `store/app-store.json`(스토어 문구·카테고리·연령 등급·심사 정보), `store/privacy-labels.json`(개인정보 라벨 답안), `store/screenshots/` 크기, 수출 규정을 점검해요. 빠지면 [스토어 정보 초안 만들기] 로 에이전트가 코드·`legal.json` 을 읽고 초안 PR 을 만들어요. 라벨 답안은 App Store Connect 화면 순서로 보여 주고 사람이 넣어요 (애플 API 없음). 준비가 되면 [App Store Connect 에 반영] (관리자, 확인 창)이 `store/` 로 이름·부제·개인정보처리방침 URL·카테고리·연령 등급·무료 가격·편집 버전(없으면 `mobile/app.json` version 으로 만들고 수동 출시)·설명·키워드·심사 정보·스크린샷을 덮어쓰고, 처리 끝난 빌드를 버튼으로 보여 줘요. 다시 눌러도 같은 값으로 덮어써요. ([0024](docs/plans/0024-store-info-draft.md), [0025](docs/plans/0025-asc-sync.md)). 서버 `.env` `ASC_KEYS`·키 파일·`ASC_REVIEW_PHONE` 이 필요해요 (`.env.example`, `deploy/README.md`).

**App Store 심사 제출**: `@파피 심사 제출해줘` → 레포 main 과 App Store Connect 를 읽어 제출 전 검사(안 쓰는 권한의 영어 기본 문구, 빌드 연결·처리 상태, 심사 연락처, 이미 심사 중인지)를 보여 주고, 막힌 게 없으면 [심사 제출] (관리자, 확인 창)이 애플 심사에 보내요. 그 뒤 30분마다 상태를 보고 바뀌면 스레드에 알려요. 승인되면 [출시], 심사 대기·심사 중엔 [제출 취소] (둘 다 관리자, 확인 창). `@파피 심사 상태` 는 지금 상태를 알리고 지켜보기를 시작해요 (읽기만). 거절 사유 글은 애플 공식 API 에 없어 App Store Connect 링크를 줘요 ([0030](docs/plans/0030-asc-review-submit.md)). 주기는 `.env` `ASC_REVIEW_POLL_MINUTES` (기본 30, 0 이면 끔).

**권한**: 기본은 `SLACK_ALLOWED_USERS` 에 있는 사람만 앱 생성·코드 수정·배포를 할 수 있어요. `SLACK_OPEN_ACCESS=true` 면 워크스페이스 누구나 요청할 수 있고, [배포] 버튼·되돌리기·레포 연결(`/connectapp`)·삭제(`/deleteapp`)는 `SLACK_ALLOWED_USERS` 가 해요.

**기존 레포 연결**: 봇이 만들지 않은 서비스도 `/connectapp` 으로 채널에 붙일 수 있어요. Vercel 프로젝트가 연결된 레포면 프리뷰·운영 URL까지 따라가고, 아니면(Cloudflare 등) PR을 만들고 [배포] 시 기본 브랜치에 머지해 레포의 자동 배포에 맡겨요. 연결한 레포에 `/deleteapp` 을 하면 연결만 끊고 레포·배포는 그대로 둬요.

## 이슈 · Project · PR 문서

upbit-cc / upbit-cdx 에서 쓰던 "이슈가 원장, PR마다 계획 문서, Project 는 상태 보기" 방식을 모든 앱에 기본으로 넣어요. 왜 이걸 골랐는지는 [docs/plans/0001-app-issue-project-plans.md](docs/plans/0001-app-issue-project-plans.md).

- **새 앱 템플릿**: `.github/ISSUE_TEMPLATE/`(요구사항·버그 폼), `.github/pull_request_template.md`, `docs/plans/README.md`·`TEMPLATE.md`, CLAUDE.md 작업 규칙. 출시 필수 골격: `legal.json`(사업자 정보, 서버 `.env` `LEGAL_*` 에서 복사), `docs/release-essentials.md`, EC2 백엔드면 `/terms`·`/privacy`·`/account-deletion`·`/support` 페이지와 카카오·애플·구글 연결 끊기 도우미 ([0023](docs/plans/0023-release-essentials.md)). 스토어 정보 형식 `docs/store.md` ([0024](docs/plans/0024-store-info-draft.md)). 휴대폰 앱 시작 코드 `mobile-kit/`(공통 키트, 로그인·설정·탈퇴·문의·오류 화면. EC2 백엔드이고 토스 미니앱이 아닐 때): 앱을 만들 때 `mobile/` 로 옮겨 시작해요 ([0035](docs/plans/0035-app-kit-template.md)).
- **Slack 요청 1건** → 이슈(`slack-request` + 위험도 `risk:red/yellow/white` 라벨, 스레드 링크) → `docs/plans/issue-<번호>-<주제>.md` 뼈대를 파이프라인이 만들고 에이전트가 근거·결정·검증을 채움 → PR 본문에 `Closes #번호` + 문서 링크. 같은 스레드의 추가 요청은 이슈 댓글과 문서의 변경 기록에 덧붙어요. [닫기] 하면 이슈도 "계획 안 함"으로 닫혀요.
- **Project 보드**: `/newapp` 때 앱 이름으로 레포에 연결된 보드를 만들고 이슈·PR을 In Progress 로 넣어요. 머지되면 GitHub 기본 워크플로가 Done 으로 옮겨요. 개인 계정 Project 는 fine-grained PAT 로 못 만들어서 classic PAT(scope `project`, `repo`)를 `GITHUB_PROJECT_TOKEN` 에 넣어야 해요. 없으면 보드만 건너뛰어요.
- **위험도** (2026-11-28, [0005](docs/plans/0005-app-risk-labels.md)): 요청 문장의 키워드로 🔴(DB·로그인·결제·비밀값·외부 발송·삭제) / ⚪(문서·오타·테스트·정리) / 🟡(나머지)를 추정해 이슈 라벨, 계획 문서, PR 본문에 남겨요. 🔴 이면 Slack 스레드에 "[배포] 전에 기대 결과 표와 프리뷰 확인" 안내가 붙고, 에이전트는 계획 문서에 입력 → 기대 결과 표를 써요. 새 앱 레포에는 `risk:*`·`blocked` 라벨을 earnandrich 와 같은 색으로 만들어요. 연결한 기존 레포는 요청이 올 때 필요한 라벨만 만들어요.
- 이슈 생성은 `GITHUB_TOKEN` 에 **Issues: Read and write** 권한이 필요해요. 권한이 없으면 이슈 없이 `docs/plans/change-<번호>-*.md` 로 진행해요.

### pipeline 레포 자체의 작업 관리

이 레포도 earnandrich 와 같은 방식으로 관리해요 (2026-11-28, #17). 규칙 전체는 [AGENTS.md](AGENTS.md).

- **이슈**: "작업" 폼 하나(근거·범위·완료 기준·위험도·영역·선행). 라벨은 위험도 `risk:red` / `risk:yellow` / `risk:white`, 영역 `area:bot` / `area:reviewer` / `area:toss` / `area:infra` / `area:repo`, 막히면 `blocked`.
- **PR**: 한 이슈 → 한 브랜치 → 한 PR. 본문에 `Closes #이슈`, 검증, 배포 영향. CI(`npm run check` = 타입 검사 + 테스트)가 PR 마다 돌아요.
- **보드**: 레포에 연결된 Project ["pipeline" #4](https://github.com/users/SeongJinSong/projects/4) (Todo → In Progress → Done). 열린 이슈 요약은 [docs/plans/active/issues.md](docs/plans/active/issues.md).

## 앱인토스 (토스 미니앱)

PRD에서 "앱인토스로 내자", "토스 미니앱으로" 처럼 말하면 스펙의 배포 대상이 `toss` 가 되고, 같은 Next.js 앱을 웹(Vercel)과 토스 앱 미니앱 둘 다로 내요. 방식은 공식 CLI(`@apps-in-toss/web-framework` 의 `ait`)를 따라요. 근거 문서: [미니앱 테스트하기(CI/CD 명령어)](https://developers-apps-in-toss.toss.im/guide/operation/toss.md), [미니앱 등록하기](https://developers-apps-in-toss.toss.im/guide/operation/console-workspace.md), [서버 API(mTLS)](https://developers-apps-in-toss.toss.im/documentation/integration/server-api.md).

| 단계 | 누가 | 무엇을 |
|---|---|---|
| 워크스페이스 (1회) | 사람 | [콘솔](https://apps-in-toss.toss.im) 가입(토스 비즈니스, 만 19세 이상) → 워크스페이스 |
| 콘솔 MCP 로그인 (1회) | 사람 | 봇 서버에 콘솔 MCP 등록 후 토스 계정으로 로그인, `TOSS_CONSOLE_MCP=true` ([deploy/README](deploy/README.md#앱인토스-콘솔-mcp-slack-에서-콘솔-작업)). API 키(`APPS_IN_TOSS_API_KEY`)는 선택 |
| 멤버 (1회) | 사람 | 토스앱 테스트(QR·테스트 링크)는 워크스페이스 멤버만 돼요. 동업자 초대 |
| 사업자 등록 (필요할 때) | 사람 | 토스 로그인·인앱 결제·토스페이·프로모션을 쓰려면 콘솔 **내 정보**에서 먼저 |
| 앱 등록 (앱마다) | 사람 → Slack | `/newapp` 때 봇이 알려 주는 appName(=slug)으로 등록. 콘솔 **앱 +등록하기** 또는 로고 이미지를 붙여 `@파피 콘솔 <appName> 앱 만들어줘` ([실행] 확인 후. 이미지는 봇이 먼저 콘솔에 올려 아이콘으로 써요, Slack 앱에 `files:read` 권한 필요). appName 은 나중에 못 바꿔요 |
| 템플릿 | 봇 | `web/apps-in-toss.config.ts`, 정적 내보내기용 `next.config.ts`, `npm run build:ait`, 앱 레포 `docs/apps-in-toss.md` |
| 테스트 번들 (PR마다) | 봇 | PR 브랜치를 `build:ait` 로 묶어 업로드(키가 있으면 `ait deploy`, 없으면 콘솔 MCP) → 스레드에 `intoss-private://…` 테스트 링크 (`APPS_IN_TOSS_PR_UPLOADS=false` 로 끔) |
| main 번들 ([배포]) | 봇 | 머지 후 main 을 다시 빌드해 업로드하고, 콘솔에서 할 일을 스레드에 남겨요 |
| main 번들 (아무 때나) | Slack | 앱 채널에서 `@파피 콘솔 번들 올려줘` → main 을 빌드해 올리고 테스트 링크를 남겨요 |
| 검토 요청 | Slack | `@파피 콘솔 카페인 아웃 최신 번들 검토 요청해줘` → 봇이 할 일을 보여 주고 [실행]을 누르면 요청. 콘솔 **앱 출시** 화면에서 해도 돼요 |
| 출시하기 | 사람 | 승인되면 콘솔 **앱 출시**에서 **출시하기**. 콘솔 MCP 에 이 버튼이 없어요. 업로드만으로는 사용자에게 안 나가요 |
| mTLS 인증서 (서버 API 쓸 때) | 사람 | 콘솔 **개발 > mTLS 인증서**에서 앱마다 발급. 토스 로그인 토큰 교환·결제·푸시·포인트 API용. 레포가 아니라 백엔드 비밀값으로 |

- `/connectapp` 으로 붙인 기존 레포도 루트나 `web/` 에 `apps-in-toss.config.*` 가 있으면 같은 방식으로 올려요. `build:ait` 스크립트가 없으면 `npm run build` 뒤 `ait build` 를 써요.
- 빌드·업로드는 봇 서버에서 해요. 빌드는 레포 코드를 실행하므로 봇의 Slack·GitHub·Vercel 토큰과 앱인토스 키를 빼고 빈 HOME 으로 돌리고, 키는 `ait deploy --api-key` 인자로만 넘겨요 (로그·Slack 에는 `***`).
- **Slack 에서 콘솔 작업** (`TOSS_CONSOLE_MCP=true`, 관리자만): 어느 채널에서든 `@파피 콘솔 …` (`토스 콘솔 …`, `앱인토스 콘솔 …`도 됨). 예: `콘솔 앱 상태 알려줘`, `콘솔 프리랜서 세금 반려 사유 알려줘`, `콘솔 이거 먹어도 돼? v3 검토 요청해줘`, `콘솔 퇴사 버티기 이전 버전으로 롤백해줘`. 앱 채널에서 앱 이름을 빼면 그 앱이에요.
  - 봇이 서버 Claude Code 를 콘솔 MCP 도구만 쓰게 열어 돌려요 (Bash·파일 도구 없음). 조회 도구(이름이 list/get/status… 인 것)는 바로 답하고, 그 밖의 도구(만들기·검토 요청·취소·롤백·푸시 등)는 할 일을 보여 준 뒤 [실행]을 눌러야 그 도구만 열어 다시 돌려요.
  - 확인 대기 중인 작업은 메모리에만 있어 봇이 재시작되면 버튼이 만료돼요. 24시간이 지나도 만료돼요.
  - 코드 수정 에이전트는 `--strict-mcp-config` 로 이 MCP 를 못 써요 (앱 레포 코드가 토스 계정 권한에 닿지 않게).

## 안전장치

- 에이전트는 작업마다 새로 클론한 디렉터리에서만 파일을 고치고, `git push`·`gh`·`vercel`·`aws`·`terraform`·`ait deploy` 명령은 막혀 있어요. push·PR·머지·번들 업로드는 파이프라인 코드가 합니다.
- 에이전트 프로세스에는 봇의 Slack·GitHub·Vercel 토큰과 앱인토스 키를 넘기지 않고, 서버에 등록된 MCP(앱인토스 콘솔)도 열지 않아요.
- 대신 봇이 작업마다 **읽기 전용 도구**를 열어 줘요 (2026-11-30, [0006](docs/plans/0006-agent-slack-read-tools.md)). 에이전트가 Slack 메시지 링크·이번 스레드·채널 앞쪽 글·채널 목록과 이 레포의 이슈·PR 을 직접 읽어요. 그래서 "위의 조사 내용 반영해줘", "이 링크 내용이야"처럼 말해도 돼요. 토큰은 봇에만 있고, 작업이 끝나면 접속 비밀값을 회수해요. 봇이 안 들어간 공개 채널은 읽을 때 들어가요. 리뷰어 리비(Codex)도 리뷰할 때 같은 도구로 요구사항 스레드·이슈를 읽어요.
- 앱인토스 콘솔을 바꾸는 작업은 Slack [실행] 버튼(확인 대화상자 포함)을 관리자가 눌러야 일어나요.
- **자동 머지·배포** ([0033](docs/plans/0033-auto-merge-deploy.md)): 관리자(`SLACK_ALLOWED_USERS`)가 요청한 변경은 리비가 고칠 점 없다고 하고 파피가 다시 돌린 검사가 통과하면 버튼 없이 머지·서버 배포·앱 업데이트까지 해요. DB 구조·로그인·약관·배포 설정을 바꾸는 PR, 관리자가 아닌 사람이 요청하거나 보탠 PR, "PR만 올려줘"라고 한 PR 은 멈추고 [🚀 배포] 버튼을 기다려요. 리비가 꺼져 있어도 버튼을 기다려요. 끄려면 `AUTO_MERGE=false`.
- **[🚀 배포] 버튼은 관리자만** 누를 수 있어요 (`SLACK_ALLOWED_USERS` 가 비어 있으면 예전처럼 누구나, 대신 자동 머지는 안 해요).
- **묶어서 내기**: `@파피 지금까지 한 거 내줘` 라고 하면 넣을 PR, 뺄 PR, 아직 안 나간 변경, 할 일 순서를 보여 줘요. 관리자가 [이대로 내기] 를 누르면 하나씩 검사해 머지하고, 서버를 한 번 배포하고, 앱 업데이트나 새 빌드까지 한 뒤 앱 레포 `docs/ops.md` 에 적어요. 뺄 PR 은 `@파피 145번은 보류해줘`, 다시 넣을 때는 `@파피 145번 보류 풀어줘` ([0040](docs/plans/0040-bundle-release.md)).
- **심사 빌드 바꾸기**: 심사 대기 중에 새 iOS 빌드가 올라오면 심사 메모와 스크린샷을 보여 주고 [이 빌드로 심사 바꾸기] 를 띄워요. `@파피 심사 빌드 바꿔줘` 로 바로 부를 수도 있어요. 애플이 심사를 시작했으면 바꾸지 않아요.
- **되돌리기**: 앱 채널에서 관리자가 `@파피 되돌려줘` 라고 하면 마지막 머지를 되돌리는 PR 을 만들어 검사 뒤 배포해요. 스레드 안에서 말하면 그 스레드의 머지를 되돌려요. DB 변경과 이미 나간 메일·푸시는 되돌아가지 않아요.
- App Store 심사 중이면 iOS 에 닿는 앱 업데이트는 심사가 끝날 때까지 미뤄요.
- 코드 수정은 기본적으로 로컬 Claude Code 구독으로 돌아 API 비용이 들지 않아요 (구독 사용량 한도는 적용). 결과 메시지의 금액은 API로 했다면 들었을 환산 금액이에요.
- 서버에서 `AGENT_RUNNER=sdk` 로 API 종량제를 쓸 때는 작업 1건당 상한 `AGENT_MAX_BUDGET_USD` (기본 $10)가 걸려요.
- 같은 앱의 작업은 한 줄로 처리돼요 (동시에 같은 레포를 만지지 않음).
- 작업량이 큰 요청은 파피가 하위 에이전트 2~4개에게 겹치지 않는 파일 단위로 나눠 병렬로 돌리고, 결과를 직접 합쳐 빌드·테스트·문서·화면 확인을 해요. 작은 작업이나 서로 얽힌 작업은 혼자 해요. 진행 상황에 `🧩 나눠 맡김`, `↳` 로 보여요. 끄려면 `AGENT_PARALLEL=false` ([0028](docs/plans/0028-parallel-subagents.md)). 나눠 돌리면 그만큼 구독 사용량을 동시에 써요.
- 리뷰어(Codex)는 읽기 전용 샌드박스에서만 돌고, 봇 토큰을 받지 않으며, 리뷰 클론의 원격 주소에서 GitHub 토큰을 지운 뒤 실행돼요. 리뷰 ↔ 수정 자동 왕복은 `REVIEW_MAX_ROUNDS` 번까지예요.
- AWS 배포 역할은 GitHub OIDC + main 브랜치로만 맡을 수 있고, Lambda/API Gateway/DynamoDB/Logs 와 `*-api-lambda` IAM 역할로 권한이 제한돼요.

## 개발

```bash
npm run check   # 타입 검사 + 테스트 (CI와 같음)
```

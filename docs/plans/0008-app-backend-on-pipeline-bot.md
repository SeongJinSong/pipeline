# 0008 앱 백엔드를 기존 EC2(pipeline-bot) + shared-postgres 에 올리기

- 상태: 구현 (PR #36). 서버 반영은 사람이 deploy/README.md '앱 백엔드 서버 준비'대로
- 이슈: #35
- 요청: Evan, 2026-11-30 ("맥엔드 다시 구성안하고 기존 ec2와 rds 활용할꺼야", "비용이 부담이야! 실사용자가 늘어나서 부족하면 늘리고 싶어")
- 계기: 포그니(뜨개앱 "게이지 스냅") PRD 스레드에서 "기존 EC2와 RDS 써" 라고 하자 파피가 "백엔드는 Lambda + DynamoDB 로 고정이라 못 바꿔" 라고 답함.

## 목표

새 서버 비용 없이, 파피가 만드는 앱의 백엔드를 지금 있는 `pipeline-bot` EC2 와 `shared-postgres` RDS 에 올린다. 실사용자가 늘면 앱 서버만 떼어 낸다 (주소·호스트만 바꾸면 되게).

## 제안 구조

| 항목 | 지금 (Lambda 모드) | 제안 (EC2 모드) |
|---|---|---|
| 백엔드 코드 | `backend/` Lambda 핸들러 | `backend/` Node HTTP 서버 (포트는 앱마다 배정) |
| DB | DynamoDB (Terraform) | shared-postgres 에 앱별 DB + 사용자 (`<slug>`) |
| 실행 | API Gateway + Lambda | pipeline-bot 의 systemd `app-<slug>`, 리눅스 사용자 `apps` (봇 `pipeline` 과 분리), `MemoryMax` 상한 |
| 외부 주소·HTTPS | API Gateway URL | Cloudflare Tunnel (무료, 서버 포트 안 엶) → `api-<slug>.earnandrich.co.kr` |
| 배포 | main 머지 → GitHub Actions OIDC → terraform | main 머지 → 봇이 `/srv/apps/<slug>` 에 받아 빌드 → `sudo` 로 허용된 스크립트 하나로 재시작 |
| 비밀값 | GitHub Actions 시크릿 | `/srv/apps/<slug>/.env` (apps 사용자만 읽음, DATABASE_URL 등) |
| 스펙 | `needs_backend` | `needs_backend` + `backend_host: "ec2" \| "lambda"` (기본 ec2) |

## 사람이 한 번 해야 하는 것 (🔴, 확인 후)

| 입력 (누가) | 기대 결과 |
|---|---|
| Evan: Cloudflare 에서 터널 하나 만들고 토큰을 서버에 넣기 | pipeline-bot 에서 `cloudflared` 가 바깥으로만 연결, 들어오는 포트는 계속 0개 |
| Evan: `sudo bash deploy/apps-setup.sh` (새 스크립트) | `apps` 사용자, `/srv/apps`, `app-*` 재시작만 허용하는 sudoers 한 줄 |
| Evan(Mac, AWS 권한): `deploy/provision-app-db.sh <slug>` (새 스크립트) | Secrets Manager 의 dbadmin 으로 `<slug>` DB·사용자 생성, 비밀번호는 서버 `/srv/apps/<slug>/.env` 에만. 봇은 dbadmin 을 모름 |

## 봇이 하는 것 (자동)

- 출시: 템플릿에 EC2 백엔드 골격, 포트 배정, systemd 유닛·터널 라우트 등록 요청, 첫 배포
- 변경: `backend/` 가 바뀐 PR 머지 후 빌드·재시작, 헬스체크 실패 시 이전 빌드로 되돌림
- 스펙 프롬프트: 백엔드 기본값을 "기존 EC2 + shared-postgres" 로

## 위험과 줄이는 법

- **봇 토큰 노출**: 앱은 `apps` 사용자로 돌고 `/home/pipeline/pipeline/.env` 를 읽을 수 없게 한다. 봇이 쓰는 sudo 는 `app-*` 재시작 스크립트 하나만.
- **메모리 (t4g.small 2GB)**: 앱마다 `MemoryMax=256M`. 파피 작업 중 메모리가 모자라면 그때 앱 서버를 뗀다. 기준: 앱 합계가 700MB 를 넘거나 OOM 이 한 번이라도 나면.
- **DB**: 앱 사용자는 자기 DB 만. shared-postgres SG 는 이미 pipeline-bot 을 허용하므로 바꿀 것 없음.

## 나중에 앱 서버를 뗄 때

새 EC2 에 같은 `apps-setup.sh` → shared-postgres SG 에 그 서버 추가 → 터널 라우트를 새 서버로 → 봇 설정 `APPS_HOST` 만 바꿈. 앱 코드는 그대로.

## 버린 대안

- **앱 전용 EC2 지금 만들기**: 구조는 제일 깔끔하지만 월 2~3만 원. 사용자가 생기면 그때.
- **auto-trade EC2**: 911MB, 실거래 봇이 돌고 있음.
- **Vercel API 라우트에서 RDS 직접 접속**: RDS 를 인터넷에 열어야 함.
- **서버 포트 열고 Nginx + Let's Encrypt**: 들어오는 포트가 생기고 인증서 관리가 늘어남.

## 결정 (Evan, 2026-11-30)

1. 위 구조로 진행. 앱 전용 서버는 비용 때문에 실사용자가 늘면 그때.
2. 도메인: earnandrich.co.kr (새로 사지 않음). DNS 는 Cloudflare 에 있음.
3. Lambda 모드는 남겨 두고 기본값만 EC2 (`APPS_BACKEND=ec2|lambda`).

## 구현

| 무엇 | 어디 |
|---|---|
| 설정 | `APPS_BACKEND`, `APPS_DOMAIN`, `APPS_EC2_READY`, `APPS_DEPLOY_COMMAND`, `APPS_PORT_BASE` (`src/config.ts`, `.env.example`) |
| 앱 템플릿 | `templates/ec2/`: `backend/src/server.mjs`(node:http + pg), `migrate.mjs`, `migrations/001_init.sql`, CLAUDE/README 덧붙임. Lambda·Terraform 은 빠짐 |
| 출시 | `apps.backend_host='ec2'`, Vercel `NEXT_PUBLIC_API_URL=https://api-<slug>.<도메인>`, 포트 = 4100 + 앱 id, 앱 DB 만들기 안내 |
| 배포 | [배포] 머지 후 `releaseEc2Backend` → `sudo -n pipeline-app-deploy <slug> <port> <폴더>` (`src/flows/appbackend.ts`, `deploy/app-deploy.sh`) |
| 서버 준비 | `deploy/apps-setup.sh` (한 번), `deploy/provision-app-db.sh` (앱마다), `deploy/update.sh` 가 배포 스크립트 사본도 갱신 |
| 스펙 프롬프트·PRD 카드 | 백엔드 = "기존 EC2 + 공용 Postgres", 새 AWS 리소스 만들지 않음 |
| 앱 삭제 | 서버·DB 는 지우지 않고 안내만 (데이터 삭제는 사람) |

## 검증

- `npm run check`: 타입 검사 + 테스트 107개 통과 (새: EC2 템플릿 렌더, 배포 명령 인자·서버 준비 전·실패·대상 아님, backendTarget).
- 렌더한 EC2 템플릿 backend 를 로컬 Postgres 16 에 붙여 실행: `migrate` 두 번(두 번째는 건너뜀), `/health` 200, `POST /items` 201 + CORS 헤더, `GET /items`, 없는 경로 404.
- `provision-app-db.sh` 의 SQL(역할 생성·비밀번호 변경·DB 소유자·PUBLIC 접속 회수)을 로컬 Postgres 에서 실행해 확인.
- **확인 못 한 것**: `app-deploy.sh`·`apps-setup.sh` 를 실제 서버(systemd, sudoers, cloudflared)에서 돌려 보지 않았다 (`bash -n` 문법 검사만). RDS 관리자 시크릿 JSON 형식(username/password)과 `GRANT <앱> TO CURRENT_USER` 가 RDS 에서 되는지도 실제로는 확인 못 함.

## 한계

- 다른 DB(upbit_cc, upbit_cdx, postgres)는 Postgres 기본값으로 PUBLIC 에 CONNECT 가 열려 있어, 앱 사용자도 접속은 할 수 있다 (테이블 권한은 없음). 막으려면 관리자로 `REVOKE CONNECT ON DATABASE upbit_cc, upbit_cdx FROM PUBLIC;` (실거래 봇 DB 라 Evan 확인 후, 이 PR 범위 밖).
- 마이그레이션은 재시작 전에 적용되고 되돌려지지 않는다. 그래서 컬럼 추가처럼 이전 코드와도 맞는 변경만 쓴다 (앱 CLAUDE.md 에 적음).
- 같은 서버라 파피 작업이 메모리를 많이 쓰면 앱이 느려질 수 있다. 앱 합계 700MB 또는 OOM 1회면 앱 서버를 뗀다.

## 2026-12-25 DB 이름에서 `app_` 접두사 빼기

- DB·계정 이름은 앱 이름 그대로(`-` 는 `_`), 읽기 전용 계정은 `<slug>_ro`, 공용 DB 는 `common`. 운영 DB 는 이미 새 이름이다.
- 접두사가 없으면 앱이 아닌 DB·계정과 이름이 겹칠 수 있다. `deploy/db-names.sh` 가 못 쓰는 이름을 거절하고, `provision-app-db.sh` 는 이미 있는 이름인데 그 앱 `.env` 가 쓰는 것이 아니면 아무것도 바꾸지 않고 멈춘다.
- 버린 대안: 금지 목록만 두기 (목록에 빠진 DB 를 못 막음).

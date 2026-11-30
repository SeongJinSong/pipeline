# 0008 앱 백엔드를 기존 EC2(pipeline-bot) + shared-postgres 에 올리기

- 상태: 제안 (확인 전, 구현 안 함)
- 이슈: #35
- 요청: Evan, 2026-11-30 ("맥엔드 다시 구성안하고 기존 ec2와 rds 활용할꺼야", "비용이 부담이야! 실사용자가 늘어나서 부족하면 늘리고 싶어")
- 계기: 포그니(뜨개앱 "게이지 스냅") PRD 스레드에서 "기존 EC2와 RDS 써" 라고 하자 파피가 "백엔드는 Lambda + DynamoDB 로 고정이라 못 바꿔" 라고 답함.

## 목표

새 서버 비용 없이, 파피가 만드는 앱의 백엔드를 지금 있는 `pipeline-bot` EC2 와 `shared-postgres` RDS 에 올린다. 실사용자가 늘면 앱 서버만 떼어 낸다 (주소·호스트만 바꾸면 되게).

## 제안 구조

| 항목 | 지금 (Lambda 모드) | 제안 (EC2 모드) |
|---|---|---|
| 백엔드 코드 | `backend/` Lambda 핸들러 | `backend/` Node HTTP 서버 (포트는 앱마다 배정) |
| DB | DynamoDB (Terraform) | shared-postgres 에 앱별 DB + 사용자 (`app_<slug>`) |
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
| Evan(Mac, AWS 권한): `deploy/provision-app-db.sh <slug>` (새 스크립트) | Secrets Manager 의 dbadmin 으로 `app_<slug>` DB·사용자 생성, 비밀번호는 서버 `/srv/apps/<slug>/.env` 에만. 봇은 dbadmin 을 모름 |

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

## 확인받을 것

1. 위 구조로 진행해도 되는지
2. 도메인: earnandrich.co.kr (Evan 2026-11-30 제안, 새로 사지 않음). DNS 가 Cloudflare 에 있는지 확인 필요
3. Lambda 모드는 남겨 둘지 (기본값만 EC2 로) 아니면 없앨지. 제안: 남겨 둠

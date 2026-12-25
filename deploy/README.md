# 서버에 배포하기

맥 대신 상시 켜진 리눅스 서버에서 봇을 돌리는 방법. 코드는 GitHub `main` 에서 받고, 토큰(`.env`)은 서버에만 둡니다.

```
코드 수정 → PR → main 머지 ──▶ 서버: sudo bash deploy/update.sh (git pull → npm ci → 재시작)
```

## 다른 프로그램과 같은 서버라면 (예: auto-trade)

- 봇은 **전용 사용자 `pipeline`** 으로 돌아요. 코드 수정 에이전트(Claude)가 셸을 쓸 수 있어서, 같은 사용자면 다른 프로그램의 키 파일을 읽을 수 있기 때문이에요.
- systemd 설정으로 **다른 사용자의 홈 폴더는 보이지 않고**, 메모리는 최대 2GB, CPU 우선순위는 낮게 잡혀 있어요 ([`pipeline.service`](pipeline.service)).
- 서버 메모리는 여유 2GB 이상을 권장해요 (Next.js 빌드 + Claude Code).
- 다른 프로그램이 `/home` 밖(`/opt` 등)에 있다면 그 폴더 권한이 다른 사용자에게 열려 있지 않은지 확인하세요.

## 처음 설치 (한 번)

1. 맥에서 `.env` 와 설치 스크립트를 서버로 복사
   ```bash
   scp ~/pipeline/.env ~/pipeline/deploy/install.sh <서버>:/tmp/
   ```
2. 서버에서 설치 (Ubuntu/Debian, Amazon Linux 지원). 레포는 `.env` 의 `GITHUB_TOKEN` 으로 받아요.
   ```bash
   sudo useradd --create-home pipeline 2>/dev/null || true
   sudo install -o pipeline -g pipeline -m 600 /tmp/.env /home/pipeline/pipeline.env && rm /tmp/.env
   sudo bash /tmp/install.sh
   ```
3. Claude 로그인 (구독 계정)
   ```bash
   sudo -iu pipeline claude setup-token
   # 출력된 토큰을 /home/pipeline/pipeline/.env 에 추가
   #   CLAUDE_CODE_OAUTH_TOKEN=<토큰>
   ```
4. **맥 봇을 끈 뒤** 서버에서 시작 (둘 다 켜져 있으면 Slack 이벤트가 나뉘어 들어가요)
   ```bash
   sudo systemctl start pipeline
   journalctl -u pipeline -f
   ```

## 업데이트

```bash
sudo bash /home/pipeline/pipeline/deploy/update.sh
```

## 브라우저 (스크린샷 도구, docs/plans/0011)

파피·리비는 `browser_screenshot` 도구로 화면을 휴대폰 폭으로 찍어 직접 보고, 파피가 찍은 화면은 Slack 스레드에 올라가요.
- 서버 준비: `install.sh`·`update.sh` 가 `deploy/browser-setup.sh` 를 불러요. 손으로 다시 하려면 `sudo bash /home/pipeline/pipeline/deploy/browser-setup.sh`.
  Amazon Linux 2023 에는 Playwright 의 `install-deps` 가 없어서 필요한 시스템 라이브러리(atk, pango, mesa-libgbm 등)를 스크립트에 직접 적어 뒀어요.
  빠지면 `error while loading shared libraries` 로 브라우저가 바로 죽어요 (2026-12-01 실제로 겪음).
- 브라우저 본체는 봇의 `playwright-core` 버전에 맞는 chrome-headless-shell 을 `~pipeline/.cache/ms-playwright` 에 받아요. 다른 실행 파일을 쓰려면 `.env` 에 `BROWSER_EXECUTABLE=`.
- 한글·이모지 글꼴도 같이 깔아요 (`google-noto-sans-cjk-*`, 없으면 Noto Sans CJK KR 을 직접 받음). 글꼴이 없으면 스크린샷의 한글이 전부 빈칸으로 찍혀요 (2026-12-05 실제로 겪음). 확인: `fc-list :lang=ko`
- 스레드에 이미지를 올리려면 파피 Slack 앱에 **`files:write`** 권한이 있어야 해요 (api.slack.com/apps → 파피 → OAuth & Permissions → Bot Token Scopes 에 추가 → Reinstall to Workspace). 없으면 스레드에 "files:write 권한을 추가해 주세요" 라고 남아요.
- 동시에 하나만 띄우고 찍으면 바로 닫아요 (헤드리스 셸 약 150MB).

## 자주 쓰는 명령

| 할 일 | 명령 |
|---|---|
| 상태 | `systemctl status pipeline` |
| 로그 | `journalctl -u pipeline -f` |
| 재시작 | `sudo systemctl restart pipeline` |
| 멈춤 | `sudo systemctl stop pipeline` |
| 앱 출시 준비용 키 | `.env` 에 `EXPO_TOKEN`, 구글 키 파일은 `/home/pipeline/google-play-key.json` (pipeline 소유, 600) 에 두고 `GOOGLE_PLAY_KEY_FILE` 로 가리킴. 재시작 (docs/plans/0022) |
| App Store Connect 키 | App Store Connect › 사용자 및 액세스 › 통합 › App Store Connect API 에서 팀 키(앱 관리)를 만들고 `.p8` 을 `/home/pipeline/asc/AuthKey_<키ID>.p8` (pipeline 소유, 600) 에. `.env` 에 `ASC_KEYS=<키ID>:<발급자ID>`(여러 팀이면 쉼표), `ASC_REVIEW_PHONE`. 재시작 (docs/plans/0025) |
| 작업 폴더 | `.env` 에 `WORKSPACE_DIR=/home/pipeline/workspaces` |
| `.env` 수정 | `sudo -u pipeline nano /home/pipeline/pipeline/.env` 후 재시작 |

## 앱인토스 콘솔 MCP (Slack 에서 콘솔 작업)

Slack `@파피 콘솔 …` 과 API 키 없는 번들 업로드는 서버 Claude Code 에 등록한 앱인토스 콘솔 MCP 를 써요. 한 번만 등록·로그인하면 토큰 갱신은 Claude Code 가 해요. 로그인한 토스 계정 권한으로 콘솔에 접근해요.

```bash
# 1) 봇 사용자에 등록 (콜백 포트를 고정해야 2) 의 포트 포워딩이 맞아요)
ssh pipeline-bot "sudo -u pipeline -i claude mcp add --transport http --client-id mcp-gateway --callback-port 63979 -s user apps-in-toss-console https://mcp.toss.im/adapters/apps-in-toss-console/mcp"
# 2) 로그인: Mac 에서 포트를 포워딩한 채 실행 → 출력된 주소를 Mac 브라우저에서 열고 토스 계정으로 승인하면 자동으로 끝나요
ssh -t -L 63979:localhost:63979 pipeline-bot "sudo -u pipeline -i claude mcp login apps-in-toss-console"
# 3) 확인: ✔ Connected
ssh pipeline-bot "sudo -u pipeline -i claude mcp get apps-in-toss-console"
# 4) 봇에서 켜기
ssh pipeline-bot
sudo -u pipeline bash -c 'f=/home/pipeline/pipeline/.env; grep -v "^TOSS_CONSOLE_MCP=" "$f" > "$f.tmp"; echo "TOSS_CONSOLE_MCP=true" >> "$f.tmp"; chmod 600 "$f.tmp"; mv "$f.tmp" "$f"'
sudo systemctl restart pipeline
```

- 로그인이 풀리면 Slack 답에 다시 로그인하라고 나와요. 2) 만 다시 하면 돼요.
- 로고 이미지를 붙여 앱을 만들려면 Slack 앱에 `files:read` 권한이 있어야 해요 (api.slack.com/apps → 파피 → OAuth & Permissions → Bot Token Scopes 에 추가 → Reinstall). `slack-manifest.yaml` 에는 들어 있어요.
- 앱 채널에서 `@파피 콘솔 번들 올려줘` 하면 main 을 빌드해 올리고 테스트 링크를 남겨요.
- 토큰은 `/home/pipeline/.claude/` 아래(봇 사용자만 읽기)에 저장돼요. 끊으려면 `sudo -u pipeline -i claude mcp logout apps-in-toss-console`.

## 앱 백엔드 서버 준비 (한 번, docs/plans/0008)

파피가 만드는 앱의 백엔드는 이 서버(pipeline-bot)에서 돌고 DB 는 shared-postgres 를 써요. 서버 포트는 열지 않고 Cloudflare Tunnel 로 `https://api-<앱>.earnandrich.co.kr` 를 받아요. 사용자가 늘면 같은 스크립트로 앱 전용 서버를 따로 만들면 돼요.

```bash
ssh pipeline-bot
# 1) Cloudflare 로그인: 나오는 주소를 Mac 브라우저에서 열고 earnandrich.co.kr 선택 (root 에 cert.pem 이 생김)
sudo cloudflared tunnel login        # cloudflared 가 없으면 2) 를 먼저 한 번 실행하면 설치돼요
# 2) 준비: apps 사용자, /srv/apps, psql·cloudflared, 배포 스크립트(root 소유), sudoers 한 줄, 터널 서비스
sudo bash /home/pipeline/pipeline/deploy/apps-setup.sh earnandrich.co.kr pipeline-apps
# 3) 스크립트 끝에 나오는 두 줄로 봇에서 켜기 (APPS_EC2_READY=true → 재시작)
```

| 무엇이 생기나 | 어디 |
|---|---|
| 앱 실행 사용자 | `apps` (로그인 불가, 봇 홈 `/home/pipeline` 못 읽음) |
| 앱 폴더 | `/srv/apps/<앱>/releases/*`, `current`, `.env` (DB 접속 문자열, apps 만 읽음) |
| 서비스 | `app-<앱>` (메모리 기본 256MB, 앱 `backend/package.json` 의 `pipeline.memoryMax` 로 64~1024M, 127.0.0.1:41xx), `cloudflared` |
| 봇 권한 | `sudo -n /usr/local/sbin/pipeline-app-deploy` 하나만 (`/etc/sudoers.d/pipeline-apps`). '앱 상태 읽기'를 켜면 `pipeline-app-ops` 도 (`/etc/sudoers.d/pipeline-app-ops`) |

## 앱 DB 만들기 (앱마다 한 번)

출시 로그에 "앱 DB 를 만들어 주세요"가 나오면 Mac 에서 (관리자 비밀번호는 봇에 남지 않고 표준입력으로만 넘어가요):

```bash
aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿 ARN> --query SecretString --output text \
  | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/provision-app-db.sh <앱 slug>'
```

앱 이름 그대로(`-` 는 `_`) DB·사용자를 만들고 `/srv/apps/<slug>/.env` 를 써요. 다시 실행하면 앱 비밀번호만 바뀌어요. 다른 DB·계정과 이름이 겹치면 아무것도 바꾸지 않고 멈춰요 (못 쓰는 이름은 `db-names.sh`). 그다음 [배포] 머지마다 백엔드가 올라가요 (`npm install` → `migrate` → 재시작 → `/health`, 실패하면 이전 버전으로 되돌림).

| 할 일 | 명령 |
|---|---|
| 앱 로그 | `sudo journalctl -u app-<앱> -n 100` |
| 앱 재시작 | `sudo systemctl restart app-<앱>` |
| 터널 로그 | `sudo journalctl -u cloudflared -n 50` |

## 앱 상태 읽기 (docs/plans/0032)

앱 채널의 `가입자 몇 명이야?`, `서버 로그 보여줘` 를 켜요. Mac 에서 한 번, 앱을 모두 적어 실행해요 (여러 번 해도 돼요. 읽기 전용 비밀번호만 바뀌어요):

```bash
aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿 ARN> --query SecretString --output text \
  | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/ops-setup.sh ohusai pogni stringphone'
```

- 앱마다 `<slug>_ro` 계정을 만들고 `ops-setup.sh` 의 `COLUMNS` 에 적힌 날짜·번호 열만 열어요. 새 표를 세려면 거기에 더하고 다시 실행해요.
- 접속 정보는 `/etc/pipeline-apps-ro/<slug>` (root 만 읽음). 봇은 `/usr/local/sbin/pipeline-app-ops` 를 부를 뿐 접속 정보를 볼 수 없어요.
- 끄기: `sudo rm /etc/sudoers.d/pipeline-app-ops` (아래 '앱 설정 바꾸기'도 같이 꺼져요)

## 앱 설정 바꾸기 (docs/plans/0034)

앱 채널의 `서버 설정 이름=값` 은 같은 `pipeline-app-ops` 를 써요. 위 준비를 했으면 따로 할 일은 없어요.

- 바꿀 수 있는 설정과 값 모양은 `app-ops.sh` 의 `SETTINGS` 에 있어요. 비밀값·로그인·접속 주소·개인정보 수집 시작일·자동 삭제는 넣지 않아요. 더하려면 PR 로 고치고 `update.sh` 를 실행해요.
- 설정을 바꾸면 앱이 재시작돼요. `/health` 가 답하지 않으면 원래 `.env` 로 되돌려요.

## Play 비공개 테스트 업로드 (docs/plans/0034)

`GOOGLE_PLAY_KEY_FILE` 의 서비스 계정을 Play Console → 사용자 및 권한에 초대하고, 앱마다 '테스트 트랙으로 앱 출시' 권한을 줘요. 구글 클라우드 프로젝트에서 Google Play Android Developer API 도 켜져 있어야 해요. 프로덕션 출시 권한은 주지 않아요.

## 접속 로그 보안 알림 (log-watch)

Caddy 접속 로그, 서버 상태, RDS 의 CPU·메모리, CloudFront 의 월 전송량을 Slack 으로 알려요. 설치·규칙·끄는 법은 [log-watch/README.md](log-watch/README.md), Node 가 없는 작은 서버용은 [host-check/README.md](host-check/README.md), 결정은 docs/plans/0014, 0036, 0037.

## 앱 백엔드 지우기 (사람이, 데이터가 지워져요)

```bash
sudo systemctl disable --now app-<앱> && sudo rm /etc/systemd/system/app-<앱>.service && sudo systemctl daemon-reload
sudo rm -f /etc/cloudflared/proxy-port.d/<앱>   # Caddy 를 거치던 앱만 있음
sudo rm /etc/cloudflared/apps.d/<앱>   # 그다음 아무 앱이나 한 번 배포하면 config.yml 이 다시 만들어져요
sudo mv /srv/apps/<앱> /srv/apps/_deleted-<앱>-$(date +%Y%m%d)
# DB 는 백업 후 관리자로: DROP DATABASE "<앱>"; DROP ROLE "<앱>_ro"; DROP ROLE "<앱>";  (- 는 _, 앱 DB 이름이 맞는지 꼭 확인)
```

## 리뷰어 (Codex) 켜기 (선택)

두 번째 Slack 앱 + 서버 Codex 로그인이 필요해요. 순서는 [docs/REVIEWER.md](../docs/REVIEWER.md) '설정'.

## 앱인토스 API 키 넣기 (선택)

콘솔 MCP 를 쓰면 없어도 돼요. 키가 있으면 번들 업로드는 키(`ait deploy`)로 해요. 키는 앱마다 범위가 정해져 있을 수 있어요.

키를 채팅에 붙이지 말고 서버에서 직접 넣어요. 입력이 화면과 셸 기록에 남지 않아요.

```bash
ssh pipeline-bot
sudo -u pipeline bash -c 'read -rsp "앱인토스 API 키: " k; echo; f=/home/pipeline/pipeline/.env; grep -v "^APPS_IN_TOSS_API_KEY=" "$f" > "$f.tmp"; echo "APPS_IN_TOSS_API_KEY=$k" >> "$f.tmp"; chmod 600 "$f.tmp"; mv "$f.tmp" "$f"'
sudo systemctl restart pipeline
```

## 공용 데이터 (common-data)

여러 앱이 같이 쓰는 데이터(지금은 공휴일)를 `common` DB 에 하루 한 번 채워요. 앱은 읽기 전용 계정으로 읽어요. 설치·구조는 [common-data/README.md](common-data/README.md).

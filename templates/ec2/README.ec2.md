
## 백엔드 (기존 EC2 + shared-postgres)
| 항목 | 값 |
|---|---|
| API 주소 | https://api-__APP_SLUG__.__APPS_DOMAIN__ (Cloudflare Tunnel) |
| 서버 | 공용 EC2 pipeline-bot, systemd `app-__APP_SLUG__` (사용자 `apps`, 메모리 256MB) |
| DB | shared-postgres 의 `__APP_DB__` (사용자도 같은 이름) |
| 비밀값 | 서버 `/srv/apps/__APP_SLUG__/.env` (`DATABASE_URL`, `CORS_ORIGINS`) |
| 배포 | main 머지 후 파이프라인이 자동 (`deploy/app-deploy.sh` in pipeline 레포) |
| 로그 | `ssh pipeline-bot 'sudo journalctl -u app-__APP_SLUG__ -n 100'` |

DB 는 처음 한 번 사람이 만든다 (pipeline 레포 `deploy/README.md` 의 "앱 DB 만들기").

### 약관·탈퇴
- 약관 페이지: `https://api-__APP_SLUG__.__APPS_DOMAIN__/terms`, `/privacy`, `/account-deletion` (내용은 `backend/legal.json`)
- 스토어에 넣는 주소: App Store Connect 개인정보 처리방침 URL = `/privacy`, Play 계정 삭제 URL = `/account-deletion`
- 로그인을 넣으면 서버 `.env` 에 추가: `KAKAO_ADMIN_KEY`(카카오 연결 끊기), `APPLE_TEAM_ID`·`APPLE_BUNDLE_ID`·`APPLE_SIGNIN_KEY_ID`·`APPLE_SIGNIN_PRIVATE_KEY`(애플 로그인). 만드는 법은 `docs/release-essentials.md`
- 문의하기를 켜면: `VOC_SLACK_BOT_TOKEN`, `INQUIRY_SLACK_CHANNEL_ID`, `INQUIRY_FROM`(받기 시작하는 날짜). 앱 오류를 슬랙으로 받으려면 `ALERT_WEBHOOK_URL`

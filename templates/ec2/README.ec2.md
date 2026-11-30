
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

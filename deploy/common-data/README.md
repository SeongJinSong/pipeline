# common-data

여러 앱이 같이 쓰는 공용 데이터를 shared-postgres 의 `app_common` DB 에 하루 한 번 채워요. 지금은 **공휴일**만 있어요.

| 표 | 출처 | 갱신 |
|---|---|---|
| `holidays (date, name, fetched_at)` | 공공데이터포털 한국천문연구원_특일 정보 `getRestDeInfo` | 매일 06:10 KST, 올해·내년 |

- 받은 해는 정부 데이터와 똑같이 맞춰요(추가·취소·이름 변경·임시공휴일). 같은 날 공휴일 2개면 둘 다, 쉬지 않는 기념일은 빼요.
- 오류·빈 응답이면 그 해 데이터를 그대로 둬요. 올해분이 실패하면 1시간 뒤 다시(하루 최대 6번), 내년분은 다음 날 다시.
- 쓰기는 `common_data` 계정(이 timer)만, 앱은 `common_reader` 로 **읽기만** 해요.

## 앱에서 읽기

앱 `.env` 에 `COMMON_DATABASE_URL` (읽기 전용 주소, `/srv/common-data/reader.env`) 을 넣고 같은 쿼리로 읽어요.

```sql
SELECT to_char(date, 'YYYY-MM-DD') AS date, name FROM holidays WHERE date BETWEEN $1 AND $2 ORDER BY date, name;
```

## 설치 (pipeline-bot, 한 번)

```bash
sudo useradd --system --no-create-home --shell /sbin/nologin --user-group commondata
# DB·계정 (Mac 의 AWS 권한으로 관리자 비밀번호를 표준입력으로 넘김)
aws secretsmanager get-secret-value --secret-id <shared-postgres 관리자 시크릿> --query SecretString --output text \
  | ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/common-data/provision.sh'
# 코드
cd /home/pipeline/pipeline/deploy/common-data
sudo install -o root -g commondata -m 0640 holidays.mjs sync.mjs alert.mjs schema.sql package.json package-lock.json /srv/common-data/
sudo bash -c 'cd /srv/common-data && npm ci --omit=dev --no-audit --no-fund && chown -R root:commondata node_modules'
# 인증키 (화면에 안 보이게 입력)
sudo bash -c 'read -rsp "인증키: " K; echo; echo "HOLIDAY_API_KEY=$K" >> /srv/common-data/.env'
# 실패 알림 웹훅 (log-watch 와 같은 주소, 화면에 안 보이게)
sudo bash -c 'grep ^SLACK_WEBHOOK_URL= /srv/log-watch/.env | sed s/^SLACK_WEBHOOK_URL=/ALERT_WEBHOOK_URL=/ >> /srv/common-data/.env'
sudo install -o root -g root -m 0644 common-data.service common-data.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now common-data.timer
sudo systemctl start common-data && journalctl -u common-data -n 5 --no-pager
```

- `update.sh` 는 이 폴더를 갱신하지 않아요. 코드를 고치면 위 `install` 줄을 다시 실행해요.
- 올해분 받기가 실패하거나(빈 응답 포함) 작업이 죽으면 1시간 간격으로 다시 해요(처음 + 5번).
- 실패 알림: 매 실행 뒤 `ExecStopPost` 의 `alert.mjs` 가 슬랙 #monitoring-alert 에 보내요.

  | 상황 | 슬랙 |
  |---|---|
  | 성공 | 없음 |
  | 올해분 실패·빈 응답, DB 실패, 작업이 죽음 | 1건 (이유 코드만, KST 하루 1건) |
  | 같은 날 재시도도 실패 | 없음 (다음 날도 실패면 다시 1건) |
  | 실패하다 성공 | "복구" 1건 |
  | 내년분만 실패·없음 | 없음, 로그만 |
  | 슬랙 전송 실패 | 작업에 영향 없음, 로그만 |
- log-watch 의 `WATCH_UNITS` 에는 넣지 않아요. 한 번 돌고 끝나는 서비스라 정상일 때도 멈춤으로 보여 잘못된 알림이 와요.
- 알림 시험: `sudo -u commondata bash -c 'set -a; . /srv/common-data/.env; STATE_DIR=/tmp node /srv/common-data/alert.mjs'`
- 시험: `npm install && TEST_DATABASE_URL=postgres://... npm test` (DB 없이 돌리면 파싱 시험만)

## 끄기

```bash
sudo systemctl disable --now common-data.timer
```

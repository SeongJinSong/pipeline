# log-watch

Caddy 접속 로그(JSON)와 서버 상태(SSH·서비스·디스크·메모리·스왑·CPU), RDS 의 CPU·메모리, CloudFront 의 월 전송량을 보고 Slack 웹훅으로 알려요. Node 가 없거나 메모리가 작은 서버는 [host-check](../host-check/README.md) 를 써요. Node 내장 기능만 쓰고 의존성은 없어요.

## 알림 규칙

| 상태 코드 | 동작 |
|---|---|
| 5xx | 바로 알림. 같은 앱·코드·메서드·경로는 10분에 한 번, 전체는 10분에 15건까지(넘친 건수는 묶어서 1건) |
| 401/403 | 같은 앱에서 같은 IP 가 5분 동안 20회를 넘으면 알림 |
| 400/404 | 매일 9시(KST)에 상위 경로·IP 요약 |
| 2xx/3xx | 무시 |

숫자는 `.env` 로 바꿔요(`env.example`, 상한은 `MAX_5XX_ALERTS`). 쿼리 문자열·헤더는 Caddy 가 로그에 남기기 전에 지우고, Slack 에는 앱 이름·메서드·경로·상태 코드·건수·IP 만 보내요.

## 서버 상태 알림 (host-watch.js)

| 대상 | 동작 |
|---|---|
| SSH 로그인 성공 | 알림. 같은 사용자·IP 는 6시간에 한 번 |
| SSH 로그인 실패 | 같은 IP 가 10분에 10회를 넘으면 알림(1시간에 한 번), 일일 요약에 통계 |
| 서비스 | `WATCH_UNITS` 의 시스템 유닛이 멈추거나, 저절로 재시작되거나, 복구되면 알림 |
| 디스크 / 메모리 | 사용률 85% 이상 / 남은 메모리 10% 이하가 될 때와 회복될 때 |
| 스왑 | 사용률 50% 이상(`SWAP_ALERT_PCT`)이 될 때와 내려올 때. 스왑이 없는 서버는 건너뛰어요 |
| CPU | 최근 10분(`CPU_ALERT_MINUTES`) 평균이 45% 이상(`CPU_ALERT_PCT`)이 될 때와 35% 아래로 내려올 때 |

CPU 와 남은 메모리의 하루 평균·최고(최저)는 매일 9시 일일 요약에 한 줄로 들어가요.

- AWS Session Manager 로 SSH 하면 IP 가 모두 127.0.0.1 로 남아요. 접속한 곳을 구분할 수 없고, 6시간 안의 다른 접속은 알리지 않아요.
- 다른 사용자의 user 유닛은 보이지 않아요. 그런 서비스는 host-check 로 봐요.
- 끄려면 `.env` 에 `HOST_WATCH=0` 을 넣어요.

## RDS 알림 (rds-watch.js)

`.env` 의 `RDS_INSTANCE` 에 DB 인스턴스 이름을 넣으면 켜져요. 5분마다 CloudWatch 지표를 읽고 DB 에는 접속하지 않아요.

| 대상 | 동작 |
|---|---|
| CPU | 최근 10분 평균이 45% 이상(`RDS_CPU_ALERT_PCT`)이 될 때와 35% 아래로 내려올 때 |
| 남은 메모리 | 최근 10분 평균이 70MB 이하(`RDS_MEM_ALERT_MB`)가 될 때와 기준의 1.2배로 회복될 때 |
| 지표 끊김 | 15분째 못 읽으면(DB 멈춤, 권한 없음) 한 번, 다시 읽으면 한 번 |

- 서버 IAM 역할에 `cloudwatch:GetMetricData` 가 필요해요(SeongJinSong/mujuhoney-terraform, 스택 `prod/pipeline-bot`).
- 확인: `sudo -u logwatch env RDS_INSTANCE=<이름> node /srv/log-watch/rds-watch.js --once`

## CloudFront 전송량 알림 (cdn-watch.js)

`.env` 의 `CDN_DISTRIBUTIONS` 에 배포 ID 를 넣으면 켜져요(여러 개면 공백으로 구분). 1시간마다 이번 달(UTC) 합계를 읽어요.

| 대상 | 동작 |
|---|---|
| 전송량·요청 수 | 둘 중 하나라도 무료 한도의 50%, 90%, 100%를 넘으면 단계마다 한 달에 한 번. 한도는 `CDN_FREE_GB`(1000), `CDN_FREE_REQUESTS`(10,000,000) |
| 지표 끊김 | 3시간째 못 읽으면 한 번, 다시 읽으면 한 번 |

- 이번 달 합계는 매일 9시 일일 요약에 한 줄로 들어가요.
- 무료 한도는 AWS 계정 전체에 하나예요. 배포를 새로 만들면 `CDN_DISTRIBUTIONS` 에도 더해요.
- 권한은 RDS 알림과 같아요(`cloudwatch:GetMetricData`).
- 확인: `sudo -u logwatch env CDN_DISTRIBUTIONS=<배포 ID> node /srv/log-watch/cdn-watch.js --once`

## 설치

```bash
sudo useradd --system --no-create-home --shell /sbin/nologin --user-group logwatch
sudo usermod -aG systemd-journal,caddy logwatch   # 시스템 로그 전체를 읽을 수 있게 돼요. Caddy 가 없으면 caddy 는 빼요
sudo install -d -o caddy -g caddy -m 0750 /var/log/caddy
sudo install -d -o root -g logwatch -m 0750 /srv/log-watch
sudo install -o root -g logwatch -m 0640 package.json log-watch.js host-watch.js usage.js rds-watch.js cdn-watch.js /srv/log-watch/
sudo install -o root -g logwatch -m 0640 env.example /srv/log-watch/.env   # 처음 한 번만. 이미 있으면 덮어써져요
sudo install -o root -g root -m 0644 log-watch.service /etc/systemd/system/
sudo install -D -o root -g root -m 0644 caddy-group.conf /etc/systemd/system/log-watch.service.d/caddy.conf   # Caddy 가 있는 서버만
sudo systemctl daemon-reload && sudo systemctl enable --now log-watch
```

- 웹훅 주소는 서버의 `/srv/log-watch/.env` 에만 넣고 `sudo systemctl restart log-watch` 해요. 비어 있으면 알림을 journald 에만 남겨요.
- 테스트 메시지: `sudo -u logwatch node /srv/log-watch/log-watch.js --test`
- `update.sh` 는 log-watch 를 갱신하지 않아요. 코드를 고치면 위 `package.json` 과 `.js` 파일 5개를 다시 복사하고 재시작해요.

## Caddy 접속 로그 켜기

`caddy-access-log.snippet` 은 참고용이에요. 서버의 실제 `/etc/caddy` 설정은 이 레포에 없어요. 고친 뒤에는 caddy 사용자로 검사하고 reload 해요. root 로 검사하면 로그 파일이 root 소유로 생겨 Caddy 가 못 쓸 수 있어요.

```bash
sudo -u caddy env HOME=/var/lib/caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

로그는 매일 00:00 UTC(09:00 KST)와 10MB 가 찰 때 교체하고, 교체된 파일은 6일 뒤 지워요. 그래서 IP·경로는 약 7일만 남아요. 하루에 여러 번 교체되면 최근 10개까지만 남아요.

## 터널로 받는 앱 API 도 보기 (proxy-port.d)

앱 API 는 cloudflared 가 앱 포트로 바로 보내서 Caddy 로그에 안 남아요. Caddy 에 127.0.0.1 전용 포트(포그니는 8402)를 만든 다음:

```bash
sudo install -d -m 0755 /etc/cloudflared/proxy-port.d
echo 8402 | sudo tee /etc/cloudflared/proxy-port.d/<slug>
```

다음 배포 때 `pipeline-app-deploy` 가 터널 대상을 이 포트로 바꾸고 cloudflared 를 재시작해요. 파일이 없는 앱은 앱 포트로 바로 가요. Caddy 를 거치는 앱은 Caddy 가 멈추면 같이 멈춰요.

## 끄기

```bash
sudo systemctl disable --now log-watch
```

접속 로그까지 끄려면 Caddy 설정에서 `import access_log` 줄을 지우고 reload 해요.

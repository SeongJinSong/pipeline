# log-watch

Caddy 접속 로그(JSON)를 읽어 보안 관련 이벤트를 Slack 웹훅으로 보내요. Node 내장 기능만 쓰고 의존성은 없어요.

## 알림 규칙

| 상태 코드 | 동작 |
|---|---|
| 5xx | 바로 알림. 같은 앱·코드·메서드·경로는 10분에 한 번, 전체는 10분에 15건까지(넘친 건수는 묶어서 1건) |
| 401/403 | 같은 앱에서 같은 IP 가 5분 동안 20회를 넘으면 알림 |
| 400/404 | 매일 9시(KST)에 상위 경로·IP 요약 |
| 2xx/3xx | 무시 |

숫자는 `.env` 로 바꿔요(`env.example`, 상한은 `MAX_5XX_ALERTS`). 쿼리 문자열·헤더는 Caddy 가 로그에 남기기 전에 지우고, Slack 에는 앱 이름·메서드·경로·상태 코드·건수·IP 만 보내요.

## 설치

```bash
sudo useradd --system --no-create-home --shell /sbin/nologin --user-group logwatch
sudo usermod -aG caddy logwatch
sudo install -d -o caddy -g caddy -m 0750 /var/log/caddy
sudo install -d -o root -g logwatch -m 0750 /srv/log-watch
sudo install -o root -g logwatch -m 0640 log-watch.js /srv/log-watch/
sudo install -o root -g logwatch -m 0640 env.example /srv/log-watch/.env   # 처음 한 번만. 이미 있으면 덮어써져요
sudo install -o root -g root -m 0644 log-watch.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now log-watch
```

- 웹훅 주소는 서버의 `/srv/log-watch/.env` 에만 넣고 `sudo systemctl restart log-watch` 해요. 비어 있으면 알림을 journald 에만 남겨요.
- 테스트 메시지: `sudo -u logwatch node /srv/log-watch/log-watch.js --test`
- `update.sh` 는 log-watch 를 갱신하지 않아요. 코드를 고치면 `log-watch.js` 를 다시 복사하고 재시작해요.

## Caddy 접속 로그 켜기

`caddy-access-log.snippet` 은 참고용이에요. 서버의 실제 `/etc/caddy` 설정은 이 레포에 없어요. 고친 뒤에는 caddy 사용자로 검사하고 reload 해요. root 로 검사하면 로그 파일이 root 소유로 생겨 Caddy 가 못 쓸 수 있어요.

```bash
sudo -u caddy env HOME=/var/lib/caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

로그는 10MB 마다 교체하고, 교체된 파일은 5개·7일까지 남겨요. 지금 쓰는 파일은 10MB 가 찰 때까지 남으니, 방문이 적은 사이트의 IP·경로는 7일보다 오래 남을 수 있어요.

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

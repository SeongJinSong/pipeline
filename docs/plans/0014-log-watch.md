# 0014 접속 로그 보안 알림 (log-watch)

- 작성 2026-12-19 · 위험도 🔴 (운영 서버, Slack 발송)

## 목표·근거
- 서버에 접속 로그가 없어서 5xx 나 로그인 무차별 대입을 알 방법이 없었다.

## 결정
- Caddy 접속 로그를 앱별 파일로 남기고, 별도 서비스 `log-watch`(전용 사용자, 메모리 96M)가 읽어 Slack 웹훅으로 보낸다. 규칙은 `deploy/log-watch/README.md`.
- 쿼리 문자열과 헤더는 로그 파일에도 남기지 않는다. 로그인 코드·토큰·연락처가 섞일 수 있고 알림에는 필요 없다.
- 터널로 받는 앱 API 는 `/etc/cloudflared/proxy-port.d/<slug>` 에 Caddy 포트를 적으면 Caddy 를 거친다. `app-deploy.sh` 가 이 파일을 읽어서 다시 배포해도 유지된다.
- 로그는 매일 교체하고 6일 뒤 지워서 약 7일만 남긴다. 크기(10MB)로만 교체하면 방문이 적은 사이트의 기록이 7일보다 오래 남는다.
- 서버 상태(SSH·서비스·디스크·메모리)도 알린다. Node 가 있는 서버는 `log-watch` 안의 `host-watch.js`, Node 가 없고 메모리가 작은 서버는 1분마다 잠깐 도는 Python `deploy/host-check` 를 쓴다.

## 버린 대안
- 작은 서버에 Node 를 설치해 같은 코드를 쓰기: 상주 메모리가 약 60MB 늘고, 다른 사용자의 user 유닛은 `systemctl show` 로 보이지 않아 잘못된 알림이 온다. host-check 는 cgroup 파일로 본다.
- 터널 대상만 손으로 바꾸기: 다음 배포 때 `app-deploy.sh` 가 앱 포트로 되돌려 감시가 조용히 멈춘다.
- `/srv/apps/log-watch` 에 설치: `/srv/apps` 는 apps 사용자만 들어갈 수 있다. 권한을 넓히지 않고 `/srv/log-watch` 로 했다.

## 한계·위험
- 서비스가 떠 있는지만 본다. 켜져 있지만 일을 멈춘 상태와 서버 자체가 꺼진 것은 알 수 없다.
- Session Manager 로 들어온 SSH 는 IP 가 127.0.0.1 이라 접속한 곳을 구분할 수 없다.
- Caddy 를 거치는 앱은 Caddy 가 멈추면 같이 멈춘다.
- 서버의 Caddy 설정은 이 레포에 없다.

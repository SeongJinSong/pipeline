#!/usr/bin/env bash
# 앱 백엔드를 이 서버에 배포한다 (docs/plans/0008). 봇(pipeline)이 sudo 로 이 스크립트만 부를 수 있다.
# apps-setup.sh 가 /usr/local/sbin/pipeline-app-deploy 로 복사한다 (봇이 고칠 수 없게 root 소유).
#
#   pipeline-app-deploy <slug> <port> <backend 폴더>
#
# 1) 받은 backend/ 를 /srv/apps/<slug>/releases/<시각> 에 복사 (apps 사용자 소유)
# 2) apps 사용자로 npm install --omit=dev, migrate
# 3) current 를 새 릴리스로 바꾸고 systemd app-<slug> 재시작 → /health 확인
# 4) 실패하면 이전 릴리스로 되돌리고 실패로 끝냄
# 5) Cloudflare Tunnel 에 api-<slug>.<도메인> → 127.0.0.1:<port> 등록 (처음 한 번)
set -euo pipefail

die() { echo "❌ $*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "root 로 실행해야 해요 (sudo)"
[[ $# -eq 3 ]] || die "사용법: pipeline-app-deploy <slug> <port> <backend 폴더>"

SLUG=$1 PORT=$2 SRC_IN=$3
[[ $SLUG =~ ^[a-z0-9][a-z0-9-]{0,40}$ ]] || die "slug 형식이 아니에요: $SLUG"
[[ $PORT =~ ^[0-9]{4}$ ]] && (( PORT >= 4100 && PORT <= 4999 )) || die "포트는 4100~4999: $PORT"

CONF=/etc/pipeline-apps.conf
[[ -f $CONF ]] || die "$CONF 가 없어요. deploy/apps-setup.sh 를 먼저 실행해 주세요"
# shellcheck source=/dev/null
source "$CONF" # APPS_DOMAIN, TUNNEL_NAME, BOT_HOME
SRC=$(realpath -e "$SRC_IN") || die "폴더가 없어요: $SRC_IN"
[[ $SRC == "$BOT_HOME"/* ]] || die "봇 작업 폴더($BOT_HOME) 밖은 배포하지 않아요: $SRC"
[[ -f $SRC/package.json ]] || die "package.json 이 없어요: $SRC"

APP=/srv/apps/$SLUG
[[ -f $APP/.env ]] || die "$APP/.env 가 없어요. 먼저 앱 DB 를 만들어 주세요 (deploy/README.md '앱 DB 만들기')"
NODE=$(command -v node) || die "node 가 없어요"
NPM=$(command -v npm) || die "npm 이 없어요"
UNIT=app-$SLUG
REL=$APP/releases/$(date +%Y%m%d-%H%M%S)

install -d -o apps -g apps -m 750 "$APP/releases"
rsync -a --delete --exclude node_modules --exclude .env "$SRC/" "$REL/"
chown -R apps:apps "$REL"

as_apps() { sudo -u apps env HOME="$APP" npm_config_cache="$APP/.npm" "$@"; }
cd "$REL" # apps 사용자가 읽을 수 있는 곳에서 실행 (봇 홈은 apps 가 못 읽음)
if [[ -f package-lock.json ]]; then
  as_apps "$NPM" ci --omit=dev --no-audit --no-fund >/dev/null
else
  as_apps "$NPM" install --omit=dev --no-audit --no-fund >/dev/null
fi
# 마이그레이션은 재시작 전에. 되돌려도 DB 는 그대로이므로 마이그레이션은 이전 코드와도 맞게 (컬럼 추가 위주) 쓴다
if [[ -f src/migrate.mjs ]]; then
  as_apps "$NODE" --env-file="$APP/.env" src/migrate.mjs
fi

# 메모리 상한: 기본 256M. 앱이 backend/package.json 의 "pipeline": { "memoryMax": "640M" } 로 올릴 수 있다
# (예: claude -p 를 부르는 앱, docs/plans/0009). 앱 레포가 정하는 값이라 64M~1024M 만 받는다.
MEM=$("$NODE" -e 'try{const m=require(process.argv[1]).pipeline?.memoryMax;process.stdout.write(typeof m==="string"?m:"")}catch{}' "$REL/package.json")
if [[ $MEM =~ ^([0-9]{2,4})M$ ]] && (( BASH_REMATCH[1] >= 64 && BASH_REMATCH[1] <= 1024 )); then
  :
else
  [[ -n $MEM ]] && echo "⚠️ pipeline.memoryMax 값($MEM)이 64M~1024M 가 아니라 256M 로 둡니다" >&2
  MEM=256M
fi

cat > "/etc/systemd/system/$UNIT.service" <<UNITEOF
[Unit]
Description=pipeline app backend $SLUG
After=network-online.target

[Service]
User=apps
Group=apps
WorkingDirectory=$APP/current
EnvironmentFile=$APP/.env
Environment=PORT=$PORT NODE_ENV=production
ExecStart=$NODE src/server.mjs
Restart=on-failure
RestartSec=3
MemoryMax=$MEM
CPUWeight=50
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=$APP

[Install]
WantedBy=multi-user.target
UNITEOF

PREV=$(readlink "$APP/current" 2>/dev/null || true)
switch_to() { ln -sfn "$1" "$APP/current.new" && mv -T "$APP/current.new" "$APP/current"; }
healthy() {
  for _ in $(seq 1 20); do
    curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

switch_to "$REL"
systemctl daemon-reload
systemctl enable "$UNIT" >/dev/null 2>&1
systemctl restart "$UNIT"
if ! healthy; then
  journalctl -u "$UNIT" -n 30 --no-pager >&2 || true
  if [[ -n $PREV && -d $PREV ]]; then
    switch_to "$PREV"
    systemctl restart "$UNIT"
    die "새 버전이 /health 에 답하지 않아 이전 버전($(basename "$PREV"))으로 되돌렸어요"
  fi
  die "첫 버전이 /health 에 답하지 않아요"
fi

# 오래된 릴리스 정리 (최근 3개만)
ls -1dt "$APP"/releases/*/ 2>/dev/null | tail -n +4 | xargs -r rm -rf

# Cloudflare Tunnel 라우트 (apps-setup.sh 가 만든 config.head.yml + apps.d/* → config.yml)
HOST="api-$SLUG.$APPS_DOMAIN"
ENTRY=/etc/cloudflared/apps.d/$SLUG
# 접속 로그용으로 Caddy 를 거치는 앱은 proxy-port.d/<slug> 에 Caddy 포트를 적어 둔다
ROUTE_PORT=$PORT
PROXY_FILE=/etc/cloudflared/proxy-port.d/$SLUG
if [[ -f $PROXY_FILE ]]; then
  ROUTE_PORT=$(<"$PROXY_FILE")
  [[ $ROUTE_PORT =~ ^[0-9]{4}$ ]] || die "프록시 포트가 잘못됐어요: $PROXY_FILE"
fi
WANT=$(printf '  - hostname: %s\n    service: http://127.0.0.1:%s\n' "$HOST" "$ROUTE_PORT")
if [[ -d /etc/cloudflared/apps.d && "$(cat "$ENTRY" 2>/dev/null)" != "$WANT" ]]; then
  printf '%s\n' "$WANT" > "$ENTRY"
  { cat /etc/cloudflared/config.head.yml; echo "ingress:"; cat /etc/cloudflared/apps.d/*; echo "  - service: http_status:404"; } \
    > /etc/cloudflared/config.yml.new
  cloudflared tunnel --config /etc/cloudflared/config.yml.new ingress validate >/dev/null
  mv /etc/cloudflared/config.yml.new /etc/cloudflared/config.yml
  cloudflared tunnel route dns "$TUNNEL_NAME" "$HOST" >/dev/null 2>&1 || true # 이미 있으면 실패해도 됨
  systemctl restart cloudflared
fi

echo "ok $(basename "$REL") https://$HOST"

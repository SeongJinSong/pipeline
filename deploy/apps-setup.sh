#!/usr/bin/env bash
# 앱 백엔드를 이 서버(pipeline-bot)에 올릴 준비를 한다 (docs/plans/0008). 한 번만, 사람이 실행한다.
#
#   sudo bash /home/pipeline/pipeline/deploy/apps-setup.sh <도메인> [터널 이름]
#   예) sudo bash .../apps-setup.sh earnandrich.co.kr pipeline-apps
#
# 하는 일: apps 사용자·/srv/apps, rsync·psql·cloudflared 설치, 배포 스크립트를 root 소유로 복사,
#          봇에게 그 스크립트 하나만 sudo 허용, Cloudflare Tunnel 만들고 서비스로 등록.
# 서버 포트는 열지 않는다 (cloudflared 는 바깥으로만 연결).
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }
DOMAIN=${1:?도메인을 주세요 (예: earnandrich.co.kr)}
TUNNEL=${2:-pipeline-apps}
PIPELINE_USER=${PIPELINE_USER:-pipeline}
BOT_HOME=/home/$PIPELINE_USER
REPO=$BOT_HOME/pipeline

# 1) 사용자·폴더
id apps >/dev/null 2>&1 || useradd --system --home-dir /srv/apps --shell /sbin/nologin apps
install -d -o apps -g apps -m 750 /srv/apps

# 2) 도구
PM=$(command -v dnf || command -v yum || true)
if [[ -n $PM ]]; then
  $PM install -y rsync >/dev/null
  command -v psql >/dev/null || $PM install -y postgresql17 >/dev/null 2>&1 || $PM install -y postgresql16 >/dev/null 2>&1 || $PM install -y postgresql15
  if ! command -v cloudflared >/dev/null; then
    arch=$(uname -m); [[ $arch == aarch64 ]] || arch=x86_64
    $PM install -y "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}.rpm"
  fi
else
  apt-get update -y && apt-get install -y rsync postgresql-client
  command -v cloudflared >/dev/null || { echo "cloudflared 를 설치해 주세요: https://pkg.cloudflare.com"; exit 1; }
fi

# 3) 설정·배포 스크립트 (봇이 고칠 수 없게 root 소유)
cat > /etc/pipeline-apps.conf <<CONF
APPS_DOMAIN=$DOMAIN
TUNNEL_NAME=$TUNNEL
BOT_HOME=$BOT_HOME
CONF
chmod 644 /etc/pipeline-apps.conf
install -o root -g root -m 755 "$REPO/deploy/app-deploy.sh" /usr/local/sbin/pipeline-app-deploy
echo "$PIPELINE_USER ALL=(root) NOPASSWD: /usr/local/sbin/pipeline-app-deploy" > /etc/sudoers.d/pipeline-apps
chmod 440 /etc/sudoers.d/pipeline-apps
visudo -cf /etc/sudoers.d/pipeline-apps >/dev/null

# 4) Cloudflare Tunnel
if [[ ! -f /root/.cloudflared/cert.pem ]]; then
  echo
  echo "👉 Cloudflare 로그인이 필요해요. 아래를 실행하고, 나오는 주소를 Mac 브라우저에서 열어 $DOMAIN 을 고른 뒤 이 스크립트를 다시 실행하세요."
  echo "   sudo cloudflared tunnel login"
  exit 2
fi
cloudflared tunnel info "$TUNNEL" >/dev/null 2>&1 || cloudflared tunnel create "$TUNNEL"
TUNNEL_ID=$(cloudflared tunnel info "$TUNNEL" 2>/dev/null | grep -oE '[0-9a-f]{8}-[0-9a-f-]{27}' | head -1)
[[ -n $TUNNEL_ID ]] || { echo "터널 ID 를 찾지 못했어요"; exit 1; }
install -d -m 755 /etc/cloudflared /etc/cloudflared/apps.d
install -m 600 "/root/.cloudflared/$TUNNEL_ID.json" /etc/cloudflared/tunnel.json
cat > /etc/cloudflared/config.head.yml <<HEAD
tunnel: $TUNNEL_ID
credentials-file: /etc/cloudflared/tunnel.json
HEAD
if [[ ! -f /etc/cloudflared/config.yml ]]; then
  { cat /etc/cloudflared/config.head.yml; echo "ingress:"; cat /etc/cloudflared/apps.d/* 2>/dev/null || true; echo "  - service: http_status:404"; } > /etc/cloudflared/config.yml
fi
systemctl is-enabled cloudflared >/dev/null 2>&1 || cloudflared service install
systemctl restart cloudflared

echo
echo "✅ 준비 끝. 봇에서 켜기:"
echo "   sudo -u $PIPELINE_USER bash -c 'f=$REPO/.env; grep -v \"^APPS_EC2_READY=\" \"\$f\" > \"\$f.tmp\"; echo APPS_EC2_READY=true >> \"\$f.tmp\"; chmod 600 \"\$f.tmp\"; mv \"\$f.tmp\" \"\$f\"'"
echo "   sudo systemctl restart pipeline"

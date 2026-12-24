#!/usr/bin/env bash
# main 의 최신 코드를 받아 봇을 재시작한다:  sudo bash /home/pipeline/pipeline/deploy/update.sh
set -euo pipefail
PIPELINE_USER="${PIPELINE_USER:-pipeline}"
APP_DIR="/home/${PIPELINE_USER}/pipeline"
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }

GITHUB_TOKEN=$(grep -E '^GITHUB_TOKEN=' "$APP_DIR/.env" | cut -d= -f2-)
AUTH=(-c "credential.helper=" -c "credential.helper=!f() { echo username=x-access-token; echo password=\$PIPELINE_GH_TOKEN; }; f")

before=$(sudo -u "$PIPELINE_USER" git -C "$APP_DIR" rev-parse --short HEAD)
sudo -u "$PIPELINE_USER" env PIPELINE_GH_TOKEN="$GITHUB_TOKEN" git -C "$APP_DIR" "${AUTH[@]}" pull --ff-only
after=$(sudo -u "$PIPELINE_USER" git -C "$APP_DIR" rev-parse --short HEAD)

if [[ "$before" == "$after" ]]; then
  echo "이미 최신이에요 ($after)."
  exit 0
fi
sudo -u "$PIPELINE_USER" git -C "$APP_DIR" log --oneline "$before..$after"
sudo -u "$PIPELINE_USER" bash -lc "cd '$APP_DIR' && npm ci"
# 스크린샷용 헤드리스 Chromium (빠진 라이브러리·새 playwright-core 버전의 브라우저만 받는다)
bash "$APP_DIR/deploy/browser-setup.sh" || echo "⚠️ 브라우저 준비에 실패했어요. 봇은 그대로 재시작해요 (스크린샷 도구만 안 됨)."
# 앱 백엔드 배포 스크립트를 쓰는 서버면 root 소유 사본도 최신으로 (docs/plans/0008)
if [[ -f /usr/local/sbin/pipeline-app-deploy ]]; then
  install -o root -g root -m 755 "$APP_DIR/deploy/app-deploy.sh" /usr/local/sbin/pipeline-app-deploy
fi
# 앱 상태 읽기 스크립트를 쓰는 서버면 같이 최신으로 (docs/plans/0032)
if [[ -f /usr/local/sbin/pipeline-app-ops ]]; then
  install -o root -g root -m 755 "$APP_DIR/deploy/app-ops.sh" /usr/local/sbin/pipeline-app-ops
fi
systemctl restart pipeline
echo "✅ $before → $after 로 업데이트하고 재시작했어요. 로그: journalctl -u pipeline -f"

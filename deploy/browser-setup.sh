#!/usr/bin/env bash
# 파피·리비의 스크린샷 도구(browser_screenshot)가 쓰는 헤드리스 Chromium 을 준비한다 (docs/plans/0011).
#   sudo bash /home/pipeline/pipeline/deploy/browser-setup.sh
# install.sh·update.sh 가 부른다. 여러 번 돌려도 된다 (빠진 것만 설치).
set -euo pipefail
PIPELINE_USER="${PIPELINE_USER:-pipeline}"
APP_DIR="${APP_DIR:-/home/${PIPELINE_USER}/pipeline}"
[[ $EUID -eq 0 ]] || { echo "sudo 로 실행해주세요"; exit 1; }

# 1) 시스템 라이브러리. Amazon Linux 2023(arm64)에는 Playwright 의 install-deps 가 없어서 직접 고른 목록이다.
#    2026-12-01 pipeline-bot 에서 이 목록으로 chrome-headless-shell·chromium 둘 다 ldd 빠진 것 0개, 서비스 샌드박스에서 스크린샷 확인.
RPM_PKGS=(nss nspr atk at-spi2-atk at-spi2-core cups-libs libdrm libxkbcommon libX11 libxcb libXext libXcomposite
  libXdamage libXfixes libXrandr libxshmfence mesa-libgbm pango cairo alsa-lib)
if command -v dnf >/dev/null || command -v yum >/dev/null; then
  PM=$(command -v dnf || command -v yum)
  missing=()
  for p in "${RPM_PKGS[@]}"; do rpm -q "$p" >/dev/null 2>&1 || missing+=("$p"); done
  if ((${#missing[@]})); then
    echo "브라우저 라이브러리 설치: ${missing[*]}"
    "$PM" install -y "${missing[@]}"
  fi
elif command -v apt-get >/dev/null; then
  (cd "$APP_DIR" && npx --yes playwright-core install-deps chromium-headless-shell)
else
  echo "⚠️ dnf/apt 를 찾지 못해 브라우저 라이브러리를 건너뛰어요. 스크린샷 도구가 실패할 수 있어요."
fi

# 2) 브라우저 본체: 봇의 playwright-core 버전에 맞는 chrome-headless-shell 을 봇 사용자 홈(~/.cache/ms-playwright)에
sudo -u "$PIPELINE_USER" bash -lc "cd '$APP_DIR' && npx playwright-core install chromium-headless-shell"
echo "✅ 헤드리스 Chromium 준비 끝"

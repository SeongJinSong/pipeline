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

# 1-1) 글꼴. 서버에 한글(CJK)·이모지 글꼴이 없으면 스크린샷의 한글이 전부 빈칸·□ 로 찍힌다 (2026-12-05 #1_구천동벌꿀 PR #70).
#      배포판마다 패키지 이름이 달라 있는 것을 고르고, 그래도 한글 글꼴이 없으면 Noto Sans CJK KR 을 직접 받는다.
if command -v dnf >/dev/null || command -v yum >/dev/null; then
  PM=$(command -v dnf || command -v yum)
  rpm -q fontconfig >/dev/null 2>&1 || "$PM" install -y fontconfig
  for p in google-noto-sans-cjk-ttc-fonts google-noto-sans-cjk-fonts google-noto-sans-kr-fonts google-noto-emoji-color-fonts google-noto-sans-fonts; do
    rpm -q "$p" >/dev/null 2>&1 && continue
    "$PM" install -y "$p" >/dev/null 2>&1 && echo "글꼴 설치: $p" || true
  done
elif command -v apt-get >/dev/null; then
  apt-get install -y fontconfig fonts-noto-cjk fonts-noto-color-emoji >/dev/null || true
fi
if command -v fc-list >/dev/null && [[ -z "$(fc-list :lang=ko family)" ]]; then
  echo "한글 글꼴 패키지가 없어 Noto Sans CJK KR 을 직접 받아요"
  FONT_DIR=/usr/local/share/fonts/noto-cjk-kr
  mkdir -p "$FONT_DIR"
  for w in Regular Bold; do
    curl -fsSL -o "$FONT_DIR/NotoSansCJKkr-$w.otf" \
      "https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/Korean/NotoSansCJKkr-$w.otf"
  done
  fc-cache -f >/dev/null
fi
if command -v fc-list >/dev/null && [[ -n "$(fc-list :lang=ko family)" ]]; then
  echo "✅ 한글 글꼴: $(fc-list :lang=ko family | head -1)"
else
  echo "⚠️ 한글 글꼴을 찾지 못했어요. 스크린샷의 한글이 깨져 보일 수 있어요."
fi

# 2) 브라우저 본체: 봇의 playwright-core 버전에 맞는 chrome-headless-shell 을 봇 사용자 홈(~/.cache/ms-playwright)에
sudo -u "$PIPELINE_USER" bash -lc "cd '$APP_DIR' && npx playwright-core install chromium-headless-shell"
echo "✅ 헤드리스 Chromium 준비 끝"

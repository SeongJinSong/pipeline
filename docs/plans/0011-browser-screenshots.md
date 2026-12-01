# 0011 작업 서버 브라우저로 휴대폰 화면 찍기

- Issue: #41 · 작성 2026-12-01 · 위험도 🔴 (운영 서버 패키지 설치, Slack 권한 추가)

## 목표·근거
- #6_포그니 PR #9 스레드(2026-12-01)에서 파피와 리비가 매번 "휴대폰 화면은 직접 보지 못했어요(작업 서버에서 브라우저가 뜨지 않아요)"라고 했다.
  요청은 대부분 화면 문제(머리말 글자 끊김, 배지, 촬영 예시 그림)였는데 고친 결과를 아무도 눈으로 확인하지 못했다.
- 서버 진단: 파피가 받아 둔 Playwright Chromium(1255, arm64)은 `~/.cache/ms-playwright` 에 있었지만, 시스템 라이브러리 12개
  (atk, pango, mesa-libgbm, libxkbcommon, alsa-lib 등)가 없어 실행 즉시 `error while loading shared libraries` 로 죽었다.
  ProtectHome=tmpfs 는 문제가 아니었다 (BindPaths 로 봇 홈은 보인다).
- Joy 님은 비공개 GitHub PR 과 Vercel 프리뷰(로그인 필요)를 열 수 없어 결과를 못 봤다. Evan: 스크린샷을 스레드에 올리면 좋겠다.

## 결정
| 무엇 | 어떻게 |
|---|---|
| 서버 준비 | `deploy/browser-setup.sh` (install.sh·update.sh 가 부름): AL2023 은 `playwright install-deps` 가 없어 dnf 목록을 직접 적음. apt 계열은 install-deps. 그다음 봇 사용자로 `npx playwright-core install chromium-headless-shell` |
| 도구 | 도구 서버(0006)에 `browser_screenshot(url, device=mobile\|desktop, full_page, wait_ms)`. 기본 390×844 @2x, 한국어·서울 시간. JPEG 로 MCP image 를 돌려준다 |
| 파피 | 시스템 프롬프트: 화면을 바꿨으면 dev 서버를 띄워 `http://localhost:<포트>` 를 찍어 보고, 고치면 다시 찍는다. 안 뜨면 봤다고 쓰지 않는다 |
| Slack 에 올리기 | grant 마다 찍은 화면을 모아(같은 화면은 마지막 것, 최대 6장) 작업이 끝나면 스레드에 `files.uploadV2`. 리뷰 예약 전에 올려서 리비가 `slack_read_image` 로 본다 |
| 리비 | 같은 도구로 공개 주소(운영)를 찍어 비교 가능. 스레드의 📱 스크린샷으로 수정 후 화면 확인 |

- 브라우저는 봇 프로세스(node) 안에서 `playwright-core` 로 띄우고 한 번에 하나, 찍으면 바로 닫는다 (headless shell ≈150MB, 봇 MemoryMax 2G).
- 주소는 http(s) 만. 사설망·링크로컬·메타데이터(169.254.169.254 등)는 처음 주소와 페이지 안의 모든 요청(route)에서 막는다.
  파피는 Bash 가 있어 새 권한이 아니지만, 리비(Codex)는 셸 네트워크가 막혀 있어 봇 프로세스의 네트워크를 그대로 넘기지 않기 위해서다. localhost 는 dev 서버 때문에 허용 (도구 서버 자체는 Bearer 없이는 401).
- Slack 앱 권한 `files:write` 추가 (manifest). 없으면 스레드에 권한 안내만 남기고 작업은 그대로 끝난다.

## 버린 대안
- 에이전트가 Bash 로 `npx playwright screenshot` 을 직접 실행: 리비는 못 쓰고, 찍은 화면을 Slack 에 올리려면 봇이 파일 위치를 알아야 한다. playwright 버전과 받아 둔 브라우저 버전이 어긋나기 쉽다.
- Vercel 프리뷰 보호 우회(automation bypass 비밀값): 비밀값이 하나 더 늘고, dev 서버 스크린샷 + Slack 업로드로 Joy 님 문제도 풀린다.
- 서버에 GUI 브라우저(Xvfb): 메모리만 더 든다.

## 검증
- `npm run check` (test/browser.test.ts: 주소 차단, 모으기, 실제 headless shell 로 로컬 페이지 촬영 — 이 테스트는 `BROWSER_EXECUTABLE` 이 있을 때만).
- 클라우드에서 chromium-headless-shell 1243 으로 실제 촬영 성공 (JPEG, 제목·HTTP 200).
- pipeline-bot(2026-12-01): 위 dnf 목록 설치 후 서비스와 같은 샌드박스(User=pipeline, ProtectSystem/ProtectHome/BindPaths/PrivateTmp/NoNewPrivileges, MemoryMax=2G)에서 chrome-headless-shell·chromium 둘 다 스크린샷 성공, ldd 빠진 것 0개.

## 한계·위험
- 백엔드가 필요한 화면은 dev 서버만으로는 데이터가 비어 보인다. 운영 API 를 부르게 하면 운영 데이터가 바뀔 수 있어 막지 않되 프롬프트로 "API 없이 보이는 상태까지만" 이라고 했다.
- 찍은 화면이 Slack 채널에 남는다 (앱 채널 멤버만 봄). 개인 정보가 보이는 화면은 찍지 않게 하는 장치는 없다.
- Codex(리비)가 MCP 이미지 결과를 모델에 넘기는지는 아직 확인 못 함 (0010 과 같음).

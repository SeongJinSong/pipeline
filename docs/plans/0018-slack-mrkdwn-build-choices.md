# 0018 Slack 글 형식 맞추기 · 앱 빌드 대상 고르기 (iOS·Android)

- Issue: #64 · 작성 2026-12-20 · 위험도 🟡 (봇 동작·Slack 문구)

## 목표·근거
- 파피·리비의 요약은 에이전트가 GitHub Markdown(`**굵게**`, `[글자](url)`, `## 제목`)으로 쓴다. Slack 은 이 문법을 몰라서 별표가 그대로 보였다 (Evan, 2026-12-20 스크린샷).
- Evan: "슬랙으로 모든 개발을 다 할 수 있게". TestFlight·iOS·Android 빌드처럼 고를 게 여러 개면 버튼으로 골라 누르고 싶다.

## 결정
- `slackNotifier` 가 올리고 고치는 모든 글(`text` 와 blocks 의 `mrkdwn`)을 `toSlackMrkdwn` 으로 바꾼다: `**x**`·`__x__` → `*x*`, `[글자](url)` → `<url|글자>`, `# 제목` → `*제목*`, `~~x~~` → `~x~`, `- 항목` → `• 항목`. 코드(``` 블록, `인라인`) 안과 이미 Slack 형식인 글은 그대로.
  - 에이전트 프롬프트를 고치는 대신 내보내는 곳 한 군데에서 바꾼다. 리뷰어(Codex)·디피 글도 같은 notifier 를 쓴다.
- 앱 빌드 카드는 대상마다 버튼을 둔다 (`BUILD_TARGETS`):
  - 🍎 iOS → TestFlight: `.github/workflows/ios-build.yml` (0016)
  - 🤖 Android → Play 내부 테스트: `.github/workflows/android-build.yml`
  - 둘 다 고를 수 있으면 [모두 빌드]. 워크플로가 없거나 이미 빌드 중인 대상은 버튼 대신 이유를 적는다.
  - 버튼 `action_id` 는 `ios_build_run:<대상>`, 값은 `<id>:<대상|all>`. 예전 카드(`ios_build_run`, 값=id)는 iOS 로 처리.
- "안드로이드 빌드해줘", "aos 빌드", "앱 빌드해줘", "앱 배포해줘" 도 빌드 카드를 띄운다 (40자 이하).

## 버린 대안
- 에이전트에게 Slack 형식으로 쓰라고 지시: 같은 요약을 PR·docs 에도 남기므로 GitHub Markdown 이 맞다. 그리고 모델이 가끔 어긴다.
- 대상마다 따로 명령: 한 카드에서 고르는 편이 사람이 덜 외운다.

## 검증
- `npm run check` (test/mrkdwn.test.ts, test/iosbuild.test.ts: 대상별 버튼·[모두]·Android 없음 안내·Android/앱 빌드 요청).

## 한계·위험
- 오후사이에는 아직 `android-build.yml` 이 없다. 앱 채널에서 `@파피 안드로이드 빌드 워크플로 만들어줘` 로 만들 수 있지만, Play Console 앱 등록과 서비스 계정 키(EAS submit)는 사람이 해야 한다.
- 스토어 정식 출시(App Store 심사·Play 프로덕션 트랙)는 여전히 사람이 한다.

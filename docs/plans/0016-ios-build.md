# 0016 iOS 빌드 → TestFlight (파피 [빌드] 버튼)

- 작성 2026-12-20 · 위험도 🟡 (외부 빌드 실행, 비밀값은 앱 레포에만)

## 목표·근거
- 오후사이(Expo 앱) iOS 빌드를 Evan 맥에서 손으로 돌리고 있었다. 슬랙에서 파피에게 맡기고 싶다 (Evan 2026-12-20).

## 결정 (Evan: "GitHub Actions + 파피 버튼")
- 빌드는 앱 레포의 `.github/workflows/ios-build.yml`(workflow_dispatch, main 만, concurrency 로 동시에 하나)이 Expo 클라우드(EAS)로 하고 `--auto-submit` 으로 TestFlight 에 올린다. 애플 인증서·제출 키는 EAS 에 저장돼 있어 Actions 에는 `EXPO_TOKEN` 하나만 필요하다.
- 파피는 앱 채널의 짧은 요청("iOS 빌드해줘")에 main 의 버전·최근 커밋과 [빌드]/[취소]를 보여 준다. [빌드]는 SLACK_ALLOWED_USERS 만. 누르면 workflow_dispatch → 실행을 찾아 링크 → 1분마다 상태를 보고 성공·실패(실패한 단계)를 스레드에 남긴다.
- 이미 실행 중이면 버튼을 띄우지 않는다 (EAS 무료 요금제 월 빌드 수 제한).
- TestFlight 까지만. 정식 심사 제출은 사람이.

## 버린 대안
- 파피 서버에서 `eas build` 직접 실행: Expo 토큰이 봇 서버 `.env` 에 남고, 빌드 기록이 GitHub 에 남지 않는다.
- 맥에서 계속: 맥이 켜져 있어야 하고 사람이 명령해야 한다.

## 한계·위험
- 파피의 `GITHUB_TOKEN` 에 Actions(RW) 권한이 있어야 한다 (`.env.example`).
- 지켜보기는 메모리에서 하므로 봇이 재시작되면 결과 알림이 빠진다. Actions 화면에서 확인한다.
- 앱 레포에 워크플로가 있는 앱만. 지금은 오후사이.

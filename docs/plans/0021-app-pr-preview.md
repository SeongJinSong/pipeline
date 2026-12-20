# 0021 휴대폰 앱 PR 미리보기 링크를 Slack 으로

- Issue: #70 · 작성 2026-12-20 · 위험도 🟡 (봇 동작. 조회만)

## 목표·근거
- TestFlight 빌드는 20~30분 걸린다. Evan: 미리 볼 방법이 있어야 한다 (2026-12-20). 결정: EAS Update 로 PR 마다 1~3분 안에 폰에서 보기, 미리보기 앱은 "TestFlight 로 같은 앱에" (Evan 선택).
- 앱 레포 쪽(오후사이 `preview.yml`, 앱의 `/p/<채널>` 화면, 서버 `/p/*` 유니버설 링크)은 앱 레포 PR 에서 한다.

## 결정
- 파피가 PR 에 push 한 뒤, 앱 레포에 `.github/workflows/preview.yml` 이 있으면 그 커밋(`head_sha`)의 실행을 찾아 끝날 때까지 지켜본다 (작업 줄을 막지 않게 따로).
- 성공하면 PR 댓글에서 링크를 뽑아 스레드에 올린다.
  - `<!-- app-preview -->` 댓글의 `.../p/pr-<번호>` (앱 레포 워크플로) → "TestFlight 앱이 깔린 폰에서 여기를 눌러 열기"
  - 아니면 `expo/expo-github-action/preview` 댓글의 QR 이미지·expo.dev 링크
- 실패면 실행 링크와 함께 알린다. 이 push 에 실행이 없으면(앱 코드 변경 없음) 조용히.

## 버린 대안
- 파피 서버에서 `eas update`: Expo 토큰이 봇 서버에 남는다 (0016 과 같은 이유).
- Evan 맥에서: 맥이 꺼지면 멈춘다.

## 검증
- `npm run check` (test/apppreview.test.ts).

## 한계·위험
- 지켜보기는 메모리에서 한다. 봇이 재시작되면 그 PR 링크 알림이 빠진다 (PR 댓글에는 남아 있음).

# 0027 앱 빌드 카드에 EAS 업데이트 버튼

- Issue: #84 · 작성 2026-12-21 · 위험도 🟡 (봇 동작·Slack 문구·앱 템플릿)

## 목표·근거
- Evan(2026-12-21): 파피가 앱 배포 버튼을 줄 때 APK·TestFlight·실배포만 나오고 EAS 업데이트가 없다. 앱 코드만 바뀐 변경은 20~30분 빌드 없이 1~3분 만에 폰에서 보고 싶다.
- PR 미리보기([0021](0021-app-pr-preview.md))는 PR 마다 `pr-N` 채널에 자동으로 올리고 링크로만 연다. 머지된 main 을 **이미 깔린 앱이 그대로 받게** 하는 버튼은 없었다.

## 결정
- `BUILD_TARGETS` 에 `ota`(⚡ EAS 업데이트 → 깔린 앱) 추가. 앱 레포 `.github/workflows/eas-update.yml` 을 main 에서 workflow_dispatch 한다.
- 워크플로는 앱 레포가 정한다. 오후사이는 main 을 빌드 채널 `production`(TestFlight)·`preview`(APK)에 `eas update --channel` 로 올린다. 토큰(EXPO_TOKEN)은 앱 레포 Secrets 에만 있다.
- 사용자 폰에 바로 가는 일이라 버튼에 Slack 확인 창을 붙인다 ("스토어에 이미 출시된 앱이면 사용자 폰에도 반영").
- 빌드가 아니므로 [모두 빌드]에 넣지 않는다 (`solo`). 시작 문구는 "보통 1~3분", 지켜보는 간격 20초.
- 끝나면 "앱을 껐다 켜면 바뀐다, 그대로면 네이티브가 바뀐 변경이라 빌드가 필요" 라고 알린다. 런타임(fingerprint)이 다른 빌드에는 업데이트가 적용되지 않는다.
- "EAS 업데이트 해줘", "eas update 올려줘" 도 카드를 띄운다. 머지 뒤 카드 문구는 "새로 빌드해야" 대신 "따로 올려야".

## 버린 대안
- `preview.yml` 에 workflow_dispatch 를 더하기: 그 워크플로는 `pr-N`·`main` 미리보기 채널 전용이고 production 에는 절대 안 올린다는 약속이 있다. 섞으면 실수로 사용자 채널에 갈 여지가 생긴다.
- `main` 채널에만 올리기: 머지되면 preview.yml 이 이미 자동으로 하고, 링크를 눌러야만 보인다. 버튼의 의미가 없다.
- 새 앱 템플릿에 expo-updates·eas-update.yml 기본 넣기: 앱마다 runtimeVersion·채널 설정이 필요해 이번 범위 밖(후속).

## 한계
- 워크플로가 없는 앱은 카드에 한 줄 안내만 나온다.
- 네이티브 변경 여부를 미리 판단하지 않는다. 업데이트가 안 보이면 빌드하라고만 안내한다.

## 검증
- `npm run check` 통과 (test/iosbuild.test.ts: 버튼·확인 창, [모두]에서 빠짐, 실행·결과 문구, 워크플로 없을 때 안내, 말로 부르기).

## 후속 (#86)
- 포그니는 다른 스레드에서 같은 일을 하는 `app-update.yml`(main 머지 때 자동 + workflow_dispatch, 채널 production)을 이미 만들어 두었다. 카드는 `eas-update.yml` 만 찾아 "아직 안 쓴다" 고 잘못 안내했다 (Evan 스크린샷, 2026-12-22).
- 대상에 `alt` 이름 후보를 두고, 처음 있는 파일을 실행·지켜본다 (`eas-update.yml` → `app-update.yml`).

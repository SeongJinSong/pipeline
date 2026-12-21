# 0026 앱 빌드 카드에 안드로이드 APK(폰 설치용) 추가

- Issue: #82 · 작성 2026-12-21 · 위험도 🟡 (봇 동작·Slack 문구·앱 템플릿)

## 목표·근거
- Evan(2026-12-21): 구글 플레이 개인 계정 본인확인 중이라 Play 업로드는 아직 못 한다. "지금은 apk 야" — 폰에 바로 까는 최신 APK 를 파피로 받고 싶다.
- 포그니(#49)·오후사이(#38) 레포에 `android-build.yml` 을 넣었다: 입력 `profile`(preview = 내부 배포 APK, production = AAB), Play 제출 없음, `requested_by` 입력 없음.
- 파피는 모든 빌드에 `inputs: { requested_by }` 를 보냈다. 워크플로가 선언하지 않은 입력을 보내면 GitHub 가 dispatch 를 422 로 거절하므로 이 두 레포에서는 Android 버튼이 실패했다. 그리고 APK 를 고를 버튼이 없었다.

## 결정
- `BUILD_TARGETS` 에 `apk`(📲 Android APK (폰 설치용)) 추가. 같은 `android-build.yml` 을 `profile=preview` 로 실행한다. 기존 `android` 는 `profile=production`.
- dispatch 입력은 워크플로 파일의 `workflow_dispatch.inputs` 에 선언된 것만 보낸다 (`declaredInputs`). 파일 내용을 못 읽으면 예전처럼 `requested_by` 만.
- `apk` 는 워크플로에 `profile` 입력이 있을 때만 고를 수 있다. 없으면 버튼 대신 이유를 적는다.
- [모두 빌드]는 같은 워크플로 묶음(`group: android`)에서 앞의 것(AAB) 하나만 돌린다. 같은 워크플로를 둘 다 돌리면 concurrency 로 줄만 선다.
- 안드로이드 빌드가 끝나면 실행 로그에서 EAS 파일 링크(`expo.dev/artifacts/eas/….apk|.aab`)와 빌드 페이지를 찾아 스레드에 붙인다. AAB 인데 "Play 내부 테스트에 올리기" 단계가 성공하지 않았으면(그 단계가 없는 레포) Play Console 에 직접 올리라고 안내한다.
- 템플릿 `templates/mobile/android-build.yml` 에도 `profile` 입력(기본 production)을 넣고, Play 키 확인·Play 업로드 단계는 production 일 때만. 로그에 빌드 페이지·파일 링크를 찍는다.
- "apk 빌드해줘", "APK 만들어줘", "apk 뽑아줘" 도 빌드 카드를 띄운다.

## 버린 대안
- APK 전용 워크플로(`android-apk.yml`)를 따로 두기: 레포마다 파일이 하나 늘고 EXPO_TOKEN 확인·타입 검사 단계가 중복된다.
- 파피가 EXPO_TOKEN 으로 EAS API 를 직접 불러 링크 찾기: 서버에 토큰이 있긴 하지만 이미 Actions 로그에 링크가 있어 GitHub 권한만으로 된다.
- 앱 레포 워크플로에 `requested_by` 를 추가하기만: 레포마다 고쳐야 하고, 입력이 다른 옛 워크플로에서 또 깨진다.

## 검증
- `npm run check` 통과 (test/iosbuild.test.ts: 입력 이름 읽기, APK 버튼·선언된 입력만 보내기·APK 링크 알림, Play 단계 없는 AAB 안내, 템플릿 워크플로에서는 APK 없음·[모두] 묶음).
- 템플릿 YAML 파싱 확인.

## 한계·위험
- Slack 에서 실제로 눌러 보지 못했다. 서버 반영(update.sh) 뒤 포그니 채널에서 `@파피 apk 빌드해줘` 로 확인한다.
- 로그 다운로드(`downloadJobLogsForWorkflowRun`)에 Actions 읽기 권한이 필요하다. 못 읽으면 "파일 링크는 실행 요약에 있어요" 로 대신한다.
- 이미 만들어진 앱 레포의 템플릿 워크플로(`profile` 없음)는 자동으로 바뀌지 않는다. 그 레포에서는 APK 버튼이 안 뜬다.

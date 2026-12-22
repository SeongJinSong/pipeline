# 0030 App Store 제출 ③: 제출 전 검사·[심사 제출]·심사 결과 알림·[출시]

- Issue: #92 · 작성 2026-12-22 · 위험도 🔴 (외부 서비스에 되돌리기 어려운 쓰기: 애플 심사 제출·출시)

## 목표·근거
- 0024(스토어 정보)·0025(App Store Connect 반영·빌드 선택) 다음 단계. 설계 문서 "파피 App Store 제출 자동화 설계"(12-21 Evan 승인)의 ③.
- Evan (2026-12-22): "지금 여기서 하는 행위를 파피도 할 수 있게 할 수 있나?" → 추천안(제출 전 검사 + 심사 제출·결과 알림부터)에 "응 그러자".
- 12-22 포그니·오후사이가 둘 다 5.1.1 로 거절됐다. 원인은 앱이 안 쓰는 마이크의 영어 기본 문구(NSMicrophoneUsageDescription)로, `expo-image-picker` 설정 플러그인이 옵션이 없으면 넣는다. 제출 전에 잡는다.

## 결정
- **`@파피 심사 제출해줘`** (누구나, 읽기만): main 을 클론해 레포 검사 + App Store Connect 검사 → 점검표. ⛔ 가 없을 때만 **[심사 제출]** (관리자, 확인 창).
- **[심사 제출]**: App Store Connect 만 다시 검사(누르는 사이 바뀐 것) → `POST /v1/reviewSubmissions`(platform IOS) → `POST /v1/reviewSubmissionItems`(appStoreVersion) → `PATCH submitted=true`. 거절돼 답을 기다리는 제출(`UNRESOLVED_ISSUES`)이나 만들고 안 보낸 제출(`READY_FOR_REVIEW`)이 있으면 새로 만들지 않고 이어 쓴다 (안 보낸 제출은 한도 5개를 차지하고 API 로 못 지울 때가 있다). 중간에 실패하면 새로 만든 제출은 `canceled=true` 를 시도한다.
- **심사 상태 알림**: 제출하거나 `@파피 심사 상태` 를 하면 `store_reviews` 표에 기록하고, 30분마다(`ASC_REVIEW_POLL_MINUTES`, 0 이면 끔) 버전 상태(`appVersionState`)와 제출 상태를 읽어 **바뀐 때만** 그 스레드에 알린다. 승인 = [출시], 심사 대기·심사 중 = [제출 취소]. 출시·거절·취소되면 지켜보기를 끝낸다. 30일 넘으면 끝낸다.
- **[출시]** (관리자, 확인 창): 버전이 `PENDING_DEVELOPER_RELEASE`(수동 출시 대기)일 때만 `POST /v1/appStoreVersionReleaseRequests`.
- **[제출 취소]** (관리자, 확인 창): 제출이 심사 대기·심사 중일 때만 `PATCH canceled=true`.
- **거절 사유 글은 읽지 않는다.** 애플 공식 API 에 앱 심사 메시지(Resolution Center)를 읽는 곳이 없다 (2026-12-22, API 문서 목차와 4.5~4.6.1 릴리스 노트 확인). 거절되면 App Store Connect 앱 페이지 링크를 주고, 사람이 사유를 스레드에 붙인다. 붙인 사유로 고치는 PR 은 다음 이슈.
- **권한 문구 검사는 app.json 만 읽는다** (`PERMISSION_PLUGINS` 표: image-picker·camera·media-library·secure-store·local-authentication·location·contacts·calendar·av·audio·tracking-transparency). 옵션이 `false` 거나 한국어 문자열이면 통과. `ios.infoPlist` 의 영어 `NS…UsageDescription` 도 잡는다. 공용 서버에서 `npm install` + `npx expo config --type introspect` 를 돌리지 않으려고 정적으로 본다.
- 개인정보 라벨은 API 가 없어 "사람이 확인" ⚠️ 로만 보인다 (제출은 막지 않음).

| 입력 | 기대 결과 | 되돌리기 |
|---|---|---|
| 심사 제출해줘, 다 준비됨 | 점검표 ✅ + [심사 제출] (확인 창). 쓰는 요청 없음 | — |
| app.json 에 `expo-image-picker` 옵션 없음 | ⛔ 권한 문구 + "새 iOS 빌드 필요", 버튼 없음 | — |
| 이미 심사 대기 중 (지금 두 앱) | ⛔ 심사 중, 버튼 없음, `심사 상태` 안내 | — |
| 빌드 없음 / 연락처 전화 없음 / 데모 계정 필요한데 빔 | ⛔ 해당 줄, 버튼 없음 | — |
| [심사 제출] | 제출 만들기 → 버전 넣기 → submitted, 카드 "제출을 시작했어요", 스레드에 [제출 취소] | [제출 취소] |
| [심사 제출], 거절된 제출 있음 | 그 제출에 버전이 있으면 submitted 만 | [제출 취소] |
| [심사 제출] 중 버전 넣기 실패 | 만든 제출 canceled=true + 애플 오류 detail 을 스레드에 | — |
| 누르는 사이 심사 중이 됨 | 아무것도 안 쓰고 이유를 본인에게 | — |
| 30분 확인, 상태 그대로 | 조용히 | — |
| 승인 (수동 출시) | 한 번만 알림 + [출시] | — |
| 거절 | 알림 + App Store Connect 링크, 지켜보기 끝 | — |
| [출시], 출시 대기 아님 | 쓰지 않고 이유를 본인에게 | — |
| [출시] | release request, 카드 "출시를 눌렀어요" | App Store Connect 에서 판매 중단 |

## 버린 대안
- 웹훅(App Store Connect webhook notifications): 공개 HTTPS 주소와 서명 확인이 필요하다. 파피는 Socket Mode 라 받는 주소가 없다. 30분 확인이면 충분하다.
- 비공개 `/iris` API 로 거절 메시지 읽기: 공식 API 가 아니라 바뀌면 조용히 깨지고, API 키가 아니라 웹 로그인 세션이 필요하다.
- 제출 전에 `npx expo config --type introspect`: 정확하지만 공용 서버(t4g.small)에서 앱마다 `npm install` 이 무겁다. 대신 알려진 플러그인 표.
- 승인되면 자동 출시: 두 앱 모두 수동 출시로 정했다 (약관 시행일·실기기 확인 뒤 출시).

## 검증
- `npm run check` (2026-12-22): 결과는 PR 본문.
- 새 `test/storereview.test.ts` 21개 (가짜 App Store Connect, 실제 애플 호출 없음): 말 알아듣기, 권한 문구(두 앱 지금 설정 통과, 거절 사례 잡기, 영어 문구·infoPlist), App Store Connect 검사(준비됨·심사 중·빌드/전화 없음·거절 제출 이어 쓰기, 모두 GET 만), Slack 흐름(점검표와 확인 창, 권한 문구로 막기, 제출 요청 순서와 본문, 이어 쓰기, 실패 시 취소, 누르는 사이 심사 중), 상태 알림(그대로면 조용히, 승인 한 번만 + [출시], 거절 링크, 실패해도 안 던짐), [출시]·[제출 취소].

## 확인하지 못한 부분
- 진짜 App Store Connect 로 제출·취소·출시는 아직 안 했다. 지금 포그니(1.0.0 빌드 11)·오후사이(1.0.0 빌드 17)가 심사 대기 중이라, 병합 뒤에는 `@파피 심사 상태` (읽기만)로 먼저 본다. 제출은 다음 실제 제출 때.
- `reviewSubmissions` 의 상태 값 이름과, 거절된 제출(`UNRESOLVED_ISSUES`)에 `submitted=true` 를 다시 보내는 방식은 애플 문서 본문이 비어 있어 공개 사례와 기억에 기댔다. 틀리면 애플 오류 detail 이 스레드에 그대로 보인다.
- 권한 문구 검사는 표에 있는 플러그인만 본다.

## 한계·위험
- 제출·출시는 되돌리기 어렵다. 관리자(SLACK_ALLOWED_USERS) 버튼 + Slack 확인 창 뒤에만 둔다.
- 심사 중에 앱 레포 `mobile/` 을 머지하면 OTA 로 심사 중인 앱이 바뀐다. 이 PR 은 막지 않는다 (다음에 검토).

## 배포
- 병합 후 `deploy/update.sh` 와 재시작. 새 비밀값 없음. 알림 주기를 바꾸려면 `.env` `ASC_REVIEW_POLL_MINUTES`.

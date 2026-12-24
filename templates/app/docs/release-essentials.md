# 출시 필수 기능 (스토어 심사 기준)

휴대폰 앱을 App Store·Play 에 내려면 아래가 있어야 한다. 파피가 새 앱을 만들 때 넣은 골격과, `@파피 앱 출시 준비해줘` 가 점검하는 항목이 이 문서를 기준으로 한다.
기준 구현은 오후사이(SeongJinSong/ohusai)다.

## 무엇이 왜 필요한가

| 기능 | 근거 | 이 레포에서 |
|---|---|---|
| 앱 안 회원 탈퇴 | 애플 5.1.1(v), Play 계정 삭제 요건 | `DELETE /me` + 더보기 [회원 탈퇴] |
| 애플 로그인 토큰 철회 | 애플 TN3194 | `backend/src/account/apple.mjs` `revokeAppleToken` |
| Sign in with Apple | 애플 4.8 (카카오·구글 같은 제3자 로그인이 있는 iOS 앱) | `expo-apple-authentication` + `POST /auth/apple` |
| 개인정보처리방침 URL | 개인정보 보호법, 양 스토어 | `GET /privacy` |
| 이용약관 | 가입 동의 | `GET /terms` |
| 앱 밖 계정 삭제 안내 | Play 데이터 보안 양식의 계정 삭제 URL | `GET /account-deletion` |

- 애플 5.1.1(v): https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion
- 애플 TN3194: https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple
- Play 계정 삭제: https://support.google.com/googleplay/android-developer/answer/13327111

## 사업자 정보와 약관 내용은 한 곳
- EC2 백엔드가 있는 앱은 `backend/legal.json`, 없는 앱은 `legal.json`. 상호·대표자·문의 이메일·시행일·수집 항목·처리 위탁·삭제 정책이 모두 여기 있다.
- 서버의 `backend/src/legal.mjs` 가 이 파일로 `/terms`, `/privacy`, `/account-deletion` 을 그린다. 앱·웹 화면에 상호나 이메일을 직접 쓰지 않는다.
- 수집 항목이 바뀌는 PR(로그인, 사진, 위치, 연락처, 푸시 토큰 등)은 같은 PR 에서 `collected` 와 `effectiveDate` 를 고친다.

## 로그인을 넣을 때 같은 PR 에 넣을 것 (기본 구현 순서)
1. **DB**: 사용자 표에 제공자별 id 를 따로 둔다 (`kakao_id`, `apple_id`, `google_id` 중 쓰는 것, 각각 UNIQUE, NULL 허용). 애플 로그인을 지원하면 `apple_refresh_token` 도. 새 마이그레이션 파일로.
2. **로그인 API**: `POST /auth/kakao`, `POST /auth/apple` 등. 애플은 `verifyAppleIdentityToken(identityToken)` 로 검증하고 `sub` 를 `apple_id` 로, `exchangeAppleCode(authorizationCode)` 의 refresh token 을 저장한다. 애플은 이름·이메일을 첫 로그인 때만 주니 그때 저장한다.
3. **탈퇴 API** `DELETE /me` (인증 필요): 같은 트랜잭션에서 사용자와 그 사람만의 데이터를 지운다. 다른 사람과 함께 쓰는 데이터는 상대에게 남기고 작성자를 '떠난 사람'으로 보인다. 커밋 뒤 외부 연결을 끊는다: `kakaoUnlink(kakao_id)`, `revokeAppleToken(apple_refresh_token)`, `revokeGoogleToken(token)`. 외부 호출이 실패해도 탈퇴는 성공으로 답하고 로그만 남긴다. 업로드 파일(S3 등)도 지운다.
4. **앱 화면**: 아래 화면은 `mobile-kit/`(휴대폰 앱 시작 코드)에 이미 있다. 가입(약관 동의) 화면에 [이용약관]·[개인정보처리방침] 링크, 더보기에 같은 링크와 [회원 탈퇴]. 탈퇴는 무엇이 지워지는지 보여 주고 한 번 더 확인한 뒤 `DELETE /me`, 로컬 토큰·저장값을 지우고 첫 화면으로. 약관은 `expo-web-browser` 의 `openBrowserAsync(API_URL + "/terms")`.
5. **iOS 애플 로그인**: `expo-apple-authentication`, `app.json` 의 `ios.usesAppleSignIn: true`. 로그인 화면에서 애플 버튼을 다른 로그인과 같은 크기로. 안드로이드에는 보이지 않게.
6. **시험**: 가입 → 약관 열림 → 탈퇴 → 같은 계정으로 다시 로그인하면 새 가입 화면. 계획 문서에 입력 → 기대 결과 표 (위험도 🔴).

## 사람이 할 일 (앱마다 한 번, 비밀 키는 Slack 에 붙이지 않는다)
- **애플 로그인 키**: Apple Developer › Certificates, IDs & Profiles › Keys › [+] › Sign in with Apple 체크 › Configure 에서 이 앱의 App ID 선택 › 등록. `.p8` 은 한 번만 받을 수 있다. Key ID 를 적어 둔다.
- **서버 `.env`** (`/srv/apps/<앱>/.env`): `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID`, `APPLE_SIGNIN_KEY_ID`, `APPLE_SIGNIN_PRIVATE_KEY`(.p8 내용), 카카오 로그인 앱이면 `KAKAO_ADMIN_KEY`(카카오 개발자 콘솔 › 앱 › 플랫폼 키 › Admin 키). 넣은 뒤 재시작.
- **새 iOS 빌드**: 애플 로그인 기능(entitlement)은 OTA 로 안 바뀐다. `@파피 iOS 빌드해줘`.
- **App Store Connect** › 앱 정보 › 개인정보 처리방침 URL: `<API 주소>/privacy`.
- **Play Console** › 앱 콘텐츠 › 데이터 보안 › 계정 삭제 URL: `<API 주소>/account-deletion`.

# App Store 스토어 정보 (`store/`)

App Store 심사 제출에 쓰는 스토어 정보·개인정보 라벨 답안·스크린샷은 이 레포 `store/` 에 둔다.
파피(Slack 봇)가 `@파피 스토어 제출 준비해줘` 로 점검하고, 다음 단계에서 App Store Connect 로 옮긴다. 파피는 App Store Connect 에서 거꾸로 읽어 오지 않으니 **이 폴더가 원본**이다.
문구를 바꾸고 싶으면 이 파일을 고치는 PR 을 낸다.

```
store/
├── app-store.json          스토어 문구·카테고리·연령 등급·가격·심사 정보
├── privacy-labels.json     App Store Connect '앱 개인정보' 답안
└── screenshots/
    ├── iphone-6.3/01.png   필수 (1206×2622 또는 1179×2556)
    ├── iphone-6.9/01.png   선택 (1320×2868, 1290×2796, 1260×2736)
    └── ipad-13/01.png      supportsTablet: true 인 앱만 필수 (2064×2752 또는 2048×2732)
```

## app-store.json

```json
{
  "locale": "ko",
  "name": "앱 이름 (30자)",
  "subtitle": "부제 (30자)",
  "description": "설명 (4000자). 무엇을 하는 앱인지 첫 문단에.",
  "keywords": "쉼표로,구분한,키워드 (100자, 앱 이름은 빼기)",
  "promotionalText": "프로모션 문구 (170자, 심사 없이 바꿀 수 있음)",
  "supportUrl": "https://api-<slug>.<도메인>/support",
  "marketingUrl": null,
  "copyright": "2026 상호",
  "categories": { "primary": "LIFESTYLE", "secondary": "PRODUCTIVITY" },
  "ageRating": {
    "violenceCartoonOrFantasy": "NONE",
    "userGeneratedContent": false,
    "messagingAndChat": false
  },
  "price": "FREE",
  "review": {
    "contact": { "firstName": "길동", "lastName": "홍", "email": "legal.json 의 email" },
    "demoAccountRequired": false,
    "demoAccountName": null,
    "notes": "You can sign in with Sign in with Apple. ..."
  }
}
```

- 길이 제한: 이름 30자, 부제 30자, 키워드 100자, 설명 4000자, 프로모션 문구 170자, 심사 메모 4000자.
- `categories`: `BOOKS` `BUSINESS` `DEVELOPER_TOOLS` `EDUCATION` `ENTERTAINMENT` `FINANCE` `FOOD_AND_DRINK` `GAMES` `GRAPHICS_AND_DESIGN` `HEALTH_AND_FITNESS` `LIFESTYLE` `MAGAZINES_AND_NEWSPAPERS` `MEDICAL` `MUSIC` `NAVIGATION` `NEWS` `PHOTO_AND_VIDEO` `PRODUCTIVITY` `REFERENCE` `SHOPPING` `SOCIAL_NETWORKING` `SPORTS` `STICKERS` `TRAVEL` `UTILITIES` `WEATHER`.
- `ageRating`: App Store Connect '연령 등급' 설문 답. 키는 App Store Connect API `ageRatingDeclarations` 속성 이름. 사용자끼리 글·사진을 주고받으면 `userGeneratedContent`·`messagingAndChat` 을 true 로.
- 개인정보처리방침 URL 은 쓰지 않는다. 파피가 `{API}/privacy` 를 넣는다.
- `supportUrl` 은 서버 `/support` 페이지 (`backend/src/legal.mjs`). 백엔드가 없는 앱은 문의 이메일이 보이는 다른 페이지.
- **비밀번호·전화번호는 넣지 않는다.** 데모 계정 비밀번호와 심사 연락처 전화번호는 반영할 때 파피가 따로 받는다.
- 심사자는 카카오 계정이 없을 수 있다. Sign in with Apple 로 바로 들어가 모든 기능을 볼 수 있으면 `demoAccountRequired: false` 와 그 안내를 메모(영어)에. 혼자서는 기능을 볼 수 없는 앱(둘이 연결해야 하는 앱 등)은 데모 계정을 준비한다.

## privacy-labels.json

App Store Connect › 앱 › 앱 개인정보 에 넣을 답. 애플 API 가 없어서 사람이 화면에서 넣는다. 파피가 Slack 에 화면 순서대로 보여 준다.

```json
{
  "collected": [
    { "type": "NAME", "purposes": ["APP_FUNCTIONALITY"], "linked": true, "tracking": false, "evidence": "backend/migrations/001_init.sql users.nickname (카카오 프로필)" },
    { "type": "USER_ID", "purposes": ["APP_FUNCTIONALITY"], "linked": true, "tracking": false, "evidence": "users.id, users.kakao_id" }
  ],
  "notes": "선택. 사람이 볼 메모"
}
```

- 아무것도 수집하지 않으면 `"collected": []`.
- `type`: `NAME` `EMAIL_ADDRESS` `PHONE_NUMBER` `PHYSICAL_ADDRESS` `OTHER_CONTACT_INFO` · `HEALTH` `FITNESS` · `PAYMENT_INFO` `CREDIT_INFO` `OTHER_FINANCIAL_INFO` · `PRECISE_LOCATION` `COARSE_LOCATION` · `SENSITIVE_INFO` · `CONTACTS` · `EMAILS_OR_TEXT_MESSAGES` `PHOTOS_OR_VIDEOS` `AUDIO_DATA` `GAMEPLAY_CONTENT` `CUSTOMER_SUPPORT` `OTHER_USER_CONTENT` · `BROWSING_HISTORY` · `SEARCH_HISTORY` · `USER_ID` `DEVICE_ID` · `PURCHASE_HISTORY` · `PRODUCT_INTERACTION` `ADVERTISING_DATA` `OTHER_USAGE_DATA` · `CRASH_DATA` `PERFORMANCE_DATA` `OTHER_DIAGNOSTIC_DATA` · `ENVIRONMENT_SCANNING` · `HANDS` `HEAD` · `OTHER_DATA_TYPES`.
- `purposes`: `THIRD_PARTY_ADVERTISING` `DEVELOPERS_ADVERTISING` `ANALYTICS` `PRODUCT_PERSONALIZATION` `APP_FUNCTIONALITY` `OTHER_PURPOSES`.
- `linked`: 계정·기기와 엮어 누구 것인지 알 수 있으면 true.
- `tracking`: 다른 회사 앱·웹에서 모은 데이터와 엮어 광고하거나 데이터 브로커에 줄 때만 true. true 가 하나라도 있으면 앱에 ATT 권한 요청이 있어야 한다.
- 근거 찾는 곳: `backend/migrations/*.sql` 컬럼, 로그인으로 받는 값(카카오·애플·구글), `mobile/package.json` SDK(분석·크래시·광고), 사진·글을 서버나 외부(Slack 등)로 보내는 코드, `legal.json` 수집 항목·처리 위탁.
- 개인정보처리방침(`legal.json`)과 라벨이 같은 말을 해야 한다. 한쪽에만 있는 항목이 없게 같이 고친다.
- 사용자가 직접 올린 사진은 `PHOTOS_OR_VIDEOS`, 메모·대화는 `OTHER_USER_CONTENT` 또는 `EMAILS_OR_TEXT_MESSAGES`. 헷갈리면 애플 'App privacy details' 정의를 따르고 계획 문서에 적는다.

## 스크린샷

- PNG·JPEG, 투명도 없음, 크기마다 최대 10장. 파일 이름 순서대로 올라간다.
- 아이폰 16·17 일반·Pro 모델로 찍으면 바로 6.3인치급 크기다.
- 지금은 사람이 찍어 이 폴더에 PR 로 넣는다.

## 수출 규정

`mobile/app.json` 의 `expo.ios.config.usesNonExemptEncryption: false` 가 있으면 빌드마다 암호화 질문이 뜨지 않는다 (HTTPS 만 쓰는 앱).

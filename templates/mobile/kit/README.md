# 휴대폰 앱 시작 코드 (Expo)

이 폴더는 아직 앱이 아니다. 휴대폰 앱을 만들기로 하면 **`git mv mobile-kit mobile`** 로 옮겨 시작한다. 웹만 쓰는 앱이면 지워도 된다.
이름을 `mobile` 로 두지 않은 이유: 파피가 `mobile/` 이 있으면 휴대폰 앱이 있는 레포로 보고 빌드·출시 점검을 한다.

들어 있는 것: 공통 키트(`src/kit`, [사용법](./src/kit/README.md)), 로그인(애플·카카오), 가입 동의, 설정, 회원 탈퇴, 개발자에게 문의하기, 오류 화면과 자동 보고, 푸시 등록.

## 시작 순서
1. `git mv mobile-kit mobile` → `cd mobile && npm install && npm run typecheck`. `package-lock.json` 을 커밋한다.
2. `src/lib/theme.ts` 의 `kit` 값(색, 글씨, 크기, 모서리)을 이 앱에 맞게 고친다. 부품 코드는 고치지 않는다.
3. `src/app/home.tsx` 를 이 앱의 첫 화면으로 바꾼다. 입력 화면은 `FormScreen`, 아래에서 올라오는 창은 `Sheet` 를 쓴다(키보드에 가리지 않는다).
4. `src/app/withdraw.tsx` 의 지워지는 목록을 서버 `DELETE /me` 와 맞춘다.
5. `app.json` 의 앱 식별자(`kr.__APP_ID__.app`)는 첫 빌드 뒤에는 바꿀 수 없다. 빌드 전에 사람에게 확인한다. 아이콘은 아직 없으니 `assets/` 에 넣고 `icon` 을 적는다.
6. 앱을 내기 전에 `backend/legal.json` 에 수집 항목을 적는다: 로그인 정보, 푸시 토큰, 문의 내용(처리 위탁: Slack), 앱 오류 기록(처리 위탁: Expo 는 푸시).

## 서버에 필요한 것
기준 구현은 SeongJinSong/stringphone 의 `backend/src/app.mjs`. 응답 모양은 `src/lib/api.ts` 의 `Profile`·`Session`.

| 주소 | 상태 |
|---|---|
| `GET /terms` `/privacy`, `POST /client-errors` | 템플릿 서버에 이미 있다 |
| `/inquiries*` | `backend/src/appkit.mjs` 의 `handleInquiries` 에 로그인한 사람의 id 를 넘기면 된다 |
| `GET /auth/kakao/start`·`/callback`, `POST /auth/ticket`·`/auth/apple`·`/auth/signup`·`/auth/logout`, `GET·PATCH·DELETE /me`, `POST /push/token` | 로그인을 넣는 PR 에서 만든다. 순서는 `docs/release-essentials.md` |

`EXPO_PUBLIC_FAKE_LOGIN=1` 이면 보이는 '개발용 로그인' 은 `POST /auth/dev` 를 부른다. 운영 서버에서는 꺼 둔다.

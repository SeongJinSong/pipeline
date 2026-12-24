# 앱 공통 키트

여러 앱에서 같은 동작을 하는 부품과 화면. 패키지가 아니라 **폴더를 복사해서** 쓴다. 종이전화(SeongJinSong/stringphone)에 처음 넣었고, 파피의 새 앱 템플릿에도 같은 폴더가 있다.
시안과 앱별 비교: [앱 공통 키트 시안](https://claude.ai/artifact/HfQaznspnVfN8b7cTWMpfd)

| 파일 | 내용 |
|---|---|
| `tokens.ts` | 부품이 읽는 앱 설정값의 모양 (색, 글씨, 크기, 모서리) |
| `ui.tsx` | Button, Input, Field, Choice, Check, Group, Row, Toggle, ToggleRow, Label, ErrorText, Empty |
| `sheet.tsx` | 아래에서 올라오는 창. 버튼은 `footer` 에 넣으면 키보드가 떠도 늘 보인다 |
| `keyboard.tsx` | FormScreen(입력 화면은 이것으로), KeyboardScreen, useKeyboardShown |
| `withdraw-screen.tsx` | 회원 탈퇴 틀. 지워지는 것 목록만 앱이 준다 |
| `inquiry-list.tsx`, `inquiry-chat.tsx` | 개발자에게 문의하기 |
| `error-screen.tsx` | 오류 화면 + 자동 보고 |

## 다른 앱으로 옮길 때
1. `src/kit/` 를 그대로 복사하고, `lib/theme.ts` 에 `kit: KitTokens` 값을 그 앱의 색·크기로 적는다. 부품 코드는 고치지 않는다.
2. 같이 쓰는 `src/lib/` 파일도 복사한다: `inquiries.ts`, `inquiry-photos.ts`, `crash.ts`, `legal.ts`, `confirm.ts`. 앱의 `lib/api.ts`(`api`), `lib/config.ts`(`API_URL`)를 부른다.
3. 루트 `_layout.tsx` 에서 `installCrashReporter()`, `ErrorBoundary`, 안드로이드 아래 여백(`contentStyle.paddingBottom`)을 이 템플릿과 같게 둔다.
4. 네이티브 모듈: `expo-image-picker`, `expo-image-manipulator`, `expo-web-browser`, `react-native-svg`, `@react-native-async-storage/async-storage`, 애플 로그인을 쓰면 `expo-apple-authentication`.
5. 서버 짝: `backend/src/inquiry.mjs`(모든 앱이 같은 파일), `legal.mjs` + `legal.json`, `DELETE /me`, `POST /client-errors`, `POST /auth/apple`.

색·글씨·모서리, 문구, 탭과 핵심 화면은 앱마다 다르게 둔다. 토스트와 어두운 화면은 쓰는 앱이 없어 넣지 않았다.

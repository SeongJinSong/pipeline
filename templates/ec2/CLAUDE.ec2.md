
## 백엔드: 기존 EC2 + shared-postgres
이 앱의 백엔드는 Lambda 가 아니다. 위의 Lambda·Terraform 설명보다 이 절이 우선한다.
- `backend/src/server.mjs` — Node.js 22 HTTP 서버 (의존성은 `pg` 정도로 작게). `127.0.0.1:$PORT` 에서만 듣는다.
- `backend/migrations/NNN_*.sql` — DB 스키마. **이미 배포된 파일은 고치지 않고 새 번호 파일을 추가한다.** 배포 때 재시작 전에 순서대로 한 번씩 적용되고, 새 버전이 실패해 코드가 되돌려져도 DB 는 되돌려지지 않는다. 그래서 컬럼·테이블 추가처럼 이전 코드와도 맞는 변경만 하고, 지우기·이름 바꾸기는 두 번의 배포로 나눈다.
- 서버: 회사 공용 EC2(pipeline-bot)의 systemd `app-__APP_SLUG__`, 리눅스 사용자 `apps`, 메모리 256MB 상한. 다른 앱·봇과 같은 서버를 쓰므로 메모리·CPU 를 아낀다 (큰 파일은 메모리에 올리지 않는다, 무거운 작업은 피한다).
- DB: shared-postgres(RDS Postgres 17)의 이 앱 전용 DB `__APP_DB__`. 접속 문자열은 서버 `/srv/apps/__APP_SLUG__/.env` 의 `DATABASE_URL` 에만 있다.
- 바깥 주소: `https://api-__APP_SLUG__.__APPS_DOMAIN__` (Cloudflare Tunnel). 프런트는 `NEXT_PUBLIC_API_URL` 로 부른다.
- 배포: Slack [배포]로 main 에 머지되면 파이프라인이 `backend/` 를 서버에 올리고 `npm ci --omit=dev` → `npm run migrate` → 재시작 → `/health` 확인. 실패하면 이전 버전으로 되돌린다.
- 새 AWS 리소스(Terraform)는 만들지 않는다. `infra/` 는 이 앱에 없다.
- 약관 페이지는 `backend/src/legal.mjs`(내용 `backend/legal.json`), 탈퇴 때 외부 연결 끊기는 `backend/src/account/` (카카오·애플·구글).
- 앱 오류 보고와 개발자에게 문의하기는 `backend/src/appkit.mjs`·`inquiry.mjs`. `inquiry.mjs` 는 여러 앱이 같은 파일이라 이 앱에서만 고치지 않는다.
- 백엔드 수정 후 `cd backend && npm install && npm run check` 가 통과해야 한다.

## 휴대폰 앱을 만들 때
- `mobile-kit/` 에서 시작한다: `git mv mobile-kit mobile`, 순서는 그 안의 `README.md`. 새 Expo 프로젝트를 따로 만들지 않는다.
- 버튼·입력칸·시트·설정 줄·탈퇴·문의·오류 화면은 `src/kit` 의 부품을 쓴다. 이 앱의 색·글씨·크기는 `src/lib/theme.ts` 의 `kit` 값만 고친다. 부품이 모자라면 키트에 더하고 계획 문서에 적는다.
- 입력칸이 있는 화면은 `FormScreen`, 아래에서 올라오는 창은 `Sheet`. `KeyboardAvoidingView` 를 화면마다 새로 쓰지 않는다 (안드로이드에서 가린다).

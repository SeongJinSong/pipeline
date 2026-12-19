# 0015 공용 데이터 common-data (공휴일)

- 작성 2026-12-20 · 위험도 🔴 (운영 DB 생성, 외부 API, 서버 timer)

## 목표·근거
- 오후사이가 공휴일을 앱 안에서 받아 자기 DB 에 넣고 있었다. 공휴일·기념일처럼 앱과 상관없는 공용 데이터는 앱마다 따로 받지 않고 한 곳에서 받아 여러 앱이 읽게 한다 (Evan 결정 2026-12-20: "pipeline 레포 + 공용 DB 읽기").

## 결정
- shared-postgres 에 공용 DB `app_common` 을 만든다. 쓰기는 소유 계정 `common_data`, 앱은 읽기 전용 `common_reader` 로만 읽는다 (`provision.sh`).
- 하루 한 번(06:10 KST) `common-data.timer` 가 한국천문연구원 특일정보 `getRestDeInfo` 로 올해·내년 공휴일을 받는다. 해마다 트랜잭션으로 지우고 다시 넣고, 응답이 비거나 실패하면 그 해는 건드리지 않는다.
- 올해 받기가 실패하면 서비스가 실패로 끝나 1시간 뒤 다시 시도한다(최대 6회). systemd 실패는 log-watch 가 알린다.
- 전용 리눅스 사용자 `commondata`, 메모리 96M, `/srv/common-data/.env` 에 접속 문자열과 API 키.

## 버린 대안
- 새 레포(common): 코드가 작아 서버 스크립트가 모인 pipeline 에 두는 편이 배포·리뷰가 쉽다. 커지면 나눈다.
- 공용 API 서버: 지금은 앱이 DB 를 읽기만 하면 충분하고, 상주 프로세스를 하나 늘리지 않는다.
- 앱마다 배치: 같은 API 키와 같은 데이터를 앱 수만큼 중복으로 받는다.

## 한계·위험
- 앱이 공용 DB 스키마에 묶인다. 컬럼을 지우거나 이름을 바꿀 때는 앱을 먼저 바꾼다.
- 관리자 비밀번호는 Evan 맥의 AWS 권한으로 stdin 에 넘긴다. 레포·로그에 남기지 않는다.

## 검증
- `cd deploy/common-data && npm test` (로컬 Postgres) 2/2 통과.
- 운영 적용(DB 생성, timer 설치)은 병합 뒤 Evan 명령으로.

## 후속 (2026-12-20): 실패 알림과 설치 중 찾은 수정
- Evan 요청으로 실패 알림을 붙였다. `ExecStopPost` 의 `alert.mjs` 가 `$SERVICE_RESULT` 로 판단해 슬랙 #monitoring-alert(log-watch 와 같은 웹훅)에 보낸다. 실패는 KST 하루 1건, 복구 1건. 상태는 `StateDirectory=common-data`.
- 버린 대안: `OnFailure=` 는 `Restart=on-failure` 로 재시도하는 동안 불리지 않아 6시간 뒤에야 알게 된다. log-watch `WATCH_UNITS` 는 oneshot 이라 정상일 때도 멈춤으로 보여 오경보.
- 올해분 빈 응답도 실패로 본다(전에는 조용히 넘어감).
- `StartLimitIntervalSec`·`StartLimitBurst` 를 `[Unit]` 으로 옮겼다. `[Service]` 에 두면 systemd 가 무시해 재시도 한도가 적용되지 않았다. 다음 날 06:10 실행이 막히지 않게 간격은 20시간.
- 설치 명령에 `package-lock.json` 과 `npm ci` 를 넣었다.

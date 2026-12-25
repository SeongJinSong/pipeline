---
status: active
date: 2026-11-28
---

# 작업 단위 (열린 이슈)

이슈 하나 = 브랜치 하나 = PR 하나. 번호는 GitHub 이슈 번호. 상태는 Project 보드 "pipeline"이 원본이고, 이 표는 레포만 보는 사람을 위한 요약이다.

| 이슈 | 제목 | 영역 | 위험도 | 선행 / 막힘 |
|---|---|---|---|---|
| #95 | 앱 채널 질문에는 답만 하고 docs/ops.md 읽기 | bot | 🟡 | 0031 PR, 병합 후 update.sh |
| #92 | App Store 제출 ③: 제출 전 검사·[심사 제출]·심사 결과 알림·[출시] | bot | 🔴 | 0030 PR, 병합 후 update.sh |
| #90 | 새 기능 요청은 현황·추천안을 먼저 보여 주고 확인받은 뒤 개발하기 | bot | 🟡 | 0029 PR, 병합 후 update.sh |
| #88 | 파피가 큰 작업을 나눠서 병렬로 처리하고 취합하기 | bot | 🟡 | 0028 PR, 병합 후 update.sh |
| #86 | EAS 업데이트 버튼이 포그니의 app-update.yml 을 못 찾음 | bot | 🟡 | 0027 후속 PR |
| #84 | 앱 배포 버튼에 EAS 업데이트(코드만 빠르게 반영) 추가 | bot | 🟡 | 0027 PR, 앱 레포에 eas-update.yml 필요 (오후사이 먼저) |
| #97 | 가입자·접속자 수와 서버 로그 보기 | infra | 🔴 | 0032 PR, 병합 후 update.sh + ops-setup.sh |
| #82 | 앱 빌드 카드에 안드로이드 APK(폰 설치용) 버튼 | bot | 🟡 | 0026 PR, 병합 후 update.sh |
| #41 | 파피·리비가 작업 서버에서 휴대폰 화면 스크린샷을 찍고 Slack 에 올리기 | infra | 🔴 | 0011 PR, 병합 후 update.sh + Slack files:write |
| #42 | GitHub 에서 직접 머지된 PR 을 알아채고 후속 PR·백엔드 배포하기 | bot | 🟡 | 0012 PR (#41 과 같은 PR) |
| #18 | 서버(pipeline-bot)에 최신 main 배포 | infra | 🔴 | 사람이 실행 |
| #19 | 리비 리뷰 → 파피 수정 루프 실제 PR 에서 확인 | reviewer | 🟡 | #18 |
| #20 | 앱인토스 콘솔 작업을 Slack 에서 실제로 테스트 | toss | 🔴 | #18, Slack `files:read` 재설치 |
| #21 | 앱인토스 "출시하기"를 Slack 에서 할 방법 찾기 | toss | 🔴 | 막힘: 콘솔 MCP 에 도구 없음 |
| #22 | GITHUB_PROJECT_TOKEN 을 project 권한만 가진 새 토큰으로 교체 | infra | 🔴 | 사람이 실행, 우선순위 낮음 (Evan 2026-11-28) |
| #27 | 파피·리비 리뷰 왕복이 끝났다는 걸 Slack 에서 알 수 있게 | reviewer | 🟡 | - |
| #31 | 리비(Codex)도 Slack 메시지·링크와 요청 이슈를 직접 읽게 | reviewer | 🔴 | 0006 PR, 서버 반영은 사람 |
| #101 | 테스터 초대·서버 설정·Play 비공개 테스트·앱 빌드를 관리자 말 한마디로 | bot | 🔴 | 0034 PR, #99 다음에 병합, 병합 후 update.sh + ops-setup.sh |
| #103 | 새 앱 템플릿에 공통 키트와 휴대폰 앱 시작 코드 넣기 | bot | 🟡 | 0035 PR, 병합 후 update.sh |
| #99 | 관리자 요청은 검사·리뷰 통과 뒤 자동 머지·배포, 되돌려줘 | bot | 🔴 | 0033 PR, 병합 후 관리자 목록 확인 + update.sh |
| #37 | 앱마다 메모리 상한을 정할 수 있게 (포니 claude -p) | infra | 🔴 | 0009, 서버 반영은 사람 |
| #35 | 앱 백엔드를 기존 EC2(pipeline-bot) + shared-postgres 에 올리기 | infra | 🔴 | 0008 PR #36, 서버 준비는 사람 |
| #39 | 파피가 Slack 에 붙인 이미지(스크린샷)를 읽기 | bot | 🟡 | 0010 PR, 병합 후 update.sh |
| #45 | 디피: 스토리로 스마트스토어 상세페이지 초안 만들기 (①) | bot | 🟡 | 0013 PR, 병합 후 디피 토큰 2개 .env + update.sh |
| #106 | 서버 CPU, RDS CPU·메모리를 Slack 으로 알리기 | infra | 🔴 | 0036 PR, 권한 apply 후 서버 반영은 사람 |
| #64 | Slack 글 형식(굵게) 맞추기, 앱 빌드 대상 iOS·Android 고르기 | bot | 🟡 | 0018 PR |
| #76 | 새 앱·출시 준비에 출시 필수 기능(탈퇴·약관·애플 로그인) 기본 넣기 | bot | 🟡 | 0023 PR, 병합 후 LEGAL_* .env + update.sh |
| #72 | 휴대폰 앱 출시 준비(iOS·안드로이드)를 Slack 에서 | bot | 🔴 | 0022 PR, 병합 후 EXPO_TOKEN·구글 키 .env + update.sh |
| #70 | 휴대폰 앱 PR 미리보기 링크를 Slack 으로 | bot | 🟡 | 0021 PR |
| #23 | 파피가 만드는 새 앱의 이슈·보드 설정을 earnandrich 방식에 맞추기 | bot | 🟡 | 0005 PR |

## 순서
#18 → (#19, #20 병렬) → #21. #22, #23 은 아무 때나.

## 끝난 작업
끝나면 이 표에서 지우고, 결정 기록은 `docs/plans/NNNN-*.md` 에 남긴다.

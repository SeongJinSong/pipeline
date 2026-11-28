# 0004 pipeline 레포 자체도 이슈·보드로 관리 (earnandrich 방식)

- 상태: 제안 (PR), 이슈 #17
- 요청: Evan, 2026-11-28 ("earnandrich 레포처럼 이슈와 프로젝트가 잘 설정되도록, pipeline 도 그렇게")

## 목표
pipeline 레포의 후속 작업(서버 배포, 리비 루프 확인, 앱인토스 테스트 등)이 Slack·대화에만 있지 않고 이슈와 보드에 보이게 한다.

## 참고한 것 (SeongJinSong/earnandrich, 읽기만)
- 이슈 폼 "작업" 하나: PRD 항목·범위·완료 기준·위험도(🔴🟡⚪)·선행 이슈
- 라벨: `risk:red/yellow/white`, `phase:N`, `blocked`
- PR 템플릿: 문제와 변경(`Closes #`) / 검증 / 남은 질문, "병합은 사용자가 결정"
- CLAUDE.md → AGENTS.md: 문서 위치 표, 한 이슈 → 한 브랜치 → 한 PR, 위험도별 확인, Hard Rules
- `docs/plans/active/` 작업 단위 표, 끝나면 `docs/plans/done/`
- CI `검사`: PR·main push 마다 `npm run check`
- Project 보드는 없다 (연결된 프로젝트 없음, 확인 2026-11-28). 라벨·이슈 폼·PR 템플릿·CI 로만 관리한다.

## 결정
1. 위 구성을 그대로 따르되 pipeline 에 맞게 바꿨다: PRD 항목 대신 **근거**, `phase:*` 대신 **영역 라벨** `area:bot/reviewer/toss/infra/repo` (단계가 아니라 봇 기능별로 일이 생겨서).
2. 🔴 기준을 pipeline 에 맞게: 운영 서버, 비밀값, 외부 발송(토스 콘솔·Slack 전체·다른 레포), 데이터 삭제.
3. PR 템플릿에 **배포 영향** 칸(서버 `.env`·Slack 앱 권한·update.sh 필요 여부)을 더했다. 머지해도 서버에는 사람이 반영하기 때문.
4. 기존 결정 기록 `docs/plans/NNNN-*.md` 는 그대로 둔다. `active/issues.md` 는 열린 이슈 요약만.
5. earnandrich 에 보드가 없어서, 보드는 Evan 의 기존 보드(구천동벌꿀·upbit-cdx·Seedroom)와 같은 기본 형태로 만들었다: Seedroom 보드를 복사한 비공개 Project "pipeline" #4 (https://github.com/users/SeongJinSong/projects/4), Status Todo/In Progress/Done, 기본 워크플로, 레포 연결. Mac 의 gh CLI(project 권한)로 만들었다. 봇의 `GITHUB_PROJECT_TOKEN` 은 서버에만 있다.
6. "Auto-add to project" 워크플로는 복사·API 로 켤 수 없어 브라우저에서 켠다 (필터 `is:issue,pr is:open`).

## 버린 대안
- 새 앱 템플릿(`templates/app`)까지 같이 바꾸기: 봇 동작이 바뀌므로 Evan 확인 후 따로 (#23).

## 결과
(머지 후 채움)

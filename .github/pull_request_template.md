## 문제와 변경

Closes #

관련 문서: docs/plans (결정·버린 대안이 있으면 링크), README / docs/ARCHITECTURE.md 갱신 여부

## 검증

- [ ] `npm run check` (타입 검사 + 테스트, CI와 같음)
- [ ] Slack 동작 변경 시 실제로 확인한 메시지·화면 (확인 못 했으면 명시)
- [ ] 🔴 변경(운영 서버·비밀값·외부 발송·데이터 삭제)이면 기대 결과 표와 핵심 diff를 사용자에게 확인받음

## 배포 영향

- 서버 `.env`·Slack 앱 설정·권한 변경 여부:
- 서버 반영: `ssh pipeline-bot 'sudo bash /home/pipeline/pipeline/deploy/update.sh'` 필요 여부

## 남은 질문

병합은 사용자가 결정합니다.

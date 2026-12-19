# 디피 · 상세페이지·벌꿀툰 (세 번째 Slack 앱)

스토리만 쓰면 상세페이지와 벌꿀툰을 쉽게 만들기 위한 페르소나예요 (Slack `#1_구천동벌꿀_디자인`, 2026-12-16 Evan).
파피(앱 만들기·코드 수정)와 일이 달라서 따로 부르지만, 리비처럼 **같은 서버 프로세스**(systemd `pipeline`)에서 돌아요. 새 서버·비용은 없어요.

| 단계 | 무엇 | 상태 |
|---|---|---|
| ① 상세페이지 | 스토리(+제품 사진) → 섹션 구성·문구 → 860px 초안 이미지 + 미리캔버스에 붙일 문구 파일 | 이 문서 ([0013](plans/0013-dipi-detail-page.md)) |
| ② 벌꿀툰 | 스토리 → 콘티(컷·대사) → Notability 에서 위에 그릴 컷별 PDF (한 페이지 = 한 컷: 칸 테두리·말풍선·연한 러프) | 예정 |
| ③ AI 러프 스케치 | 서버 Codex 이미지 생성으로 러프를 PDF 배경에 | 예정 (ChatGPT 사용 한도를 빨리 써서 품질 보고 결정) |

## 쓰는 법 (① 상세페이지)

```
#1_구천동벌꿀_디자인
  Evan   @디피 무주 구천동에서 아빠가 30년째 벌을 키워요. 매년 고지대로 옮겨 다니며 … (+ 제품 사진 몇 장)
  디피   🎨 만드는 중… → "첫 화면은 '왜 구천동벌꿀일까요?'로 열고 …" + 확인해 주세요: 용량, 검사 연도
         📄 detail-v1.jpg (860px 초안) · detail-v1-copy.txt (섹션별 문구)
  Evan   (스레드 답글) 생산자 섹션을 더 앞으로, 첫 화면 문구 더 짧게
  디피   ✏️ 고쳤어요 → detail-v2.jpg · detail-v2-copy.txt
```

- 부르기: `@디피 …` 또는 `디피야 …`. 디피 스레드 안에서는 멘션 없이 답글만 달아도 돼요 (다른 봇을 부른 글은 무시).
- 사진: 스레드에 붙인 이미지(png·jpg·gif·webp)를 디피가 직접 보고 어울리는 섹션에 넣어요. 스레드당 8장(메시지당 5장)까지. 사진이 모자라면 "📷 사진 자리: 채밀 장면" 처럼 찍을 장면을 비워 둬요.
- 지어내지 않기: 스토리에 없는 인증·수치·가격·용량은 `[확인 필요: …]` 로 노랗게 비워 두고 "확인해 주세요"에 모아요.
  식품 광고 규칙상 효능(면역·질병) 표현, 근거 없는 최상급은 쓰지 않아요.
- 마감은 미리캔버스에서: 초안 이미지는 구성·분량을 보는 용도예요. 문구 파일을 섹션 순서대로 복사해 미리캔버스 템플릿에 붙이면 돼요.

## 구조

| | 파피 | 리비 | 디피 |
|---|---|---|---|
| Slack 앱 | `SLACK_*` | `REVIEWER_SLACK_*` | `DESIGNER_SLACK_*` |
| 하는 일 | 앱 만들기·코드 수정·배포 | PR 리뷰 (읽기 전용) | 상세페이지 구성·문구·초안 이미지 |
| 모델 | Claude Code | Codex | Claude Code (`claude -p --json-schema`, 파피와 같은 로그인). 셸·파일 도구 없음, 첨부 사진 폴더만 읽기 |
| 기록 | `drafts`·`changes` | `reviews` | `designs` (스레드마다 스토리·페이지 JSON·대화·사진 목록·버전) |

- 그림: 봇이 만든 HTML 을 작업 서버의 헤드리스 Chromium(0011 과 같은 브라우저)으로 860px 폭 JPEG 로 찍어요. 네트워크는 전부 막고 사진은 `data:` 로 넣어요. 한 번에 하나, 다 그리면 브라우저를 닫아요. 최대 높이 20000px.
- 코드: `src/design/detailpage.ts` (스키마·프롬프트·HTML 템플릿), `src/flows/design.ts` (흐름), `src/slack/app.ts` (디피 앱 연결).

## 설정 (Evan 이 한 번)

1. Slack 앱: mujuhoney 에는 이미 있어요 (**디피** A0CSKLA9VCP, 표시 이름 디피). 다른 워크스페이스면 [`slack-designer-manifest.yaml`](../slack-designer-manifest.yaml) 로 만들고 App Home 에서 표시 이름을 '디피'로.
2. <https://api.slack.com/apps/A0CSKLA9VCP> → **Basic Information → App-Level Tokens → Generate Token**: 이름 `socket`, scope `connections:write` → `xapp-…`
3. **Install App → Install to Workspace** → **Bot User OAuth Token** `xoxb-…`
4. 토큰은 채팅에 붙이지 말고 서버에서 직접:
   ```bash
   ssh pipeline-bot
   sudo -u pipeline nano /home/pipeline/pipeline/.env
   #   DESIGNER_SLACK_BOT_TOKEN=xoxb-...
   #   DESIGNER_SLACK_APP_TOKEN=xapp-...
   sudo bash /home/pipeline/pipeline/deploy/update.sh   # 코드 반영 + 재시작
   journalctl -u pipeline -n 20 | grep 디피              # "디피(상세페이지)도 켜졌어요"
   ```
5. 채널에 초대: `#1_구천동벌꿀_디자인` 에서 `/invite @디피` (공개 채널이면 처음 답할 때 스스로 들어가지만, 멘션 없는 답글을 받으려면 채널 멤버여야 해요)

토큰이 없으면 디피는 꺼져 있고 파피·리비는 지금과 똑같이 돌아요.

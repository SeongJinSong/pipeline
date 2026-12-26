# host-check

Node 가 없거나 메모리가 작은 서버용 상태 점검이에요. 1분마다 잠깐 실행되고 끝나서 상주 메모리를 쓰지 않아요(실행 중 약 16MB). 서비스에는 손대지 않고 읽기만 해요.

| 알림 | 기준 |
|---|---|
| 서비스 멈춤 / 복구 | `WATCH_UNITS` 의 유닛이 2번 연속(약 2분) 안 보이면 한 번, 돌아오면 한 번 |
| 서비스 재시작 | 프로세스 시작 시각이 바뀌면. 사람이 배포하거나 재시작한 때도 와요 |
| 디스크 / 메모리 | 사용률 85% 이상 / 남은 메모리 10% 이하가 될 때와 회복될 때 한 번씩 |
| 스왑 | 사용률 50% 이상(`SWAP_ALERT_PCT`)이 될 때와 내려올 때 한 번씩. 스왑이 없는 서버는 건너뛰어요 |
| CPU | 최근 약 10분(`CPU_ALERT_MINUTES`) 평균이 45% 이상(`CPU_ALERT_PCT`)이 될 때와 35% 아래로 내려올 때 한 번씩 |
| 일일 요약 | 매일 9시(`DAILY_HOUR_KST`, KST) CPU 평균·최고, 남은 메모리 평균·최저 |

Slack 전송에 실패하면 다음 실행 때 다시 알려요. 서버 자체가 꺼지면 알릴 수 없어요.

## 설치

```bash
sudo install -D -m 0644 host_check.py /usr/local/lib/host-check/host_check.py
sudo install -m 0600 env.example /etc/host-check.env   # 처음 한 번만. 웹훅과 WATCH_UNITS 를 채워요
sudo install -m 0644 host-check.service host-check.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now host-check.timer
```

끄기: `sudo systemctl disable --now host-check.timer` · 테스트: `python3 -m unittest test_host_check`

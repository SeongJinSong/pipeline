'use strict';
// CPU·메모리 사용률 계산과 알림 상태. host-watch.js(서버)와 rds-watch.js(DB)가 같이 쓴다.

const CLEAR_MARGIN = 10; // 기준에서 이만큼(%p) 내려와야 풀린 것으로 본다. 기준 근처에서 알림이 반복되는 것을 막는다

// /proc/stat 첫 줄 → { busy, total } (부팅 후 누적 tick)
function parseCpu(text) {
  const m = text.match(/^cpu\s+(.+)$/m);
  if (!m) return null;
  const t = m[1].trim().split(/\s+/).slice(0, 8).map(Number); // user nice system idle iowait irq softirq steal
  if (t.length < 8 || t.some((n) => !Number.isFinite(n))) return null;
  const total = t.reduce((a, b) => a + b, 0);
  return { busy: total - t[3] - t[4], total };
}

// 1분마다 push 하면 최근 minutes 분 평균 사용률(%)을 돌려준다. 아직 안 찼으면 null
function cpuWindow(minutes) {
  let ticks = [];
  return (now) => {
    const last = ticks[ticks.length - 1];
    if (last && now.total <= last.total) ticks = [];
    ticks.push(now);
    if (ticks.length > minutes + 1) ticks.shift();
    if (ticks.length <= minutes) return null;
    return ((now.busy - ticks[0].busy) / (now.total - ticks[0].total)) * 100;
  };
}

// 기준을 넘을 때 'on', 충분히 회복됐을 때 'off', 그 밖에는 null
function level() {
  let bad = false;
  return (isBad, isClear) => {
    if (!bad && isBad) { bad = true; return 'on'; }
    if (bad && isClear) { bad = false; return 'off'; }
    return null;
  };
}

// 하루 평균·최고(또는 최저)를 모은다. take 하면 비운다
function dailyStat() {
  let s = null;
  return {
    add(v) {
      if (!s) s = { n: 0, sum: 0, min: v, max: v };
      s.n++; s.sum += v; s.min = Math.min(s.min, v); s.max = Math.max(s.max, v);
    },
    take() { const r = s && { avg: s.sum / s.n, min: s.min, max: s.max }; s = null; return r; },
  };
}

module.exports = { CLEAR_MARGIN, parseCpu, cpuWindow, level, dailyStat };

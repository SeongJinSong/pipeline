'use strict';
// host-watch: 서버 자체 상태 감시 (log-watch.js가 불러 씀)
//  - SSH: 로그인 성공은 매번 알림(SSH_TRUSTED_IPS 제외), 같은 IP의 실패가 10분에 SSH_FAIL_THRESHOLD회 넘으면 알림
//  - 서비스: WATCH_UNITS의 systemd 유닛이 멈추거나 재시작하면 알림, 복구되면 알림
//  - 자원: 디스크 사용률 DISK_ALERT_PCT% 이상, 남은 메모리 MEM_ALERT_PCT% 이하, 스왑 사용률 SWAP_ALERT_PCT% 이상이면 알림
//  - CPU: 최근 CPU_ALERT_MINUTES분 평균이 CPU_ALERT_PCT% 이상이면 알림
// 필요 권한: journal 읽기(systemd-journal 그룹), systemctl show(일반 사용자 가능)

const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { CLEAR_MARGIN, parseCpu, cpuWindow, level, dailyStat } = require('./usage');

function num(v, d) { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? n : d; }
function log(...a) { console.log(new Date().toISOString(), ...a); }
function safeIp(ip) { return typeof ip === 'string' && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : '?'; }
function safeUser(u) { return typeof u === 'string' ? u.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32) || '?' : '?'; }

function start({ slack, server }) {
  const CFG = {
    sshUnit: process.env.SSH_UNIT || 'sshd',
    sshFailThreshold: num(process.env.SSH_FAIL_THRESHOLD, 10),
    sshFailWindowMin: num(process.env.SSH_FAIL_WINDOW_MINUTES, 10),
    sshFailDedupMin: num(process.env.SSH_FAIL_DEDUP_MINUTES, 60),
    sshNotifyLogin: process.env.SSH_NOTIFY_LOGIN !== '0',
    sshLoginDedupMin: num(process.env.SSH_LOGIN_DEDUP_MINUTES, 360),
    sshTrusted: new Set((process.env.SSH_TRUSTED_IPS || '').split(/[\s,]+/).filter(Boolean)),
    units: (process.env.WATCH_UNITS || '').split(/[\s,]+/).filter(Boolean),
    diskPaths: (process.env.DISK_PATHS || '/').split(/[\s,]+/).filter(Boolean),
    diskPct: num(process.env.DISK_ALERT_PCT, 85),
    memPct: num(process.env.MEM_ALERT_PCT, 10),
    swapPct: num(process.env.SWAP_ALERT_PCT, 50),
    cpuPct: num(process.env.CPU_ALERT_PCT, 45),
    cpuMinutes: num(process.env.CPU_ALERT_MINUTES, 10),
  };
  const tag = `*[${server}]*`;
  const sshDaily = { fails: 0, ips: {} };

  // ---------- SSH ----------
  const failHits = new Map(); // ip -> [ts]
  const failAlerted = new Map(); // ip -> ts
  const loginAlerted = new Map(); // user|ip -> ts (같은 사람·IP의 로그인은 SSH_LOGIN_DEDUP_MINUTES에 한 번만)

  function onSshLine(msg) {
    let m;
    if ((m = msg.match(/^Accepted (\S+) for (\S+) from (\S+) port/))) {
      const ip = safeIp(m[3]);
      const key = `${safeUser(m[2])}|${ip}`;
      const last = loginAlerted.get(key);
      if (CFG.sshNotifyLogin && !CFG.sshTrusted.has(ip) && (!last || Date.now() - last > CFG.sshLoginDedupMin * 60000)) {
        loginAlerted.set(key, Date.now());
        slack(`:key: ${tag} SSH 로그인 성공: 사용자 ${safeUser(m[2])}, IP ${ip} (${safeUser(m[1])}). 같은 사용자·IP는 ${Math.round(CFG.sshLoginDedupMin / 60)}시간 동안 다시 알리지 않아요. 본인이 아니면 바로 확인하세요.`);
      }
      return;
    }
    m = msg.match(/^Invalid user (\S*) from (\S+) port/) ||
        msg.match(/^Failed \S+ for (?:invalid user )?(\S+) from (\S+) port/) ||
        msg.match(/^Connection closed by (?:authenticating|invalid) user (\S+) (\S+) port \d+ \[preauth\]/);
    if (!m) return;
    const ip = safeIp(m[2]);
    sshDaily.fails++;
    if (sshDaily.ips[ip] !== undefined || Object.keys(sshDaily.ips).length < 5000) sshDaily.ips[ip] = (sshDaily.ips[ip] || 0) + 1;
    const now = Date.now();
    const arr = (failHits.get(ip) || []).filter((t) => now - t < CFG.sshFailWindowMin * 60000);
    arr.push(now);
    failHits.set(ip, arr);
    const last = failAlerted.get(ip);
    if (arr.length > CFG.sshFailThreshold && (!last || now - last > CFG.sshFailDedupMin * 60000)) {
      failAlerted.set(ip, now);
      slack(`:warning: ${tag} IP ${ip} 에서 ${CFG.sshFailWindowMin}분 동안 SSH 로그인 실패 ${arr.length}회 (마지막 사용자 이름: ${safeUser(m[1])}).`);
    }
  }

  function followSsh() {
    const p = spawn('journalctl', ['-f', '-n', '0', '-o', 'json', '-u', CFG.sshUnit], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop();
      if (buf.length > 1024 * 1024) buf = '';
      for (const line of lines) {
        if (!line) continue;
        try {
          const e = JSON.parse(line);
          if (typeof e.MESSAGE === 'string') onSshLine(e.MESSAGE);
        } catch { /* skip */ }
      }
    });
    p.stderr.on('data', (d) => log('journalctl:', d.toString().trim()));
    p.on('exit', (code) => { log('journalctl exited', code, '- 30초 뒤 다시 시작'); setTimeout(followSsh, 30000); });
  }

  setInterval(() => {
    const now = Date.now();
    for (const [ip, arr] of failHits) {
      const keep = arr.filter((t) => now - t < CFG.sshFailWindowMin * 60000);
      if (keep.length) failHits.set(ip, keep); else failHits.delete(ip);
    }
    for (const [ip, t] of failAlerted) if (now - t > CFG.sshFailDedupMin * 60000) failAlerted.delete(ip);
  }, 60000).unref();

  // ---------- systemd 서비스 ----------
  const unitState = new Map(); // unit -> { active, restarts }

  function checkUnits() {
    if (!CFG.units.length) return;
    execFile('systemctl', ['show', '--property=Id,ActiveState,SubState,NRestarts', ...CFG.units], { timeout: 10000 }, (err, out) => {
      if (err) { log('systemctl show failed', err.message); return; }
      for (const block of out.trim().split(/\n\s*\n/)) {
        const p = {};
        for (const l of block.split('\n')) { const i = l.indexOf('='); if (i > 0) p[l.slice(0, i)] = l.slice(i + 1); }
        const id = (p.Id || '').replace(/\.service$/, '');
        if (!id) continue;
        const active = p.ActiveState === 'active';
        const restarts = num(p.NRestarts, 0);
        const prev = unitState.get(id);
        unitState.set(id, { active, restarts });
        if (!prev) {
          if (!active) slack(`:red_circle: ${tag} 서비스 ${id} 가 실행 중이 아니에요 (${p.ActiveState}/${p.SubState}).`);
          continue;
        }
        if (prev.active && !active) slack(`:red_circle: ${tag} 서비스 ${id} 가 멈췄어요 (${p.ActiveState}/${p.SubState}).`);
        else if (!prev.active && active) slack(`:large_green_circle: ${tag} 서비스 ${id} 가 다시 실행 중이에요.`);
        else if (active && restarts > prev.restarts) slack(`:arrows_counterclockwise: ${tag} 서비스 ${id} 가 저절로 재시작됐어요 (누적 ${restarts}회). 죽었다 살아난 거라 로그를 확인해 보세요.`);
      }
    });
  }

  // ---------- 디스크, 메모리, 스왑 ----------
  const resAlert = new Map(); // key -> bool (알림 상태)
  const memDay = dailyStat(); // 남은 메모리 %

  function edge(key, bad, onMsg, offMsg) {
    const was = resAlert.get(key) || false;
    if (bad && !was) slack(onMsg);
    if (!bad && was) slack(offMsg);
    resAlert.set(key, bad);
  }

  function checkResources() {
    for (const p of CFG.diskPaths) {
      try {
        const s = fs.statfsSync(p);
        const used = 100 - (s.bavail / s.blocks) * 100;
        const freeGb = (s.bavail * s.bsize / 1e9).toFixed(1);
        edge(`disk:${p}`, used >= CFG.diskPct,
          `:floppy_disk: ${tag} 디스크 ${p} 사용률 ${used.toFixed(0)}% (남은 공간 ${freeGb}GB).`,
          `:white_check_mark: ${tag} 디스크 ${p} 사용률이 ${used.toFixed(0)}%로 내려왔어요.`);
      } catch (e) { log('statfs failed', p, e.message); }
    }
    try {
      const mi = fs.readFileSync('/proc/meminfo', 'utf8');
      const total = num((mi.match(/MemTotal:\s+(\d+)/) || [])[1], 0);
      const avail = num((mi.match(/MemAvailable:\s+(\d+)/) || [])[1], 0);
      if (total) {
        const pct = (avail / total) * 100;
        memDay.add(pct);
        edge('mem', pct <= CFG.memPct,
          `:warning: ${tag} 남은 메모리 ${pct.toFixed(0)}% (${Math.round(avail / 1024)}MB). 앱이 강제 종료될 수 있어요.`,
          `:white_check_mark: ${tag} 남은 메모리가 ${pct.toFixed(0)}%로 회복됐어요.`);
      }
      const swapTotal = num((mi.match(/SwapTotal:\s+(\d+)/) || [])[1], 0);
      const swapFree = num((mi.match(/SwapFree:\s+(\d+)/) || [])[1], 0);
      if (swapTotal) { // 스왑이 없는 서버는 건너뜀
        const pct = 100 - (swapFree / swapTotal) * 100;
        edge('swap', pct >= CFG.swapPct,
          `:warning: ${tag} 스왑 사용률 ${pct.toFixed(0)}%. 메모리가 새는 서비스가 있는지 확인해 보세요.`,
          `:white_check_mark: ${tag} 스왑 사용률이 ${pct.toFixed(0)}%로 내려왔어요.`);
      }
    } catch (e) { log('meminfo failed', e.message); }
  }

  // ---------- CPU ----------
  const cpuAvg = cpuWindow(CFG.cpuMinutes);
  const cpuLevel = level();
  const cpuDay = dailyStat();

  function checkCpu() {
    try {
      const ticks = parseCpu(fs.readFileSync('/proc/stat', 'utf8'));
      const pct = ticks && cpuAvg(ticks);
      if (pct == null) return;
      cpuDay.add(pct);
      const c = cpuLevel(pct >= CFG.cpuPct, pct < CFG.cpuPct - CLEAR_MARGIN);
      if (c === 'on') slack(`:fire: ${tag} CPU 가 최근 ${CFG.cpuMinutes}분 평균 ${pct.toFixed(0)}%예요. 오래 도는 작업이 있는지 확인해 보세요.`);
      if (c === 'off') slack(`:white_check_mark: ${tag} CPU 가 ${pct.toFixed(0)}%로 내려왔어요.`);
    } catch (e) { log('cpu check failed', e.message); }
  }

  followSsh();
  checkUnits();
  checkResources();
  checkCpu();
  setInterval(checkUnits, 60000);
  setInterval(checkCpu, 60000);
  setInterval(checkResources, 5 * 60000);
  log('host-watch started', { server, units: CFG.units, sshUnit: CFG.sshUnit });

  return {
    // 일일 요약에 붙일 자원 사용량과 SSH 실패 통계 (가져가면 비움)
    takeDaily(topN = 10) {
      const c = cpuDay.take(), m = memDay.take();
      let text = '';
      if (c && m) text += `\n${tag} CPU 평균 ${c.avg.toFixed(0)}%, 최고 ${c.max.toFixed(0)}% · 남은 메모리 평균 ${m.avg.toFixed(0)}%, 최저 ${m.min.toFixed(0)}%`;
      if (sshDaily.fails) {
        const top = Object.entries(sshDaily.ips).sort((a, b) => b[1] - a[1]).slice(0, topN);
        text += `\n*[${server}] SSH 로그인 실패* 총 ${sshDaily.fails}건\nIP: ` + top.map(([ip, n]) => `${ip} ${n}`).join(', ');
        sshDaily.fails = 0; sshDaily.ips = {};
      }
      return text;
    },
    _onSshLine: onSshLine,
  };
}

module.exports = { start };

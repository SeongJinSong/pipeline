#!/usr/bin/env node
// log-watch: Caddy JSON 접속 로그를 읽고 보안 관련 이벤트를 슬랙으로 보낸다.
// 외부 의존성 없음 (Node 18+ 내장 fetch 사용).
//
// 규칙
//  - 5xx: 즉시 알림 (같은 앱·경로·코드는 DEDUP_MINUTES에 한 번)
//  - 401/403: 같은 IP가 BURST_WINDOW_MINUTES 안에 BURST_THRESHOLD회 초과 시 알림
//  - 400/404: 하루 한 번 상위 경로·IP 요약 (DAILY_HOUR_KST 시)
//  - 3xx, 2xx: 무시
// 슬랙에는 앱 이름, 메서드, 경로(쿼리 문자열 제외), 상태 코드, 건수, IP만 보낸다.

'use strict';

const fs = require('fs');
const path = require('path');

// ---------- 설정 ----------
loadEnvFile(process.env.LOG_WATCH_ENV || path.join(__dirname, '.env'));

const CFG = {
  webhook: process.env.SLACK_WEBHOOK_URL || '',
  logDir: process.env.LOG_DIR || '/var/log/caddy',
  // access-<app>.log 형식 파일을 감시한다. 파일 이름의 <app>이 앱 태그가 된다.
  filePattern: new RegExp(process.env.LOG_FILE_REGEX || '^access-(.+)\\.log$'),
  stateFile: process.env.STATE_FILE || '/var/lib/log-watch/state.json',
  pollMs: num(process.env.POLL_MS, 2000),
  dedupMinutes: num(process.env.DEDUP_MINUTES, 10),
  burstWindowMinutes: num(process.env.BURST_WINDOW_MINUTES, 5),
  burstThreshold: num(process.env.BURST_THRESHOLD, 20),
  dailyHourKst: num(process.env.DAILY_HOUR_KST, 9),
  topN: num(process.env.TOP_N, 10),
  dryRun: process.env.DRY_RUN === '1',
  server: (process.env.SERVER_NAME || require('os').hostname()).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40),
  hostWatch: process.env.HOST_WATCH !== '0',
};

// ---------- 유틸 ----------
function num(v, d) { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? n : d; }

function loadEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

function log(...a) { console.log(new Date().toISOString(), ...a); }

function kstNow() { return new Date(Date.now() + 9 * 3600 * 1000); }
function kstDateKey(d = kstNow()) { return d.toISOString().slice(0, 10); }

// 쿼리 문자열을 버리고 길이를 제한한 경로
function cleanPath(uri) {
  if (typeof uri !== 'string') return '?';
  let p = uri.split('?')[0].split('#')[0];
  if (p.length > 120) p = p.slice(0, 117) + '...';
  // 슬랙 서식/멘션 깨짐 방지
  return p.replace(/[<>&`*_~|]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] || '\\' + c));
}

function safeIp(ip) {
  if (typeof ip !== 'string') return '?';
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : '?';
}

// ---------- 상태 (일일 집계, 재시작해도 유지) ----------
let startupScanDone = false;
let host = null;
let rds = null;
let cdn = null;
let state = { since: Date.now(), lastDailySent: null, counts: {} };
// counts[app] = { '404': { paths: {p: n}, ips: {ip: n}, total }, '400': {...} }

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(CFG.stateFile, 'utf8'));
    if (s && typeof s === 'object' && s.counts) state = s;
  } catch {
    // 처음 실행: 오늘 요약 시각이 이미 지났으면 내일부터 보낸다
    if (kstNow().getUTCHours() >= CFG.dailyHourKst) state.lastDailySent = kstDateKey();
  }
}

let stateDirty = false;
function saveState() {
  if (!stateDirty) return;
  try {
    fs.mkdirSync(path.dirname(CFG.stateFile), { recursive: true });
    const tmp = CFG.stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, CFG.stateFile);
    stateDirty = false;
  } catch (e) { log('state save failed:', e.message); }
}

function bump(obj, key, maxKeys = 5000) {
  if (obj[key] === undefined && Object.keys(obj).length >= maxKeys) key = '(기타)';
  obj[key] = (obj[key] || 0) + 1;
}

// ---------- 슬랙 ----------
const sendQueue = [];
let sending = false;

function slack(text) {
  sendQueue.push(text);
  if (!sending) drain();
}

async function drain() {
  sending = true;
  while (sendQueue.length) {
    const text = sendQueue.shift();
    if (CFG.dryRun || !CFG.webhook) {
      log('[slack:dry-run]', text.replace(/\n/g, ' | '));
      continue;
    }
    try {
      const res = await fetch(CFG.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.status === 429) {
        const wait = num(res.headers.get('retry-after'), 30) * 1000;
        sendQueue.unshift(text);
        await sleep(wait);
      } else if (!res.ok) {
        log('slack send failed', res.status);
      }
    } catch (e) {
      log('slack send error', e.message);
    }
    await sleep(1100); // 웹훅은 초당 1건 권장
  }
  sending = false;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------- 규칙 ----------
const lastAlert = new Map(); // key -> ts(ms)
function shouldAlert(key) {
  const now = Date.now();
  const prev = lastAlert.get(key);
  if (prev && now - prev < CFG.dedupMinutes * 60000) return false;
  lastAlert.set(key, now);
  return true;
}

// 5xx: 묶어서 보내기 위해 키별로 억제 기간 동안 건수를 센다
const suppressed5xx = new Map(); // key -> count during suppression
// 경로가 제각각인 5xx가 쏟아질 때를 대비한 전체 상한: DEDUP_MINUTES 동안 MAX_5XX_ALERTS건
const MAX_5XX_ALERTS = num(process.env.MAX_5XX_ALERTS, 15);
let window5xx = { start: Date.now(), sent: 0, dropped: {} };
function flush5xxWindow() {
  const dropped = Object.entries(window5xx.dropped);
  if (dropped.length) {
    const total = dropped.reduce((a, [, n]) => a + n, 0);
    slack(`:rotating_light: 지난 ${CFG.dedupMinutes}분간 알림 상한을 넘어 보내지 않은 5xx ${total}건: ` +
      dropped.sort((a, b) => b[1] - a[1]).slice(0, CFG.topN).map(([k, n]) => `[${k}] ${n}`).join(', '));
  }
  window5xx = { start: Date.now(), sent: 0, dropped: {} };
}
setInterval(() => { if (Date.now() - window5xx.start >= CFG.dedupMinutes * 60000) flush5xxWindow(); }, 10000).unref();

const authHits = new Map(); // `${app}|${ip}` -> [ts...]

function handleEntry(app, e) {
  const status = Number(e.status);
  if (!Number.isFinite(status) || status < 400) return;

  const req = e.request || {};
  // client_ip는 Caddy가 trusted_proxies(Cloudflare 대역, 127.0.0.1)일 때만 CF-Connecting-IP로 채운다.
  // 헤더를 직접 믿으면 Cloudflare를 거치지 않은 요청이 IP를 위조할 수 있어서 헤더는 보지 않는다.
  const ip = safeIp(req.client_ip || req.remote_ip);
  const method = typeof req.method === 'string' ? req.method.slice(0, 10) : '?';
  const p = cleanPath(req.uri);

  if (status >= 500) {
    const key = `5xx|${app}|${status}|${method}|${p}`;
    if (window5xx.sent >= MAX_5XX_ALERTS && !lastAlert.has(key)) {
      window5xx.dropped[app] = (window5xx.dropped[app] || 0) + 1;
      return;
    }
    if (shouldAlert(key)) {
      window5xx.sent++;
      const extra = suppressed5xx.get(key);
      suppressed5xx.set(key, 0);
      slack(`:rotating_light: *[${app}]* ${status} ${method} \`${p}\` (IP ${ip})` +
        (extra ? `\n지난 ${CFG.dedupMinutes}분간 같은 오류 ${extra}건 더 있었어요.` : ''));
    } else {
      suppressed5xx.set(key, (suppressed5xx.get(key) || 0) + 1);
    }
    return;
  }

  if (status === 401 || status === 403) {
    const k = `${app}|${ip}`;
    const now = Date.now();
    const windowMs = CFG.burstWindowMinutes * 60000;
    const arr = (authHits.get(k) || []).filter((t) => now - t < windowMs);
    arr.push(now);
    authHits.set(k, arr);
    if (arr.length > CFG.burstThreshold && shouldAlert(`auth|${k}`)) {
      slack(`:warning: *[${app}]* IP ${ip} 에서 ${CFG.burstWindowMinutes}분 동안 401/403 ${arr.length}회 ` +
        `(마지막: ${status} ${method} \`${p}\`). 무차별 대입 시도일 수 있어요.`);
    }
    return;
  }

  if (status === 404 || status === 400) {
    const a = (state.counts[app] ||= {});
    const c = (a[status] ||= { total: 0, paths: {}, ips: {} });
    c.total++;
    bump(c.paths, p);
    bump(c.ips, ip);
    stateDirty = true;
  }
}

// 오래된 401/403 기록 정리
setInterval(() => {
  const now = Date.now();
  const windowMs = CFG.burstWindowMinutes * 60000;
  for (const [k, arr] of authHits) {
    const keep = arr.filter((t) => now - t < windowMs);
    if (keep.length) authHits.set(k, keep); else authHits.delete(k);
  }
  for (const [k, t] of lastAlert) if (now - t > CFG.dedupMinutes * 60000 * 2) lastAlert.delete(k);
}, 60000).unref();

// ---------- 일일 요약 ----------
function topEntries(obj, n) {
  return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
}

function buildDailySummary(counts, label, extra = '') {
  const apps = Object.keys(counts).sort();
  if (!apps.length && !extra) return `:bar_chart: *[${CFG.server}] 일일 요약 (${label})* 400/404 요청과 SSH 로그인 실패가 없었어요.`;
  const lines = [`:bar_chart: *[${CFG.server}] 일일 요약 (${label})*`];
  for (const app of apps) {
    for (const code of ['404', '400']) {
      const c = counts[app][code];
      if (!c || !c.total) continue;
      lines.push(`\n*[${app}] ${code}* 총 ${c.total}건`);
      lines.push('경로: ' + topEntries(c.paths, CFG.topN).map(([p, n]) => `\`${p}\` ${n}`).join(', '));
      lines.push('IP: ' + topEntries(c.ips, CFG.topN).map(([ip, n]) => `${ip} ${n}`).join(', '));
    }
  }
  if (extra) lines.push(extra);
  return lines.join('\n');
}

// 400/404 집계는 요약을 보낼 때만 비운다. 서버가 9시에 꺼져 있었으면 다시 켜진 뒤 보낸다.
function maybeSendDaily() {
  const now = kstNow();
  const today = kstDateKey(now);
  if (now.getUTCHours() >= CFG.dailyHourKst && state.lastDailySent !== today) {
    const since = state.since ? new Date(state.since + 9 * 3600 * 1000).toISOString().slice(5, 16).replace('T', ' ') : '?';
    slack(buildDailySummary(state.counts, `${since} ~ ${today.slice(5)} ${CFG.dailyHourKst}:00 KST`, (host ? host.takeDaily(CFG.topN) : '') + (rds ? rds.takeDaily() : '') + (cdn ? cdn.takeDaily() : '')));
    state.counts = {};
    state.since = Date.now();
    state.lastDailySent = today;
    stateDirty = true;
    saveState();
  }
}

// ---------- 파일 tail ----------
// 파일별로 inode와 읽은 위치를 기억한다. Caddy가 로그를 굴리면(파일 이름 변경 후 새 파일 생성)
// inode가 바뀌므로 새 파일을 처음부터 읽는다.
const files = new Map(); // fullpath -> { app, ino, pos, buf }

function scanDir() {
  let names;
  try { names = fs.readdirSync(CFG.logDir); } catch (e) {
    if (!scanDir.warned) { log('접속 로그 폴더를 못 읽어서 접속 로그 감시는 쉬어요:', e.message); scanDir.warned = true; }
    return;
  }
  for (const name of names) {
    const m = name.match(CFG.filePattern);
    if (!m) continue;
    const full = path.join(CFG.logDir, name);
    if (!files.has(full)) {
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      // 시작할 때 있던 파일은 끝부터 읽고(과거 로그로 알림 폭탄 방지), 실행 중 새로 생긴 파일은 처음부터 읽는다
      files.set(full, { app: m[1], ino: st.ino, pos: startupScanDone ? 0 : st.size, buf: '' });
      log('watching', full, 'as', m[1]);
    }
  }
}

function readNew(full, f) {
  let st;
  try { st = fs.statSync(full); } catch { return; }
  if (st.ino !== f.ino || st.size < f.pos) {
    f.ino = st.ino; f.pos = 0; f.buf = '';
  }
  if (st.size === f.pos) return;
  const max = 8 * 1024 * 1024; // 한 번에 최대 8MB
  const len = Math.min(st.size - f.pos, max);
  const b = Buffer.alloc(len);
  let fd;
  try {
    fd = fs.openSync(full, 'r');
    fs.readSync(fd, b, 0, len, f.pos);
  } catch (e) { log('read failed', full, e.message); return; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  f.pos += len;
  f.buf += b.toString('utf8');
  const lines = f.buf.split('\n');
  f.buf = lines.pop();
  if (f.buf.length > 1024 * 1024) f.buf = ''; // 비정상적으로 긴 줄 버림
  for (const line of lines) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    try { handleEntry(f.app, e); } catch (err) { log('handle error', err.message); }
  }
}

function tick() {
  for (const [full, f] of files) readNew(full, f);
}

// ---------- 실행 ----------
function main() {
  if (process.argv.includes('--test')) {
    slack(':white_check_mark: log-watch 테스트 메시지예요. 이 채널로 서버 보안 알림이 와요.');
    return;
  }
  if (!CFG.webhook && !CFG.dryRun) log('SLACK_WEBHOOK_URL 이 없어서 알림을 로그로만 남겨요.');
  loadState();
  if (CFG.hostWatch) host = require('./host-watch').start({ slack, server: CFG.server });
  rds = require('./rds-watch').start({ slack }); // RDS_INSTANCE 가 있을 때만
  if (!state.cdn) state.cdn = {};
  cdn = require('./cdn-watch').start({ slack, store: state.cdn, save: () => { stateDirty = true; } }); // CDN_DISTRIBUTIONS 가 있을 때만
  scanDir();
  startupScanDone = true;
  setInterval(tick, CFG.pollMs);
  setInterval(scanDir, 10000);
  setInterval(saveState, 30000);
  setInterval(maybeSendDaily, 60000);
  const stop = () => { saveState(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  log('log-watch started', { server: CFG.server, logDir: CFG.logDir, dryRun: CFG.dryRun || !CFG.webhook });
}

if (require.main === module) main();

module.exports = { handleEntry, buildDailySummary, cleanPath, _state: () => state, _CFG: CFG };

#!/usr/bin/env node
'use strict';
// rds-watch: RDS 의 CPU·남은 메모리를 CloudWatch 에서 읽어 기준을 넘을 때와 회복될 때 알린다 (log-watch.js가 불러 씀)
// DB 에 접속하지 않는다. 필요 권한: 서버 IAM 역할의 cloudwatch:GetMetricData
// AWS CLI 는 한 번에 메모리를 수십 MB 써서 log-watch 상한(96M)에 맞지 않는다. 그래서 요청 하나만 직접 서명한다.
// 확인: node rds-watch.js --once  (AWS_ACCESS_KEY_ID 등이 환경변수에 있으면 그것을, 없으면 서버 역할을 쓴다)

const crypto = require('crypto');
const { CLEAR_MARGIN, level, dailyStat } = require('./usage');

function num(v, d) { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? n : d; }
function log(...a) { console.log(new Date().toISOString(), ...a); }
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();

// AWS Signature V4. 경로는 '/', 쿼리 문자열은 없는 POST 만 지원한다
function sign({ host, region, service, headers, body, creds, now = new Date() }) {
  const date = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const all = { ...headers, host, 'x-amz-date': date };
  if (creds.token) all['x-amz-security-token'] = creds.token;
  const names = Object.keys(all).sort();
  const signed = names.join(';');
  const canonical = ['POST', '/', '', ...names.map((n) => `${n}:${all[n]}`), '', signed, sha256(body)].join('\n');
  const scope = `${date.slice(0, 8)}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');
  const key = [region, service, 'aws4_request'].reduce(hmac, hmac(`AWS4${creds.secret}`, date.slice(0, 8)));
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  delete all.host; // fetch 가 채운다
  all.authorization = `AWS4-HMAC-SHA256 Credential=${creds.id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  return all;
}

// 서버 역할의 임시 자격 증명 (IMDSv2)
let cached = null;
async function credentials() {
  const e = process.env;
  if (e.AWS_ACCESS_KEY_ID) return { id: e.AWS_ACCESS_KEY_ID, secret: e.AWS_SECRET_ACCESS_KEY, token: e.AWS_SESSION_TOKEN };
  if (cached && cached.expires - Date.now() > 5 * 60000) return cached;
  const base = 'http://169.254.169.254/latest';
  const get = async (url, opt) => {
    const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`서버 역할 조회 실패 (${r.status})`);
    return r.text();
  };
  const token = await get(`${base}/api/token`, { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '300' } });
  const headers = { 'x-aws-ec2-metadata-token': token };
  const path = `${base}/meta-data/iam/security-credentials/`;
  const role = (await get(path, { headers })).trim();
  const c = JSON.parse(await get(path + role, { headers }));
  cached = { id: c.AccessKeyId, secret: c.SecretAccessKey, token: c.Token, expires: Date.parse(c.Expiration) };
  return cached;
}

// start, end 는 초 단위. cdn-watch.js 도 쓴다
async function getMetricData({ region, queries, start, end }) {
  const host = `monitoring.${region}.amazonaws.com`;
  const body = JSON.stringify({ MetricDataQueries: queries, StartTime: start, EndTime: end, ScanBy: 'TimestampDescending' });
  const headers = { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'GraniteServiceVersion20100801.GetMetricData' };
  const res = await fetch(`https://${host}/`, {
    method: 'POST',
    headers: sign({ host, region, service: 'monitoring', headers, body, creds: await credentials() }),
    body,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  // 오류 본문에는 계정·역할 ARN 이 들어 있어서 종류만 남긴다
  if (!res.ok) throw new Error(`CloudWatch ${res.status} ${String(data.__type || '').split('#').pop().replace(/\W/g, '')}`.trim());
  return data;
}

// 최근 minutes 개의 1분 값 평균. CloudWatch 는 몇 분 늦게 쌓여서 조회 구간은 더 넓게 잡는다
async function readMetrics({ region, db, minutes }) {
  const end = Math.floor(Date.now() / 1000);
  const query = (Id, MetricName) => ({
    Id,
    MetricStat: { Metric: { Namespace: 'AWS/RDS', MetricName, Dimensions: [{ Name: 'DBInstanceIdentifier', Value: db }] }, Period: 60, Stat: 'Average' },
  });
  const queries = [query('cpu', 'CPUUtilization'), query('mem', 'FreeableMemory')];
  return summarize(await getMetricData({ region, queries, start: end - (minutes + 10) * 60, end }), minutes);
}

function summarize(data, minutes) {
  const avg = (id) => {
    const r = (data.MetricDataResults || []).find((x) => x.Id === id);
    const v = ((r && r.Values) || []).slice(0, minutes);
    if (v.length < Math.ceil(minutes / 2)) throw new Error('최근 지표가 없음');
    return v.reduce((a, b) => a + b, 0) / v.length;
  };
  return { cpu: avg('cpu'), memMb: avg('mem') / 1048576 };
}

function config(env = process.env) {
  return {
    db: (env.RDS_INSTANCE || '').replace(/[^A-Za-z0-9-]/g, ''),
    region: env.AWS_REGION || 'ap-northeast-2',
    cpuPct: num(env.RDS_CPU_ALERT_PCT, 45),
    memMb: num(env.RDS_MEM_ALERT_MB, 70),
    minutes: num(env.CPU_ALERT_MINUTES, 10),
  };
}

const MISS_ALERT = 3; // 연속 이만큼(약 15분) 못 읽으면 알린다

function createChecker({ slack, cfg, read = readMetrics }) {
  const tag = `*[RDS ${cfg.db}]*`;
  const cpuLevel = level(), memLevel = level(), readLevel = level();
  const cpuDay = dailyStat(), memDay = dailyStat();
  let misses = 0;

  async function check() {
    let m;
    try { m = await read(cfg); } catch (e) {
      log('rds-watch failed:', e.message);
      if (readLevel(++misses >= MISS_ALERT, false)) slack(`:warning: ${tag} CPU·메모리 지표를 15분째 못 읽고 있어요 (${e.message}). DB 가 켜져 있는지, 서버 권한이 맞는지 확인해 보세요.`);
      return;
    }
    misses = 0;
    if (readLevel(false, true)) slack(`:white_check_mark: ${tag} 지표를 다시 읽고 있어요.`);
    cpuDay.add(m.cpu); memDay.add(m.memMb);
    const cpu = `${m.cpu.toFixed(0)}%`, mem = `${m.memMb.toFixed(0)}MB`;
    const c = cpuLevel(m.cpu >= cfg.cpuPct, m.cpu < cfg.cpuPct - CLEAR_MARGIN);
    if (c === 'on') slack(`:fire: ${tag} CPU 가 최근 ${cfg.minutes}분 평균 ${cpu}예요. 무거운 쿼리가 있는지 확인해 보세요.`);
    if (c === 'off') slack(`:white_check_mark: ${tag} CPU 가 ${cpu}로 내려왔어요.`);
    const l = memLevel(m.memMb <= cfg.memMb, m.memMb >= cfg.memMb * 1.2);
    if (l === 'on') slack(`:warning: ${tag} 남은 메모리가 ${mem}예요. DB 가 느려지거나 재시작될 수 있어요.`);
    if (l === 'off') slack(`:white_check_mark: ${tag} 남은 메모리가 ${mem}로 회복됐어요.`);
  }

  function takeDaily() {
    const c = cpuDay.take(), m = memDay.take();
    if (!c || !m) return '';
    return `\n${tag} CPU 평균 ${c.avg.toFixed(0)}%, 최고 ${c.max.toFixed(0)}% · 남은 메모리 평균 ${m.avg.toFixed(0)}MB, 최저 ${m.min.toFixed(0)}MB`;
  }
  return { check, takeDaily };
}

function start({ slack }) {
  const cfg = config();
  if (!cfg.db) return null;
  const w = createChecker({ slack, cfg });
  w.check();
  setInterval(w.check, 5 * 60000);
  log('rds-watch started', cfg);
  return w;
}

module.exports = { start, sign, getMetricData, summarize, config, createChecker };

if (require.main === module && process.argv.includes('--once')) {
  readMetrics(config()).then(
    (m) => console.log(`CPU ${m.cpu.toFixed(1)}%, 남은 메모리 ${m.memMb.toFixed(0)}MB`),
    (e) => { console.error(e.message); process.exitCode = 1; },
  );
}

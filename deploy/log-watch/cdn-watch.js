#!/usr/bin/env node
'use strict';
// cdn-watch: CloudFront 의 이번 달 전송량·요청 수를 CloudWatch 에서 읽어 무료 한도에 가까워지면 알린다 (log-watch.js가 불러 씀)
// 필요 권한: 서버 IAM 역할의 cloudwatch:GetMetricData (rds-watch.js 와 같다)
// 확인: node cdn-watch.js --once

const { getMetricData } = require('./rds-watch');
const { level } = require('./usage');

const REGION = 'us-east-1'; // CloudFront 지표는 여기에만 쌓인다
const STEPS = [50, 90, 100]; // 무료 한도의 몇 %에서 알릴지
const MISS_ALERT = 3; // 1시간마다 읽으므로 약 3시간
const GB = 1e9;

function log(...a) { console.log(new Date().toISOString(), ...a); }
function num(v, d) { const n = Number(v); return n > 0 ? n : d; }

function config(env = process.env) {
  return {
    ids: (env.CDN_DISTRIBUTIONS || '').split(/[\s,]+/).filter((s) => /^[A-Z0-9]+$/.test(s)),
    freeGb: num(env.CDN_FREE_GB, 1000),
    freeRequests: num(env.CDN_FREE_REQUESTS, 10000000),
  };
}

// 요금은 UTC 달력의 한 달로 계산된다
const monthKey = (now) => now.toISOString().slice(0, 7);

function buildQueries(ids) {
  return ids.flatMap((id, i) => [['bytes', 'BytesDownloaded'], ['requests', 'Requests']].map(([name, MetricName]) => ({
    Id: `${name}${i}`,
    MetricStat: {
      Metric: { Namespace: 'AWS/CloudFront', MetricName, Dimensions: [{ Name: 'DistributionId', Value: id }, { Name: 'Region', Value: 'Global' }] },
      Period: 86400,
      Stat: 'Sum',
    },
  })));
}

// 쓴 적이 없으면 값이 비어 온다. 0 으로 본다
function total(data, name) {
  return (data.MetricDataResults || [])
    .filter((r) => r.Id.startsWith(name))
    .flatMap((r) => r.Values || [])
    .reduce((a, b) => a + b, 0);
}

async function readMonth(cfg, now = new Date()) {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
  const end = Math.floor(now / 1000);
  if (end - start < 3600) return { gb: 0, requests: 0 }; // 달이 막 바뀌었다
  const data = await getMetricData({ region: REGION, queries: buildQueries(cfg.ids), start, end });
  return { gb: total(data, 'bytes') / GB, requests: total(data, 'requests') };
}

const fmtGb = (v) => `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')}GB`;
const fmtCount = (v) => `${Math.round(v).toLocaleString('en-US')}건`;

// store: { month, sent } 를 담아 두는 객체. 재시작해도 같은 알림을 다시 보내지 않게 log-watch 상태 파일에 저장된다
function createChecker({ slack, cfg, store, save = () => {}, read = readMonth, clock = () => new Date() }) {
  const tag = '*[CloudFront]*';
  const readLevel = level();
  let misses = 0;
  let last = null;

  async function check() {
    const now = clock();
    let m;
    try { m = await read(cfg, now); } catch (e) {
      log('cdn-watch failed:', e.message);
      if (readLevel(++misses >= MISS_ALERT, false)) slack(`:warning: ${tag} 전송량을 3시간째 못 읽고 있어요 (${e.message}). 서버 권한이 맞는지 확인해 보세요.`);
      return;
    }
    misses = 0;
    if (readLevel(false, true)) slack(`:white_check_mark: ${tag} 전송량을 다시 읽고 있어요.`);
    last = { month: monthKey(now), ...m };
    if (store.month !== last.month) { store.month = last.month; store.sent = 0; save(); }

    const pct = Math.max(m.gb / cfg.freeGb, m.requests / cfg.freeRequests) * 100;
    const step = STEPS.filter((s) => pct >= s).pop() || 0;
    if (step <= store.sent) return;
    store.sent = step;
    save();
    const used = `이번 달 전송 ${fmtGb(m.gb)} / ${fmtGb(cfg.freeGb)}, 요청 ${fmtCount(m.requests)} / ${fmtCount(cfg.freeRequests)}`;
    slack(step >= 100
      ? `:fire: ${tag} 무료 한도를 넘었어요. 지금부터 쓴 만큼 요금이 나와요. ${used}`
      : `:warning: ${tag} 무료 한도의 ${step}%를 넘었어요. ${used}`);
  }

  function takeDaily() {
    if (!last) return '';
    return `\n${tag} ${Number(last.month.slice(5))}월 전송 ${fmtGb(last.gb)} / ${fmtGb(cfg.freeGb)} · 요청 ${fmtCount(last.requests)}`;
  }
  return { check, takeDaily };
}

function start({ slack, store, save }) {
  const cfg = config();
  if (!cfg.ids.length) return null;
  const w = createChecker({ slack, cfg, store, save });
  w.check();
  setInterval(w.check, 3600000);
  log('cdn-watch started', cfg);
  return w;
}

module.exports = { start, config, buildQueries, total, createChecker };

if (require.main === module && process.argv.includes('--once')) {
  const cfg = config();
  if (!cfg.ids.length) { console.error('CDN_DISTRIBUTIONS 가 비어 있어요'); process.exitCode = 1; }
  else readMonth(cfg).then(
    (m) => console.log(`이번 달 전송 ${m.gb.toFixed(3)}GB, 요청 ${m.requests}건`),
    (e) => { console.error(e.message); process.exitCode = 1; },
  );
}

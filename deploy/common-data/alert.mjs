// common-data.service 의 ExecStopPost 로 매 실행 뒤에 돈다. systemd 가 넘겨 주는 SERVICE_RESULT 로 성공·실패를 보고
// 슬랙 #monitoring-alert Incoming Webhook(ALERT_WEBHOOK_URL)에 알린다.
//   실패: KST 하루 1건 (1시간 간격 재시도 중에는 더 보내지 않음)   성공: 실패 중이었으면 "복구" 1건
// 상태는 STATE_DIR(/var/lib/common-data)의 alert.json, 실패 이유는 sync.mjs 가 남긴 last-error.
// 알림에는 이유 코드만 넣는다(인증키·DB 주소 없음). 슬랙 전송 실패는 로그만 남기고 0 으로 끝낸다.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const kstDay = (now) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/** 보낼 문장(없으면 null)과 다음 상태 */
export function decide({ result, reason, state = {}, now = new Date() }) {
  const day = kstDay(now);
  if (result === "success") {
    if (!state.failing) return { text: null, state };
    return { text: "✅ [common-data] 공휴일 동기화가 복구됐어요.", state: { failing: false, lastAlertDay: state.lastAlertDay } };
  }
  const next = { failing: true, lastAlertDay: state.lastAlertDay };
  if (state.lastAlertDay === day) return { text: null, state: next };
  const why = String(reason || result || "unknown").replace(/[^\w.:-]/g, "").slice(0, 60) || "unknown";
  return {
    text: `🔴 [common-data] 공휴일을 가져오지 못했어요 (${why}). 기존 데이터는 그대로예요. 1시간 뒤 다시 시도해요. 확인: journalctl -u common-data -n 30`,
    state: { ...next, lastAlertDay: day },
  };
}

export async function sendAlert({ url, text, fetchImpl = fetch }) {
  if (!url) { console.log("[alert] ALERT_WEBHOOK_URL 없음:", text); return false; }
  const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error(`slack ${res.status}`);
  return true;
}

async function readText(path) {
  try { return (await readFile(path, "utf8")).trim(); } catch { return ""; }
}

export async function run({ env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const dir = env.STATE_DIR || "/var/lib/common-data";
  const statePath = join(dir, "alert.json");
  let state = {};
  try { state = JSON.parse(await readText(statePath) || "{}"); } catch { state = {}; }
  // SERVICE_RESULT: success, exit-code, signal, timeout, oom-kill ... (systemd.exec). 손으로 돌리면 없음 → test
  const result = env.SERVICE_RESULT || "test";
  if (result === "test") {
    await sendAlert({ url: env.ALERT_WEBHOOK_URL, text: "🧪 [common-data] 실패 알림 시험이에요.", fetchImpl });
    return null;
  }
  const reason = result === "success" ? "" : (await readText(join(dir, "last-error"))) || result;
  const out = decide({ result, reason, state, now });
  if (out.text) {
    try { await sendAlert({ url: env.ALERT_WEBHOOK_URL, text: out.text, fetchImpl }); }
    catch (e) {
      // 못 보냈으면 보낸 것으로 치지 않는다: 실패 알림은 다음 재시도 때, 복구 알림은 다음 성공 때 다시 보낸다
      console.error("[alert] 보내기 실패", e?.message);
      out.state = result === "success" ? state : { ...out.state, lastAlertDay: state.lastAlertDay };
    }
  }
  await writeFile(statePath, JSON.stringify(out.state));
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await run().catch((e) => console.error("[alert]", e?.message));
}

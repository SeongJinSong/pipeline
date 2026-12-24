// 휴대폰 앱 공통 화면(mobile-kit)의 서버 짝: 앱 오류 보고와 개발자에게 문의하기.
//   POST /client-errors            { stage, code?, screen?, message?, appVersion?, platform? } 로그인 없이 받는다. 로그 + ALERT_WEBHOOK_URL 이 있으면 슬랙
//   GET  /inquiries                내 문의와 답 (inquiry.mjs)
//   POST /inquiries                { kind, body, photos?, appVersion?, platform? }
//   POST /inquiries/:id/messages   { body, photos? }
//   GET  /inquiries/:id/photos
//   POST /inquiries/:id/read
import { addMessage, createInquiry, listInquiries, listPhotos, markRead, MAX_REQUEST_BYTES } from "./inquiry.mjs";

const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });

/** 짧은 식별자만 (슬랙·로그에 그대로 들어가므로) */
const shortTag = (v, max = 40) => (typeof v === "string" && /^[\w.:/-]{1,80}$/.test(v) ? v.slice(0, max) : null);
const alertTimes = [];

/** 누구인지는 받지 않는다. 오류 문장은 앞 200자만 */
export async function reportClientError(b, { app, env = process.env, fetchImpl = fetch }) {
  const stage = shortTag(b.stage);
  if (!stage) throw httpError(400, "bad_stage", "stage 가 필요해요.");
  const fields = { stage, code: shortTag(b.code), screen: shortTag(b.screen), app: shortTag(b.appVersion, 20), os: shortTag(b.platform, 20) };
  const line = Object.entries(fields).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join(" ");
  // 한 줄, 제어 문자·백틱 없이, 슬랙 멘션(<!channel>)이 안 되게 &<> 이스케이프
  const message = typeof b.message === "string"
    ? b.message.replace(/[\u0000-\u001f\u007f`]/g, " ").trim().slice(0, 200).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    : "";
  console.log(`[client-error] ${line}${message ? ` message=${JSON.stringify(message)}` : ""}`);
  if (!env.ALERT_WEBHOOK_URL) return { ok: true };
  const now = Date.now();
  while (alertTimes.length && now - alertTimes[0] > 10 * 60_000) alertTimes.shift();
  if (alertTimes.length < 10) { // 10분에 10건까지
    alertTimes.push(now);
    const text = `:iphone: *[${app}] 앱 오류* ${line}${message ? `\n\`${message}\`` : ""}`;
    await fetchImpl(env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => {});
  }
  return { ok: true };
}

const INQUIRY = /^\/inquiries(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(messages|photos|read))?$/;

/**
 * 문의 주소면 처리하고 답을 돌려준다. 문의 주소가 아니면 undefined.
 * userId 는 로그인을 확인한 사람의 id. readJson(req, limit) 은 사진까지 담은 요청을 받을 수 있어야 한다.
 */
export async function handleInquiries(req, url, { userId, appName, readJson, env = process.env, fetchImpl = fetch }) {
  const m = url.pathname.match(INQUIRY);
  if (!m) return undefined;
  const [, id, action] = m;
  const what = `${req.method} ${action ?? ""}`.trim();
  const opts = { appName, env, fetchImpl };
  const owner = String(userId);
  if (what === "GET") return listInquiries(owner, env);
  if (what === "POST") return createInquiry(owner, await readJson(req, MAX_REQUEST_BYTES), opts);
  if (what === "POST messages") return addMessage(owner, id, await readJson(req, MAX_REQUEST_BYTES), opts);
  if (what === "GET photos") return listPhotos(owner, id);
  if (what === "POST read") return markRead(owner, id);
  return undefined;
}

// 개발자에게 문의하기: 앱에서 쓴 문의를 DB 에 저장하고 슬랙 채널(#app-문의, 오후사이·포그니 공용)에 올린다.
// 그 메시지의 스레드에 사람이 쓴 답을 1분마다 읽어 와 앱의 문의 화면에 보여 준다. 두 앱이 같은 파일을 쓴다 (고치면 양쪽을 같이).
//
//   VOC_SLACK_BOT_TOKEN       VOC 앱 Bot token (chat:write, files:write, channels:history, 비공개 채널이면 groups:history. reactions:write 는 있으면 씀)
//   INQUIRY_SLACK_CHANNEL_ID  문의 채널 ID (C…). 채널에 /invite @VOC
//   INQUIRY_FROM              받기 시작하는 한국 날짜 (비우면 아래 값, off 면 받지 않음)
//
// 붙인 사진은 그 스레드에 올린 뒤 DB 에서 비우고, 앱에 보일 작은 사진만 남긴다.
//
// 토큰·채널이 없거나 시작일 전이면 앱에 메뉴가 보이지 않는다(open: false). 답을 이벤트로 받지 않고 읽어 오는 이유:
// VOC 앱은 다른 서비스와 같이 쓰는 앱이라 이벤트 받을 주소를 하나만 둘 수 있다.
import { query } from "./db.mjs";

/** 개인정보처리방침의 시행 7일 전 안내를 지키려고 둔 시작일. 배포가 이 날의 7일 전보다 늦으면 .env 에서 미룬다 */
export const INQUIRY_FROM = "2027-01-05";
export const KINDS = { bug: "오류·불편", idea: "제안", etc: "기타" };
export const MAX_BODY = 1000;
export const MAX_PHOTOS = 3; // 글 하나에 붙일 수 있는 사진
export const MAX_REQUEST_BYTES = 5_000_000; // 사진까지 담은 요청 (앱이 긴 변 1600px JPEG 로 줄여 보낸다)
const MAX_PHOTO = 1_200_000;
const MAX_THUMB = 60_000;
const PHOTOS_DAILY = 200; // 앱 전체 하루 사진 상한 (DB 를 다른 앱과 같이 쓴다)
const OWNER_DAILY = 20; // 한 사람이 하루에 보낼 수 있는 글
const TOTAL_DAILY = 300; // 앱 전체 하루 상한 (자동 요청으로 채널이 넘치지 않게)
const KEEP = "1 year"; // 마지막 글에서 이만큼 지나면 지운다 (방침에 적은 기간)
const INTERNAL = "//"; // 스레드에서 이걸로 시작하는 글은 앱으로 보내지 않는다

const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });
const kstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

export function inquiryFrom(env = process.env) {
  const v = env.INQUIRY_FROM || INQUIRY_FROM;
  const d = new Date(`${v}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}
const slackReady = (env) => Boolean(env.VOC_SLACK_BOT_TOKEN && env.INQUIRY_SLACK_CHANNEL_ID);
export function inquiryOpen(env = process.env, today = kstToday()) {
  const from = inquiryFrom(env);
  return Boolean(from) && today >= from && slackReady(env);
}

// ---------- 슬랙 ----------
/** 고객 글이 멘션·링크가 되지 않게 */
const escapeSlack = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** 슬랙 글 → 앱에 보일 글: <주소|이름>, <@사람>, &lt; 같은 표시를 푼다 */
export function plainFromSlack(text) {
  return String(text ?? "")
    .replace(/<[@!][^>]*>/g, "")
    .replace(/<#[^|>]*\|([^>]*)>/g, "#$1")
    .replace(/<(?:mailto:|tel:)[^|>]*\|([^>]*)>/g, "$1")
    .replace(/<([^|>]+)\|([^>]*)>/g, (_, url, label) => (url.includes(label) ? url : `${label} (${url})`))
    .replace(/<([^>]+)>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();
}

/** 실패하면 null 대신 { ok: false, error } 를 준다. 로그에는 오류 코드만 남긴다 (글·토큰은 남기지 않음) */
async function slack(method, params, env, fetchImpl, { get = false } = {}) {
  try {
    const url = `https://slack.com/api/${method}`;
    const headers = { authorization: `Bearer ${env.VOC_SLACK_BOT_TOKEN}` };
    const res = get
      ? await fetchImpl(`${url}?${new URLSearchParams(params)}`, { headers, signal: AbortSignal.timeout(8000) })
      : await fetchImpl(url, { method: "POST", headers: { ...headers, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(params), signal: AbortSignal.timeout(8000) });
    const data = await res.json();
    return data?.ok ? data : { ok: false, error: data?.error ?? `http_${res.status}` };
  } catch (e) {
    return { ok: false, error: e?.name ?? "error" };
  }
}

/** 사진들을 스레드에 한 번에 올린다. 올렸으면 슬랙 파일 번호들, 아니면 null */
async function uploadPhotos(photos, threadTs, no, env, fetchImpl) {
  const files = [];
  for (const [i, bytes] of photos.entries()) {
    const title = `문의 ${no} 사진 ${i + 1}`;
    const slot = await slack("files.getUploadURLExternal", { filename: `inquiry-${no}-${i + 1}.jpg`, length: String(bytes.length) }, env, fetchImpl, { get: true });
    if (!slot.ok) return console.error("[inquiry] 슬랙 사진 주소를 받지 못함", slot.error), null;
    const put = await fetchImpl(slot.upload_url, { method: "POST", headers: { "content-type": "image/jpeg" }, body: bytes, signal: AbortSignal.timeout(20_000) }).catch((e) => ({ ok: false, status: e?.name }));
    if (!put.ok) return console.error("[inquiry] 슬랙에 사진을 보내지 못함", put.status), null;
    files.push({ id: slot.file_id, title });
  }
  const done = await slack("files.completeUploadExternal", { files, channel_id: env.INQUIRY_SLACK_CHANNEL_ID, thread_ts: threadTs }, env, fetchImpl);
  if (!done.ok) return console.error("[inquiry] 슬랙에 사진을 올리지 못함", done.error), null;
  return files.map((f) => f.id);
}

const quote = (body) => escapeSlack(body).split("\n").map((l) => `> ${l}`).join("\n");

// 같은 글을 요청과 1분 작업이 동시에 올리지 않게 한 줄로 세운다 (서버 프로세스는 하나)
let line = Promise.resolve();
const inLine = (fn) => {
  const run = line.then(fn);
  line = run.catch(() => {});
  return run;
};

async function deliverPhotos(message, threadTs, env, fetchImpl) {
  const { rows } = await query(`SELECT id, bytes FROM inquiry_photos WHERE message_id = $1 AND bytes IS NOT NULL ORDER BY id`, [message.id]);
  const ids = await uploadPhotos(rows.map((r) => r.bytes), threadTs, message.no, env, fetchImpl);
  if (!ids) return;
  for (const [i, r] of rows.entries()) {
    const saved = await query(`UPDATE inquiry_photos SET bytes = NULL, slack_file_id = $2 WHERE id = $1`, [r.id, ids[i]]);
    if (!saved.rowCount) await query(`INSERT INTO inquiry_slack_file_deletions (file_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ids[i]]);
  }
}

/** 아직 슬랙에 못 올린 글과 사진을 순서대로 올린다. 첫 글이 스레드의 시작이다. */
const deliver = (inquiryId, appName, env, fetchImpl) =>
  inLine(async () => {
    const { rows } = await query(
      `SELECT m.id, m.body, m.slack_ts, i.no, i.kind, i.app_version, i.platform,
              (SELECT count(*)::int FROM inquiry_photos p WHERE p.message_id = m.id) AS photos,
              EXISTS (SELECT 1 FROM inquiry_photos p WHERE p.message_id = m.id AND p.bytes IS NOT NULL) AS waiting
         FROM inquiry_messages m JOIN inquiries i ON i.id = m.inquiry_id
        WHERE i.id = $1 AND m.who = 'user' ORDER BY m.id`,
      [inquiryId],
    );
    let threadTs = rows[0]?.slack_ts ?? null;
    for (const m of rows) {
      if (!m.slack_ts) {
        const info = [m.app_version && `앱 ${m.app_version}`, m.platform].filter(Boolean).join(" · ");
        const body = [m.body && quote(m.body), m.photos && `:paperclip: 사진 ${m.photos}장`].filter(Boolean).join("\n");
        const text = threadTs
          ? `*추가 글*\n${body}`
          : `*[${appName}] ${KINDS[m.kind]}* · 문의 ${m.no}\n${body}\n${info ? `${escapeSlack(info)}\n` : ""}_이 스레드에 답하면 앱에 보여요. ${INTERNAL} 로 시작하는 글은 보내지 않아요._`;
        const out = await slack("chat.postMessage", {
          channel: env.INQUIRY_SLACK_CHANNEL_ID, text, unfurl_links: false, unfurl_media: false, ...(threadTs ? { thread_ts: threadTs } : {}),
        }, env, fetchImpl);
        if (!out.ok) return console.error("[inquiry] 슬랙에 올리지 못함, 다시 해 본다", out.error);
        threadTs ??= out.ts;
        const saved = await query(`UPDATE inquiry_messages SET slack_ts = $2 WHERE id = $1`, [m.id, out.ts]);
        // 올리는 사이에 탈퇴해 문의가 지워졌으면 방금 올린 글도 지운다
        if (!saved.rowCount) {
          await query(`INSERT INTO inquiry_slack_deletions (slack_ts) VALUES ($1) ON CONFLICT DO NOTHING`, [out.ts]);
          return;
        }
      }
      // 사진이 안 올라가도 뒤의 글은 막지 않는다. 사진은 다음 1분 작업이 다시 올린다
      if (m.waiting) await deliverPhotos(m, threadTs, env, fetchImpl);
    }
  });

// ---------- 앱 API ----------
function cleanBody(v, { optional = false } = {}) {
  const body = typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim() : "";
  if (!body && !optional) throw httpError(400, "bad_input", "내용을 적어 주세요.");
  if (body.length > MAX_BODY) throw httpError(400, "bad_input", `${MAX_BODY}자까지 적을 수 있어요.`);
  return body;
}
const jpegOf = (v, max) => {
  const m = typeof v === "string" ? v.match(/^(?:data:image\/jpeg;base64,)?([A-Za-z0-9+/]+={0,2})$/) : null;
  const bytes = m ? Buffer.from(m[1], "base64") : null;
  if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw httpError(400, "bad_photo", "사진을 읽지 못했어요. 다른 사진으로 다시 보내 주세요.");
  if (bytes.length > max) throw httpError(413, "too_large", "사진이 너무 커요. 다른 사진으로 다시 보내 주세요.");
  return bytes;
};
/** photos: [{ image, thumb }] (JPEG data URL). image 는 슬랙에 올릴 사진, thumb 는 앱에 보일 작은 사진 */
function cleanPhotos(v) {
  if (v === undefined || v === null) return { images: [], thumbs: [] };
  if (!Array.isArray(v) || v.length > MAX_PHOTOS) throw httpError(400, "bad_input", `사진은 ${MAX_PHOTOS}장까지 붙일 수 있어요.`);
  return { images: v.map((p) => jpegOf(p?.image, MAX_PHOTO)), thumbs: v.map((p) => jpegOf(p?.thumb, MAX_THUMB)) };
}
const shortTag = (v) => (typeof v === "string" && /^[\w. -]{1,30}$/.test(v) ? v : null);

async function checkSend(owner, env, photos) {
  if (!inquiryOpen(env)) throw httpError(403, "inquiry_closed", "지금은 앱에서 문의를 받지 않아요.");
  const { rows } = await query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE i.owner_id = $1)::int AS mine
       FROM inquiry_messages m JOIN inquiries i ON i.id = m.inquiry_id
      WHERE m.who = 'user' AND m.created_at > now() - interval '1 day'`,
    [owner],
  );
  if (rows[0].mine >= OWNER_DAILY || rows[0].total >= TOTAL_DAILY) throw httpError(429, "inquiry_limit", "오늘은 더 보낼 수 없어요. 내일 다시 보내 주세요.");
  if (!photos) return;
  const day = await query(`SELECT count(*)::int AS n FROM inquiry_photos WHERE created_at > now() - interval '1 day'`);
  if (day.rows[0].n + photos > PHOTOS_DAILY) throw httpError(429, "photo_limit", "오늘은 사진을 더 받을 수 없어요. 글만 보내 주세요.");
}

// 방금 넣은 글(m)에 사진을 붙인다. 글과 사진이 한 문장(statement)이라 하나만 저장되는 일은 없다
const photosSql = (images, thumbs) => `p AS (
  INSERT INTO inquiry_photos (message_id, bytes, thumb)
  SELECT m.id, x.image, x.thumb FROM m, unnest(${images}::bytea[], ${thumbs}::bytea[]) WITH ORDINALITY AS x (image, thumb, n) ORDER BY x.n)`;

/** 내 문의 전부 (최근에 글이 오간 것부터, 글은 들어온 순서대로: 슬랙과 서버의 시계가 달라도 답이 질문 앞에 오지 않는다). open 이 false 여도 이미 보낸 문의와 답은 볼 수 있다. */
export async function listInquiries(owner, env = process.env) {
  const { rows } = await query(
    `SELECT i.id, i.kind, i.created_at AS "createdAt",
            json_agg(json_build_object('id', m.id, 'who', m.who, 'body', m.body, 'createdAt', m.created_at,
              'photos', (SELECT count(*) FROM inquiry_photos p WHERE p.message_id = m.id)) ORDER BY m.id) AS messages,
            count(*) FILTER (WHERE m.who = 'dev' AND (i.read_at IS NULL OR m.imported_at > i.read_at))::int AS unread
       FROM inquiries i JOIN inquiry_messages m ON m.inquiry_id = i.id
      WHERE i.owner_id = $1 GROUP BY i.id ORDER BY i.updated_at DESC LIMIT 50`,
    [owner],
  );
  return { open: inquiryOpen(env), maxPhotos: MAX_PHOTOS, unread: rows.reduce((n, r) => n + r.unread, 0), inquiries: rows };
}

/** 문의 하나에 붙인 작은 사진들 (목록을 자주 읽으므로 따로 준다) */
export async function listPhotos(owner, id) {
  const { rows } = await query(
    `SELECT p.id, p.message_id, p.thumb FROM inquiry_photos p JOIN inquiry_messages m ON m.id = p.message_id JOIN inquiries i ON i.id = m.inquiry_id
      WHERE i.id = $2 AND i.owner_id = $1 ORDER BY p.id`,
    [owner, id],
  );
  return { photos: rows.map((r) => ({ id: Number(r.id), messageId: Number(r.message_id), thumb: `data:image/jpeg;base64,${r.thumb.toString("base64")}` })) };
}

export async function createInquiry(owner, input, { appName, env = process.env, fetchImpl = fetch }) {
  if (!Object.hasOwn(KINDS, String(input.kind))) throw httpError(400, "bad_input", "문의 종류를 골라 주세요.");
  const body = cleanBody(input.body);
  const { images, thumbs } = cleanPhotos(input.photos);
  await checkSend(owner, env, images.length);
  const { rows } = await query(
    `WITH i AS (INSERT INTO inquiries (owner_id, kind, app_version, platform) VALUES ($1, $2, $3, $4) RETURNING id),
          m AS (INSERT INTO inquiry_messages (inquiry_id, who, body) SELECT id, 'user', $5 FROM i RETURNING id, inquiry_id),
          ${photosSql("$6", "$7")}
     SELECT inquiry_id AS id FROM m`,
    [owner, input.kind, shortTag(input.appVersion), shortTag(input.platform), body, images, thumbs],
  );
  // 저장했으면 받은 것이다. 슬랙은 기다리지 않고, 실패하면 1분 작업이 다시 올린다
  deliver(rows[0].id, appName, env, fetchImpl).catch((e) => console.error("[inquiry]", e?.message));
  return { id: rows[0].id };
}

export async function addMessage(owner, id, input, { appName, env = process.env, fetchImpl = fetch }) {
  const { images, thumbs } = cleanPhotos(input.photos);
  const body = cleanBody(input.body, { optional: images.length > 0 });
  await checkSend(owner, env, images.length);
  const { rowCount } = await query(
    `WITH i AS (UPDATE inquiries SET updated_at = now() WHERE id = $2 AND owner_id = $1 RETURNING id),
          m AS (INSERT INTO inquiry_messages (inquiry_id, who, body) SELECT id, 'user', $3 FROM i RETURNING id),
          ${photosSql("$4", "$5")}
     SELECT id FROM m`,
    [owner, id, body, images, thumbs],
  );
  if (!rowCount) throw httpError(404, "not_found", "문의를 찾지 못했어요.");
  deliver(id, appName, env, fetchImpl).catch((e) => console.error("[inquiry]", e?.message));
  return { ok: true };
}

export async function markRead(owner, id) {
  await query(`UPDATE inquiries SET read_at = now() WHERE id = $2 AND owner_id = $1`, [owner, id]);
  return { ok: true };
}

// 지울 문의의 슬랙 글과 사진(봇이 올린 것)을 적어 두고 문의를 지운다. 글은 ON DELETE CASCADE. 슬랙에서는 1분 작업이 지운다
const deleteSql = (where) => `
  WITH ts AS (
    INSERT INTO inquiry_slack_deletions (slack_ts)
    SELECT m.slack_ts FROM inquiry_messages m JOIN inquiries i ON i.id = m.inquiry_id
     WHERE m.who = 'user' AND m.slack_ts IS NOT NULL AND ${where} ON CONFLICT DO NOTHING),
  files AS (
    INSERT INTO inquiry_slack_file_deletions (file_id)
    SELECT p.slack_file_id FROM inquiry_photos p JOIN inquiry_messages m ON m.id = p.message_id JOIN inquiries i ON i.id = m.inquiry_id
     WHERE p.slack_file_id IS NOT NULL AND ${where} ON CONFLICT DO NOTHING)
  DELETE FROM inquiries i WHERE ${where}`;

/** 탈퇴: 탈퇴 트랜잭션의 client 로 부른다 */
export const deleteInquiriesOf = (client, owner) => client.query(deleteSql("i.owner_id = $1"), [owner]);

// ---------- 1분 작업 ----------
/** 스레드에 새로 달린 사람 글을 가져온다. 새 답이 온 문의의 주인을 돌려준다. */
async function importReplies(env, fetchImpl) {
  const { rows: mine } = await query(
    `SELECT i.id, i.owner_id, i.last_reply_ts, m.slack_ts AS ts FROM inquiries i
       JOIN LATERAL (SELECT slack_ts FROM inquiry_messages WHERE inquiry_id = i.id AND who = 'user' ORDER BY id LIMIT 1) m ON true
      WHERE m.slack_ts IS NOT NULL ORDER BY m.slack_ts`,
  );
  if (!mine.length) return [];
  const byTs = new Map(mine.map((r) => [r.ts, r]));
  const channel = env.INQUIRY_SLACK_CHANNEL_ID;
  const answered = [];
  let cursor = "";
  // 채널 글 목록에는 스레드마다 마지막 답 시각(latest_reply)이 있어, 바뀐 스레드만 읽는다
  for (let page = 0; page < 10; page++) {
    const list = await slack("conversations.history", { channel, limit: "200", oldest: mine[0].ts, inclusive: "true", ...(cursor ? { cursor } : {}) }, env, fetchImpl, { get: true });
    if (!list.ok) {
      console.error("[inquiry] 슬랙 답을 읽지 못함", list.error);
      break;
    }
    for (const parent of list.messages ?? []) {
      const inquiry = byTs.get(parent.ts);
      if (!inquiry || !parent.latest_reply || parent.latest_reply <= (inquiry.last_reply_ts ?? "")) continue;
      if (await importThread(inquiry, channel, env, fetchImpl)) answered.push(inquiry.owner_id);
    }
    cursor = list.response_metadata?.next_cursor ?? "";
    if (!cursor) break;
  }
  return answered;
}

async function importThread(inquiry, channel, env, fetchImpl) {
  let added = 0;
  let cursor = "";
  do {
    const out = await slack("conversations.replies", { channel, ts: inquiry.ts, limit: "200", oldest: inquiry.last_reply_ts ?? inquiry.ts, ...(cursor ? { cursor } : {}) }, env, fetchImpl, { get: true });
    if (!out.ok) {
      console.error("[inquiry] 슬랙 스레드를 읽지 못함", out.error);
      return added;
    }
    for (const m of out.messages ?? []) {
      if (m.ts === inquiry.ts || m.ts <= (inquiry.last_reply_ts ?? "")) continue;
      // 사람이 쓴 글만 (봇 글·입장 알림 제외). 사진만 있는 글은 앱에 보여 줄 수 없어 건너뛴다
      const human = m.user && !m.bot_id && (!m.subtype || m.subtype === "file_share" || m.subtype === "thread_broadcast");
      const body = human ? plainFromSlack(m.text) : "";
      if (body && !body.startsWith(INTERNAL)) {
        const saved = await query(
          `WITH i AS (UPDATE inquiries SET updated_at = now() WHERE id = $1 RETURNING id)
           INSERT INTO inquiry_messages (inquiry_id, who, body, slack_ts, created_at)
           SELECT id, 'dev', $2, $3, to_timestamp($3::text::numeric) FROM i ON CONFLICT (slack_ts) DO NOTHING`,
          [inquiry.id, body, m.ts],
        );
        if (saved.rowCount) {
          added++;
          // 앱으로 갔다는 표시. 권한(reactions:write)이 없으면 표시만 빠진다
          await slack("reactions.add", { channel, timestamp: m.ts, name: "white_check_mark" }, env, fetchImpl);
        }
      }
      await query(`UPDATE inquiries SET last_reply_ts = $2 WHERE id = $1`, [inquiry.id, m.ts]);
      inquiry.last_reply_ts = m.ts;
    }
    cursor = out.response_metadata?.next_cursor ?? "";
  } while (cursor);
  return added;
}

/**
 * 1분마다: 못 올린 글 다시 올리기 → 새 답 가져오기 → 1년 지난 문의 지우기 → 슬랙에서 지울 글 지우기.
 * onReply(owner) 는 새 답이 온 문의마다 한 번 부른다 (오후사이는 푸시).
 */
export async function syncInquiries({ appName, env = process.env, fetchImpl = fetch, onReply = () => {} }) {
  if (!slackReady(env)) return;
  // 사흘이 지나도 못 올린 것은 그만둔다 (글은 DB 에 남고, 사진은 작은 것만 남는다)
  await query(`UPDATE inquiry_photos SET bytes = NULL WHERE bytes IS NOT NULL AND created_at < now() - interval '3 days'`);
  const { rows } = await query(
    `SELECT DISTINCT m.inquiry_id AS id FROM inquiry_messages m
      WHERE m.who = 'user' AND m.created_at > now() - interval '3 days'
        AND (m.slack_ts IS NULL OR EXISTS (SELECT 1 FROM inquiry_photos p WHERE p.message_id = m.id AND p.bytes IS NOT NULL)) LIMIT 20`,
  );
  for (const r of rows) await deliver(r.id, appName, env, fetchImpl);
  for (const owner of await importReplies(env, fetchImpl)) await onReply(owner);
  await query(deleteSql(`i.updated_at < now() - interval '${KEEP}'`));
  const { rows: gone } = await query(`SELECT slack_ts FROM inquiry_slack_deletions ORDER BY created_at LIMIT 20`);
  for (const g of gone) {
    const out = await slack("chat.delete", { channel: env.INQUIRY_SLACK_CHANNEL_ID, ts: g.slack_ts }, env, fetchImpl);
    if (out.ok || out.error === "message_not_found") await query(`DELETE FROM inquiry_slack_deletions WHERE slack_ts = $1`, [g.slack_ts]);
    else console.error("[inquiry] 슬랙 글을 지우지 못함, 다시 해 본다", out.error);
  }
  const { rows: files } = await query(`SELECT file_id FROM inquiry_slack_file_deletions ORDER BY created_at LIMIT 20`);
  for (const f of files) {
    const out = await slack("files.delete", { file: f.file_id }, env, fetchImpl);
    if (out.ok || ["file_not_found", "file_deleted"].includes(out.error)) await query(`DELETE FROM inquiry_slack_file_deletions WHERE file_id = $1`, [f.file_id]);
    else console.error("[inquiry] 슬랙 사진을 지우지 못함, 다시 해 본다", out.error);
  }
}

/** 서버가 켜질 때 한 번 부른다. 앞 번이 아직 돌고 있으면 건너뛴다. */
export function startInquirySync(opts) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    syncInquiries(opts).catch((e) => console.error("[inquiry]", e?.message)).finally(() => { busy = false; });
  };
  setInterval(tick, 60_000).unref();
  setTimeout(tick, 15_000).unref();
}

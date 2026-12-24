// __APP_NAME__ 백엔드 (Node.js 22, 기존 EC2 위 systemd 서비스 app-__APP_SLUG__, DB 는 shared-postgres)
// 바깥 주소: https://api-__APP_SLUG__.__APPS_DOMAIN__ (Cloudflare Tunnel → 127.0.0.1:PORT)
import { createServer } from "node:http";
import { reportClientError } from "./appkit.mjs";
import { query } from "./db.mjs";
import { handleLegal } from "./legal.mjs";

const PORT = Number(process.env.PORT ?? 8080);
const ORIGINS = (process.env.CORS_ORIGINS ?? "*").split(",");

function send(res, req, status, body) {
  const origin = req.headers.origin ?? "";
  const allow = ORIGINS.includes("*") ? "*" : ORIGINS.includes(origin) ? origin : "";
  res.writeHead(status, {
    "content-type": "application/json",
    ...(allow ? { "access-control-allow-origin": allow, vary: "origin" } : {}),
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
  });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readJson(req, limit = 1_000_000) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw Object.assign(new Error("too large"), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "OPTIONS") return send(res, req, 204);
    if (url.pathname === "/health") return send(res, req, 200, { ok: true, app: "__APP_SLUG__" });
    // 약관·개인정보처리방침·계정 삭제 안내 (내용은 backend/legal.json). 앱은 앱 안 브라우저로 연다
    if (await handleLegal(req, res, url)) return;

    // 휴대폰 앱이 스스로 알리는 오류 (로그인 없이 받는다)
    if (url.pathname === "/client-errors" && req.method === "POST") {
      return send(res, req, 200, await reportClientError(await readJson(req), { app: "__APP_SLUG__" }));
    }

    // 로그인을 넣을 때: POST /auth/<제공자> 와 함께 DELETE /me (즉시 삭제 + src/account/ 의 연결 끊기·토큰 철회)를
    // 같은 PR 에 만든다. 순서와 기준은 docs/release-essentials.md
    // 문의하기도 그때 켠다 (inquiry.mjs, 표는 002_inquiries.sql):
    //   const out = await handleInquiries(req, url, { userId: user.id, appName: "__APP_NAME__", readJson });
    //   if (out !== undefined) return send(res, req, 200, out);
    //   서버를 켤 때 startInquirySync({ appName, onReply: (userId) => 푸시 }), DELETE /me 의 트랜잭션에 deleteInquiriesOf(client, userId)

    // 예시 리소스: /items (Slack 요구사항에 맞게 에이전트가 바꾼다. 표는 migrations/ 에)
    if (url.pathname === "/items" && req.method === "GET") {
      const { rows } = await query("SELECT * FROM items ORDER BY created_at DESC LIMIT 100");
      return send(res, req, 200, { items: rows });
    }
    if (url.pathname === "/items" && req.method === "POST") {
      const body = await readJson(req);
      const { rows } = await query("INSERT INTO items (data) VALUES ($1) RETURNING *", [body]);
      return send(res, req, 201, rows[0]);
    }
    return send(res, req, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    return send(res, req, err.status ?? 500, { error: err.code && err.status ? err.code : "error", message: err.status ? err.message : "잠시 후 다시 시도해 주세요." });
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`__APP_SLUG__ backend on 127.0.0.1:${PORT}`));

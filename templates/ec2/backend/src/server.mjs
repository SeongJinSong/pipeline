// __APP_NAME__ 백엔드 (Node.js 22, 기존 EC2 위 systemd 서비스 app-__APP_SLUG__, DB 는 shared-postgres)
// 바깥 주소: https://api-__APP_SLUG__.__APPS_DOMAIN__ (Cloudflare Tunnel → 127.0.0.1:PORT)
import { createServer } from "node:http";
import { query } from "./db.mjs";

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

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw Object.assign(new Error("too large"), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "OPTIONS") return send(res, req, 204);
    if (url.pathname === "/health") return send(res, req, 200, { ok: true, app: "__APP_SLUG__" });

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
    return send(res, req, err.status ?? 500, { error: err.status ? err.message : "server error" });
  }
});

server.listen(PORT, "127.0.0.1", () => console.log(`__APP_SLUG__ backend on 127.0.0.1:${PORT}`));

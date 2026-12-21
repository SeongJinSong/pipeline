// Sign in with Apple 서버 쪽 (iOS 앱). 파피 템플릿, pipeline docs/plans/0023
// - 로그인: 앱이 expo-apple-authentication 으로 받은 identityToken 을 검증하고, authorizationCode 를 refresh token 으로 바꿔 저장한다.
// - 탈퇴: 저장한 refresh token 을 철회한다 (애플 TN3194, 심사 5.1.1(v)).
// 서버 .env: APPLE_TEAM_ID, APPLE_BUNDLE_ID, APPLE_SIGNIN_KEY_ID, APPLE_SIGNIN_PRIVATE_KEY(.p8 내용. 줄바꿈은 \n 으로 써도 됨)
// 의존성 없이 node:crypto 만 쓴다.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

const ISSUER = "https://appleid.apple.com";
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const parseJson = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

function env(name, o) {
  const v = o[name] ?? process.env[name];
  if (!v) throw new Error(`${name} 가 서버 .env 에 없어요`);
  return v;
}

let keysCache = { at: 0, keys: [] };
async function appleKeys(fetchImpl, now) {
  if (now - keysCache.at < 3600_000 && keysCache.keys.length) return keysCache.keys;
  const res = await fetchImpl(`${ISSUER}/auth/keys`);
  if (!res.ok) throw new Error(`애플 공개키를 받지 못했어요 (${res.status})`);
  keysCache = { at: now, keys: (await res.json()).keys ?? [] };
  return keysCache.keys;
}

/**
 * 앱이 보낸 identityToken(JWT, RS256)을 검증한다.
 * @returns {Promise<{ sub: string, email?: string, emailVerified?: boolean }>} sub 가 애플 사용자 id (users.apple_id 로 저장)
 */
export async function verifyAppleIdentityToken(idToken, o = {}) {
  const { fetchImpl = fetch, now = Date.now(), nonce } = o;
  const audience = o.audience ?? env("APPLE_BUNDLE_ID", o);
  const parts = String(idToken ?? "").split(".");
  if (parts.length !== 3) throw new Error("애플 토큰 형식이 아니에요");
  const header = parseJson(parts[0]);
  const payload = parseJson(parts[1]);
  if (header.alg !== "RS256") throw new Error("애플 토큰 알고리즘이 달라요");
  let jwk = (await appleKeys(fetchImpl, now)).find((k) => k.kid === header.kid);
  if (!jwk) {
    keysCache = { at: 0, keys: [] }; // 애플이 키를 바꿨을 수 있어 한 번 더 받는다
    jwk = (await appleKeys(fetchImpl, now)).find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error("애플 공개키를 찾지 못했어요");
  const ok = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"));
  if (!ok) throw new Error("애플 토큰 서명이 맞지 않아요");
  if (payload.iss !== ISSUER) throw new Error("애플 토큰 발급자가 달라요");
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(audience)) throw new Error("애플 토큰 대상(번들 ID)이 달라요");
  if (!payload.exp || payload.exp * 1000 < now) throw new Error("애플 토큰이 만료됐어요");
  if (nonce !== undefined && payload.nonce !== nonce) throw new Error("애플 토큰 nonce 가 달라요");
  if (!payload.sub) throw new Error("애플 토큰에 사용자 id 가 없어요");
  return { sub: payload.sub, email: payload.email, emailVerified: payload.email_verified === true || payload.email_verified === "true" };
}

/** 애플 REST API 용 client_secret (ES256 JWT, 최대 6개월. 여기선 5분짜리를 매번 만든다) */
export function appleClientSecret(o = {}) {
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const header = { alg: "ES256", kid: env("APPLE_SIGNIN_KEY_ID", o) };
  const payload = { iss: env("APPLE_TEAM_ID", o), iat: now, exp: now + 300, aud: ISSUER, sub: o.clientId ?? env("APPLE_BUNDLE_ID", o) };
  const pem = env("APPLE_SIGNIN_PRIVATE_KEY", o).replace(/\\n/g, "\n");
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = sign("sha256", Buffer.from(data), { key: createPrivateKey(pem), dsaEncoding: "ieee-p1363" });
  return `${data}.${b64url(sig)}`;
}

async function post(path, params, o) {
  const { fetchImpl = fetch } = o;
  const clientId = o.clientId ?? env("APPLE_BUNDLE_ID", o);
  return fetchImpl(`${ISSUER}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: appleClientSecret({ ...o, clientId }), ...params }),
  });
}

/** 로그인 때 앱이 보낸 authorizationCode(5분 유효, 한 번만)를 refresh token 으로 바꾼다. 탈퇴 때 철회하려고 저장한다 */
export async function exchangeAppleCode(code, o = {}) {
  const res = await post("/auth/token", { grant_type: "authorization_code", code }, o);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`애플 코드 교환 실패 (${res.status} ${body.error ?? ""})`.trim());
  return { refreshToken: body.refresh_token, idToken: body.id_token };
}

/** 탈퇴 때 토큰 철회 (refresh token 권장). 성공하면 애플 계정 설정의 '앱 연결'에서 사라진다 */
export async function revokeAppleToken(token, o = {}) {
  if (!token) return { ok: true, already: true };
  const res = await post("/auth/revoke", { token, token_type_hint: o.hint ?? "refresh_token" }, o);
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => ({}));
  if (body.error === "invalid_grant") return { ok: true, already: true };
  throw new Error(`애플 토큰 철회 실패 (${res.status} ${body.error ?? ""})`.trim());
}

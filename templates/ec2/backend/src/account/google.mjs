// 구글 토큰 철회 (회원 탈퇴 때, 구글 계정을 연결한 앱만). 파피 템플릿, pipeline docs/plans/0023
// https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke

/** refresh token(없으면 access token)을 철회한다. 이미 무효면 ok */
export async function revokeGoogleToken(token, { fetchImpl = fetch } = {}) {
  if (!token) return { ok: true, already: true };
  const res = await fetchImpl("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  });
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => ({}));
  if (body.error === "invalid_token") return { ok: true, already: true };
  throw new Error(`구글 토큰 철회 실패 (${res.status} ${body.error ?? ""})`.trim());
}

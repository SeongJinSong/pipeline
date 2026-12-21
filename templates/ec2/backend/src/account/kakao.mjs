// 카카오 연결 끊기 (회원 탈퇴 때). 파피 템플릿, pipeline docs/plans/0023
// 서버 .env 의 KAKAO_ADMIN_KEY(카카오 개발자 콘솔 › 앱 › 플랫폼 키 › Admin 키)로 사용자 토큰 없이 끊는다.
// https://developers.kakao.com/docs/latest/ko/kakaologin/rest-api#unlink

/**
 * @param {string|number} kakaoId 카카오 회원번호 (로그인 때 /v2/user/me 의 id)
 * @returns {Promise<{ ok: true, already?: boolean }>} 이미 끊긴 사용자도 ok
 */
export async function kakaoUnlink(kakaoId, { adminKey = process.env.KAKAO_ADMIN_KEY, fetchImpl = fetch } = {}) {
  if (!adminKey) throw new Error("KAKAO_ADMIN_KEY 가 서버 .env 에 없어요");
  const res = await fetchImpl("https://kapi.kakao.com/v1/user/unlink", {
    method: "POST",
    headers: { authorization: `KakaoAK ${adminKey}`, "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
    body: new URLSearchParams({ target_id_type: "user_id", target_id: String(kakaoId) }),
  });
  if (res.ok) return { ok: true };
  const body = await res.json().catch(() => ({}));
  // -101: 이 앱에 연결되지 않은 사용자 (이미 끊김)
  if (body.code === -101) return { ok: true, already: true };
  throw new Error(`카카오 연결 끊기 실패 (${res.status} ${body.code ?? ""} ${body.msg ?? ""})`.trim());
}

import { generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { legalVars } from "../src/flows/launch.js";
import { checkRelease, humanStepsText, missingItems, releaseCheckText, releaseFixRequest } from "../src/flows/release.js";
import { exec } from "../src/util/exec.js";
import { renderTemplate } from "../src/util/template.js";
// 앱 템플릿의 서버 코드 (자리표시자가 없는 파일이라 그대로 불러 시험한다)
// @ts-expect-error 템플릿 .mjs 에는 타입이 없다
import { renderLegal } from "../templates/ec2/backend/src/legal.mjs";
// @ts-expect-error 템플릿 .mjs 에는 타입이 없다
import { kakaoUnlink } from "../templates/ec2/backend/src/account/kakao.mjs";
// @ts-expect-error 템플릿 .mjs 에는 타입이 없다
import { appleClientSecret, revokeAppleToken, verifyAppleIdentityToken } from "../templates/ec2/backend/src/account/apple.mjs";
// @ts-expect-error 템플릿 .mjs 에는 타입이 없다
import { revokeGoogleToken } from "../templates/ec2/backend/src/account/google.mjs";

const vars = {
  APP_NAME: "러닝크루",
  APP_SLUG: "run-crew",
  APP_ONE_LINER: "동네 러닝 크루 모집",
  AWS_REGION: "ap-northeast-2",
  CHANNEL: "app-run-crew",
  PRODUCTION_URL: "https://run-crew.vercel.app",
  PROJECT_URL: "https://github.com/users/me/projects/1",
  APPS_DOMAIN: "example.kr",
  APP_DB: "app_run_crew",
};

async function render(backend: "none" | "ec2", legal = legalVars({ LEGAL_COMPANY: "TSJ", LEGAL_OWNER: "송성진", LEGAL_EMAIL: "hi@example.com" }, new Date("2026-12-21T00:00:00Z"))) {
  const dir = join(await mkdtemp(join(tmpdir(), "rel-")), "out");
  await renderTemplate(dir, { ...vars, ...legal }, { backend });
  return dir;
}

async function put(dir: string, files: Record<string, string>) {
  for (const [p, text] of Object.entries(files)) {
    await mkdir(join(dir, p, ".."), { recursive: true });
    await writeFile(join(dir, p), text);
  }
}

describe("새 앱 템플릿의 출시 필수 골격", () => {
  it("EC2 백엔드 앱은 backend/legal.json 에 사업자 정보와 위탁 업체가 들어가고 서버 check 가 통과한다", async () => {
    const dir = await render("ec2");
    expect(existsSync(join(dir, "legal.json"))).toBe(false);
    const legal = JSON.parse(await readFile(join(dir, "backend/legal.json"), "utf8"));
    expect(legal).toMatchObject({ appName: "러닝크루", company: "TSJ", owner: "송성진", email: "hi@example.com", effectiveDate: "2026-12-21" });
    expect(legal.processors.map((p: { name: string }) => p.name).join()).toContain("Amazon Web Services");
    for (const f of ["backend/src/legal.mjs", "backend/src/account/kakao.mjs", "backend/src/account/apple.mjs", "backend/src/account/google.mjs", "docs/release-essentials.md"]) {
      expect(existsSync(join(dir, f)), f).toBe(true);
    }
    expect(await readFile(join(dir, "CLAUDE.md"), "utf8")).toContain("## 출시 필수");
    expect(await readFile(join(dir, "backend/src/server.mjs"), "utf8")).toContain("handleLegal");
    const { stdout } = await exec("npm", ["run", "-s", "check"], { cwd: join(dir, "backend") });
    expect(stdout).toBe("");
  });

  it("백엔드 없는 앱은 루트 legal.json, 값이 없으면 자리표시자", async () => {
    const dir = await render("none", legalVars({}, new Date("2026-12-21T00:00:00Z")));
    const legal = JSON.parse(await readFile(join(dir, "legal.json"), "utf8"));
    expect(legal.company).toBe("[상호]");
    expect(legal.processors).toEqual([]);
  });

  it("legalVars 는 따옴표가 있어도 JSON 을 깨지 않는다", async () => {
    const dir = await render("ec2", legalVars({ LEGAL_COMPANY: 'A "B" \\ C' }));
    expect(JSON.parse(await readFile(join(dir, "backend/legal.json"), "utf8")).company).toBe('A "B" \\ C');
  });

  it("약관 페이지는 legal.json 으로 그리고 HTML 을 이스케이프한다", () => {
    const legal = {
      appName: "앱<script>",
      company: "TSJ",
      owner: "송성진",
      email: "hi@example.com",
      effectiveDate: "2026-12-21",
      collected: [{ item: "카카오 닉네임", purpose: "프로필 표시", retention: "탈퇴 시까지" }],
      processors: [{ name: "AWS", purpose: "서버" }],
      deletion: { inApp: "더보기 › 회원 탈퇴", removed: "즉시 삭제", kept: "" },
    };
    const privacy = renderLegal("/privacy", legal) as string;
    expect(privacy).toContain("카카오 닉네임");
    expect(privacy).toContain("TSJ");
    expect(privacy).not.toContain("<script>");
    expect(privacy).toContain("앱&lt;script&gt;");
    expect(renderLegal("/terms", legal)).toContain("서비스 이용약관");
    expect(renderLegal("/account-deletion", legal)).toContain("더보기 › 회원 탈퇴");
    expect(renderLegal("/other", legal)).toBeUndefined();
    expect(renderLegal("/privacy", { ...legal, collected: [] })).toContain("수집하지 않습니다");
  });
});

describe("탈퇴 도우미 (카카오·애플·구글)", () => {
  const res = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body });

  it("카카오: Admin 키로 회원번호를 끊고, 이미 끊긴 사용자(-101)도 성공", async () => {
    const seen: Array<{ url: string; init: { headers: Record<string, string>; body: URLSearchParams } }> = [];
    const ok = await kakaoUnlink(123, { adminKey: "ADMIN", fetchImpl: async (url: string, init: never) => (seen.push({ url, init }), res(200, { id: 123 })) });
    expect(ok).toEqual({ ok: true });
    expect(seen[0].url).toBe("https://kapi.kakao.com/v1/user/unlink");
    expect(seen[0].init.headers.authorization).toBe("KakaoAK ADMIN");
    expect(String(seen[0].init.body)).toBe("target_id_type=user_id&target_id=123");
    expect(await kakaoUnlink(1, { adminKey: "A", fetchImpl: async () => res(400, { code: -101 }) })).toEqual({ ok: true, already: true });
    await expect(kakaoUnlink(1, { adminKey: "A", fetchImpl: async () => res(401, { code: -401, msg: "bad" }) })).rejects.toThrow("카카오");
    await expect(kakaoUnlink(1, { adminKey: "" })).rejects.toThrow("KAKAO_ADMIN_KEY");
  });

  it("구글: 무효 토큰은 이미 철회된 것으로 본다", async () => {
    expect(await revokeGoogleToken("t", { fetchImpl: async () => res(200) })).toEqual({ ok: true });
    expect(await revokeGoogleToken("t", { fetchImpl: async () => res(400, { error: "invalid_token" }) })).toEqual({ ok: true, already: true });
    expect(await revokeGoogleToken("")).toEqual({ ok: true, already: true });
  });

  it("애플 client_secret 은 .p8(EC P-256) 키로 ES256 서명된다", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().replace(/\n/g, "\\n"); // .env 처럼 \n 한 줄
    const jwt = appleClientSecret({ APPLE_SIGNIN_KEY_ID: "KEY1", APPLE_TEAM_ID: "TEAM1", APPLE_SIGNIN_PRIVATE_KEY: pem, clientId: "kr.app", now: 1_800_000_000_000 });
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY1" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toMatchObject({ iss: "TEAM1", sub: "kr.app", aud: "https://appleid.apple.com", iat: 1_800_000_000 });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("애플 identity token: 서명·대상·만료를 검사한다", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "K1", alg: "RS256" };
    const now = 1_800_000_000_000;
    const make = (claims: Record<string, unknown>, kid = "K1") => {
      const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const data = `${enc({ alg: "RS256", kid })}.${enc({ iss: "https://appleid.apple.com", aud: "kr.app", sub: "001.abc", exp: now / 1000 + 600, ...claims })}`;
      return `${data}.${sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url")}`;
    };
    const fetchImpl = async () => res(200, { keys: [jwk] });
    const o = { audience: "kr.app", fetchImpl, now };
    expect(await verifyAppleIdentityToken(make({ email: "a@privaterelay.appleid.com", email_verified: "true" }), o)).toEqual({
      sub: "001.abc",
      email: "a@privaterelay.appleid.com",
      emailVerified: true,
    });
    await expect(verifyAppleIdentityToken(make({ aud: "other.app" }), o)).rejects.toThrow("대상");
    await expect(verifyAppleIdentityToken(make({ exp: now / 1000 - 1 }), o)).rejects.toThrow("만료");
    await expect(verifyAppleIdentityToken(make({ iss: "https://evil" }), o)).rejects.toThrow("발급자");
    const forged = make({}).split(".");
    forged[1] = Buffer.from(JSON.stringify({ iss: "https://appleid.apple.com", aud: "kr.app", sub: "someone-else", exp: now / 1000 + 600 })).toString("base64url");
    await expect(verifyAppleIdentityToken(forged.join("."), o)).rejects.toThrow("서명");
    await expect(verifyAppleIdentityToken(make({}, "nope"), o)).rejects.toThrow("공개키");
  });

  it("애플 토큰 철회: client_id·client_secret·token 을 보낸다", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const env = { APPLE_SIGNIN_KEY_ID: "K", APPLE_TEAM_ID: "T", APPLE_BUNDLE_ID: "kr.app", APPLE_SIGNIN_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
    let body = "";
    const out = await revokeAppleToken("RT", { ...env, fetchImpl: async (url: string, init: { body: URLSearchParams }) => ((body = `${url} ${init.body}`), res(200)) });
    expect(out).toEqual({ ok: true });
    expect(body).toContain("https://appleid.apple.com/auth/revoke");
    expect(body).toContain("client_id=kr.app");
    expect(body).toContain("token=RT");
    expect(body).toContain("token_type_hint=refresh_token");
  });
});

describe("출시 필수 기능 점검", () => {
  it("방금 만든 EC2 앱: 약관 페이지·사업자 정보는 있고, 로그인이 없어 탈퇴·애플은 해당 없음", async () => {
    const dir = await render("ec2");
    const c = await checkRelease(dir);
    const by = Object.fromEntries(c.items.map((i) => [i.key, i.ok]));
    expect(by).toMatchObject({ delete_api: null, apple_login: null, kakao_unlink: null, legal_pages: true, deletion_page: true, legal_info: true, legal_links: false });
    expect(c.hasLogin).toBe(false);
  });

  it("카카오 로그인만 있는 앱은 탈퇴·애플 로그인·연결 끊기가 빠졌다고 알린다", async () => {
    const dir = await render("ec2");
    await put(dir, {
      "backend/src/auth.mjs": 'if (url.pathname === "/auth/kakao") {}',
      "mobile/src/app/login.tsx": 'fetch(API + "/auth/kakao")',
    });
    const c = await checkRelease(dir);
    expect(missingItems(c).map((i) => i.key)).toEqual(["delete_api", "delete_ui", "apple_login", "kakao_unlink", "legal_links"]);
    const text = releaseCheckText(c);
    expect(text).toContain("⚠️ 회원 탈퇴 API");
    expect(text).toContain("애플 4.8");
    const req = releaseFixRequest(c);
    expect(req).toContain("docs/release-essentials.md");
    expect(req).toContain("Sign in with Apple");
    expect(req).not.toContain("약관·개인정보처리방침 페이지 (`/terms`");
  });

  it("오후사이처럼 다 갖춘 앱은 빠진 게 없다", async () => {
    const dir = await render("ec2");
    await put(dir, {
      "backend/src/server.mjs": [
        'if (url.pathname === "/auth/kakao") {}',
        'if (url.pathname === "/auth/apple") {}',
        'if (req.method === "DELETE" && url.pathname === "/me") { await kakaoUnlink(u.kakao_id); await revokeAppleToken(u.apple_refresh_token); }',
        'if (await handleLegal(req, res, url)) return; // "/terms" "/privacy" "/account-deletion"',
      ].join("\n"),
      "mobile/app.json": JSON.stringify({ expo: { ios: { usesAppleSignIn: true } } }),
      "mobile/src/lib/api.ts": 'export const deleteMe = () => call("/me", { method: "DELETE" });',
      "mobile/src/app/login.tsx": 'import * as AppleAuthentication from "expo-apple-authentication";',
      "mobile/src/app/more.tsx": 'openBrowserAsync(API + "/terms"); openBrowserAsync(API + "/privacy");',
    });
    const c = await checkRelease(dir);
    expect(missingItems(c)).toEqual([]);
    expect(releaseCheckText(c)).toContain("모두 보여요");
  });

  it("사람이 할 일: 애플 키·서버 .env·새 빌드·스토어 URL 을 앱 값으로 채운다. 키 값은 묻지 않는다", async () => {
    const dir = await render("ec2");
    await put(dir, { "backend/src/auth.mjs": '"/auth/kakao"' });
    const c = await checkRelease(dir);
    const t = humanStepsText(c, { apiUrl: "https://api-run-crew.example.kr", bundleId: "kr.run.app", ios: true, android: true });
    expect(t).toContain("Sign in with Apple");
    expect(t).toContain("`kr.run.app`");
    expect(t).toContain("APPLE_SIGNIN_PRIVATE_KEY");
    expect(t).toContain("새 iOS 빌드");
    expect(t).toContain("KAKAO_ADMIN_KEY");
    expect(t).toContain("https://api-run-crew.example.kr/privacy");
    expect(t).toContain("https://api-run-crew.example.kr/account-deletion");
    const noLogin = humanStepsText(await checkRelease(await render("ec2")), { ios: true, android: false });
    expect(noLogin).not.toContain("Sign in with Apple");
    expect(noLogin).not.toContain("account-deletion");
  });
});

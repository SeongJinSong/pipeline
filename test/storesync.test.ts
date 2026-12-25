import { generateKeyPairSync, verify } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { checkStore, postStoreCheck } from "../src/flows/store.js";
import { buildValue, listBuilds, runStoreBuild, runStoreSync, syncStore, syncText } from "../src/flows/storesync.js";
import { AscClient, ascToken, clientForApp, loadAscKeys, md5 } from "../src/integrations/appstoreconnect.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const KEY = { keyId: "KEY1", issuerId: "iss-1", privateKey: PEM };

type Route = (body: unknown, url: string) => { status?: number; json?: unknown };
interface Call {
  method: string;
  path: string;
  body?: unknown;
  auth?: string;
}

/** 경로(쿼리 빼고)로 답하는 가짜 App Store Connect */
function fakeAsc(routes: Record<string, Route | object>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, path: url.host === "api.appstoreconnect.apple.com" ? url.pathname : `${url.host}${url.pathname}`, body, auth: init.headers?.authorization });
    const key = `${method} ${url.host === "api.appstoreconnect.apple.com" ? url.pathname : url.host}`;
    const r = routes[key];
    const out = typeof r === "function" ? (r as Route)(body, input) : r ? { json: r } : method === "GET" ? { status: 404, json: { errors: [{ detail: "not found" }] } } : { json: undefined };
    const status = out.status ?? 200;
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const INFO = {
  locale: "ko",
  name: "포그니",
  subtitle: "사진으로 묻는 뜨개 가이드",
  description: "스와치나 도안 사진을 올리면 게이지를 읽어 줘요.",
  keywords: "뜨개,게이지",
  promotionalText: "새로 나왔어요",
  whatsNew: "버그를 고쳤어요",
  supportUrl: "https://api-pogni.example.kr/support",
  copyright: "2026 TSJ",
  categories: { primary: "LIFESTYLE", secondary: null },
  ageRating: { violenceCartoonOrFantasy: "NONE", userGeneratedContent: true },
  price: "FREE",
  review: { contact: { firstName: "성진", lastName: "송", email: "hi@example.com" }, demoAccountRequired: false, notes: "Sign in with Apple." },
};

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = 2;
  return b;
}

const SHOT = png(1206, 2622);
const FILES: Record<string, string | Buffer | object> = {
  "mobile/app.json": { expo: { name: "포그니", version: "1.0.0", ios: { supportsTablet: false, config: { usesNonExemptEncryption: false } } } },
  "mobile/eas.json": { submit: { production: { ios: { ascAppId: "123" } } } },
  "backend/src/server.mjs": "// api",
  "store/app-store.json": INFO,
  "store/privacy-labels.json": { collected: [] },
  "store/screenshots/iphone-6.3/01.png": SHOT,
};

async function repo(files: Record<string, string | Buffer | object>, dir?: string) {
  const root = dir ?? (await mkdtemp(join(tmpdir(), "sync-")));
  for (const [p, v] of Object.entries(files)) {
    await mkdir(join(root, p, ".."), { recursive: true });
    await writeFile(join(root, p), Buffer.isBuffer(v) || typeof v === "string" ? v : JSON.stringify(v));
  }
  return root;
}

/** 새 앱: 편집 버전 없음, 가격 없음, 스크린샷 세트 없음 */
function freshApp(over: Record<string, Route | object> = {}) {
  return fakeAsc({
    "GET /v1/apps/123": { data: { type: "apps", id: "123" } },
    "GET /v1/apps/123/appInfos": { data: [{ type: "appInfos", id: "INFO", attributes: { state: "PREPARE_FOR_SUBMISSION" } }] },
    "GET /v1/appInfos/INFO/appInfoLocalizations": { data: [{ type: "appInfoLocalizations", id: "AIL", attributes: { locale: "ko" } }] },
    "GET /v1/appInfos/INFO/ageRatingDeclaration": { data: { type: "ageRatingDeclarations", id: "AGE" } },
    "GET /v1/apps/123/appPricePoints": { data: [{ type: "appPricePoints", id: "PP1", attributes: { customerPrice: "1.0" } }, { type: "appPricePoints", id: "PP0", attributes: { customerPrice: "0.0" } }] },
    "GET /v1/apps/123/appStoreVersions": { data: [] },
    "POST /v1/appStoreVersions": { data: { type: "appStoreVersions", id: "VER", attributes: { versionString: "1.0.0" } } },
    "GET /v1/appStoreVersions/VER/appStoreVersionLocalizations": { data: [] },
    "POST /v1/appStoreVersionLocalizations": { data: { type: "appStoreVersionLocalizations", id: "LOC" } },
    "POST /v1/appStoreReviewDetails": { data: { type: "appStoreReviewDetails", id: "RD" } },
    "GET /v1/appStoreVersionLocalizations/LOC/appScreenshotSets": { data: [] },
    "POST /v1/appScreenshotSets": { data: { type: "appScreenshotSets", id: "SET" } },
    "POST /v1/appScreenshots": { data: { type: "appScreenshots", id: "SHOT1", attributes: { uploadOperations: [{ method: "PUT", url: "https://upload.example/1", offset: 0, length: SHOT.length, requestHeaders: [{ name: "Content-Type", value: "image/png" }] }] } } },
    "PUT upload.example": { json: undefined },
    "GET /v1/builds": {
      data: [{ type: "builds", id: "B7", attributes: { version: "7", uploadedDate: "2026-12-21T05:00:00-08:00" }, relationships: { preReleaseVersion: { data: { type: "preReleaseVersions", id: "PRV" } } } }],
      included: [{ type: "preReleaseVersions", id: "PRV", attributes: { version: "1.0.0" } }],
    },
    ...over,
  });
}

describe("App Store Connect 키와 토큰", () => {
  it("ES256 JWT: kid·iss·aud·15분 만료, 서명은 공개 키로 검증된다", () => {
    const t = ascToken(KEY, Date.UTC(2026, 11, 21));
    const [h, p, s] = t.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY1", typ: "JWT" });
    const body = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(body).toMatchObject({ iss: "iss-1", aud: "appstoreconnect-v1" });
    expect(body.exp - body.iat).toBe(900);
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("ASC_KEYS 와 키 폴더에서 읽고, 모양이 틀리거나 파일이 없으면 이유를 준다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asc-"));
    await writeFile(join(dir, "AuthKey_KEY1.p8"), PEM);
    const r = await loadAscKeys({ ASC_KEYS: ["KEY1:iss-1", "KEY2:iss-2", "broken"], ASC_KEY_DIR: dir });
    expect(r.keys.map((k) => k.keyId)).toEqual(["KEY1"]);
    expect(r.problems.join()).toContain("AuthKey_KEY2.p8");
    expect(r.problems.join()).toContain("키ID:발급자ID");
  });

  it("앱을 볼 수 있는 키를 고른다 (다른 팀 키는 건너뜀)", async () => {
    const seen: string[] = [];
    const f = (async (_u: string, init: { headers: Record<string, string> }) => {
      const kid = JSON.parse(Buffer.from(init.headers.authorization.split(" ")[1].split(".")[0], "base64url").toString()).kid;
      seen.push(kid);
      return new Response(kid === "B" ? '{"data":{"type":"apps","id":"123"}}' : '{"errors":[{"detail":"no"}]}', { status: kid === "B" ? 200 : 404 });
    }) as unknown as typeof fetch;
    const c = await clientForApp([{ ...KEY, keyId: "A" }, { ...KEY, keyId: "B" }], "123", f);
    expect(c?.key.keyId).toBe("B");
    expect(seen).toEqual(["A", "B"]);
    expect(await clientForApp([{ ...KEY, keyId: "A" }], "123", f)).toBeUndefined();
  });

  it("애플 오류 본문(detail)을 보여 준다", async () => {
    const { fetchImpl } = fakeAsc({ "GET /v1/apps/9": () => ({ status: 409, json: { errors: [{ title: "t", detail: "The version is not editable" }] } }) });
    await expect(new AscClient(KEY, fetchImpl).get("/v1/apps/9")).rejects.toThrow("409 GET /v1/apps/9: The version is not editable");
  });
});

describe("App Store Connect 반영", () => {
  it("새 앱: 정보·카테고리·연령 등급·무료 가격·새 버전(수동 출시)·문구·심사 정보·스크린샷을 넣는다", async () => {
    const dir = await repo(FILES);
    const check = await checkStore(dir);
    const { calls, fetchImpl } = freshApp();
    const o = await syncStore(new AscClient(KEY, fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", privacyPolicyUrl: "https://api-pogni.example.kr/privacy", phone: "+82 10-0000-0000", dir, check });
    expect(o.results.filter((r) => !r.ok)).toEqual([]);
    expect(o.versionId).toBe("VER");
    const by = (m: string, p: string) => calls.filter((c) => c.method === m && c.path === p).map((c) => c.body as { data: { attributes?: Record<string, unknown>; relationships?: Record<string, unknown> }; included?: unknown[] });
    expect(by("PATCH", "/v1/appInfoLocalizations/AIL")[0].data.attributes).toEqual({ name: "포그니", subtitle: INFO.subtitle, privacyPolicyUrl: "https://api-pogni.example.kr/privacy" });
    expect(by("PATCH", "/v1/appInfos/INFO")[0].data.relationships).toEqual({ primaryCategory: { data: { type: "appCategories", id: "LIFESTYLE" } }, secondaryCategory: { data: null } });
    expect(by("PATCH", "/v1/ageRatingDeclarations/AGE")[0].data.attributes).toEqual(INFO.ageRating);
    const price = by("POST", "/v1/appPriceSchedules")[0];
    expect(JSON.stringify(price)).toContain('"appPricePoints","id":"PP0"');
    expect(JSON.stringify(price)).toContain('"territories","id":"KOR"');
    expect(by("POST", "/v1/appStoreVersions")[0].data.attributes).toEqual({ platform: "IOS", versionString: "1.0.0", releaseType: "MANUAL" });
    expect(by("PATCH", "/v1/appStoreVersions/VER")[0].data.attributes).toEqual({ releaseType: "MANUAL", copyright: "2026 TSJ" });
    const loc = by("POST", "/v1/appStoreVersionLocalizations")[0].data.attributes!;
    expect(loc).toMatchObject({ locale: "ko", description: INFO.description, keywords: "뜨개,게이지", supportUrl: INFO.supportUrl });
    expect(loc.whatsNew).toBeUndefined(); // 첫 버전
    expect(o.results.find((r) => r.label.startsWith("설명"))?.note).toContain("첫 버전");
    const rd = by("POST", "/v1/appStoreReviewDetails")[0].data.attributes!;
    expect(rd).toMatchObject({ contactFirstName: "성진", contactLastName: "송", contactEmail: "hi@example.com", contactPhone: "+82 10-0000-0000", demoAccountRequired: false });
    expect(JSON.stringify(rd)).not.toContain("assword");
    expect(by("POST", "/v1/appScreenshotSets")[0].data.attributes).toEqual({ screenshotDisplayType: "APP_IPHONE_61" });
    expect(by("POST", "/v1/appScreenshots")[0].data.attributes).toEqual({ fileName: "01.png", fileSize: SHOT.length });
    expect(calls.find((c) => c.path === "upload.example/1")).toMatchObject({ method: "PUT", auth: undefined });
    expect(by("PATCH", "/v1/appScreenshots/SHOT1")[0].data.attributes).toEqual({ uploaded: true, sourceFileChecksum: md5(SHOT) });
    // 심사 제출은 하지 않는다
    expect(calls.some((c) => c.path.includes("reviewSubmission"))).toBe(false);
  });

  it("다시 누르면: 기존 버전·가격·문구를 고치고, 같은 스크린샷은 건너뛴다. 출시된 적 있으면 '새로운 기능' 도", async () => {
    const dir = await repo(FILES);
    const check = await checkStore(dir);
    const { calls, fetchImpl } = freshApp({
      "GET /v1/apps/123/appPriceSchedule": { data: { type: "appPriceSchedules", id: "PS" }, included: [{ type: "appPrices", id: "x" }] },
      "GET /v1/apps/123/appStoreVersions": {
        data: [
          { type: "appStoreVersions", id: "OLD", attributes: { versionString: "0.9.0", appVersionState: "READY_FOR_DISTRIBUTION" } },
          { type: "appStoreVersions", id: "VER", attributes: { versionString: "1.0.0", appVersionState: "PREPARE_FOR_SUBMISSION" }, relationships: { build: { data: { type: "builds", id: "B7" } } } },
        ],
      },
      "GET /v1/builds/B7": { data: { type: "builds", id: "B7", attributes: { version: "7" } } },
      "GET /v1/appStoreVersions/VER/appStoreVersionLocalizations": { data: [{ type: "appStoreVersionLocalizations", id: "LOC", attributes: { locale: "ko" } }] },
      "GET /v1/appStoreVersions/VER/appStoreReviewDetail": { data: { type: "appStoreReviewDetails", id: "RD" } },
      "GET /v1/appStoreVersionLocalizations/LOC/appScreenshotSets": { data: [{ type: "appScreenshotSets", id: "SET", attributes: { screenshotDisplayType: "APP_IPHONE_61" } }] },
      "GET /v1/appScreenshotSets/SET/appScreenshots": { data: [{ type: "appScreenshots", id: "S0", attributes: { sourceFileChecksum: md5(SHOT) } }] },
    });
    const o = await syncStore(new AscClient(KEY, fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", dir, check });
    expect(o.currentBuild).toBe("7");
    expect(calls.some((c) => c.method === "POST" && (c.path === "/v1/appStoreVersions" || c.path === "/v1/appPriceSchedules" || c.path === "/v1/appScreenshots"))).toBe(false);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect((calls.find((c) => c.method === "PATCH" && c.path === "/v1/appStoreVersionLocalizations/LOC")?.body as { data: { attributes: { whatsNew: string } } }).data.attributes.whatsNew).toBe("버그를 고쳤어요");
    expect(calls.some((c) => c.method === "PATCH" && c.path === "/v1/appStoreReviewDetails/RD")).toBe(true);
    const text = syncText(o);
    expect(text).toContain("가격 (무료) — 이미 정해져 있어 그대로 뒀어요");
    expect(text).toContain("스크린샷 iphone-6.3 (1장) — 이미 같아요");
    expect(text).toContain("ASC_REVIEW_PHONE");
    expect(text).toContain("붙은 빌드: 7");
  });

  it("스크린샷이 바뀌면 지우고 순서대로 다시 올린다", async () => {
    const dir = await repo({ ...FILES, "store/screenshots/iphone-6.3/02.png": png(1179, 2556) });
    const check = await checkStore(dir);
    let n = 0;
    const { calls, fetchImpl } = freshApp({
      "GET /v1/appStoreVersionLocalizations/LOC/appScreenshotSets": { data: [{ type: "appScreenshotSets", id: "SET", attributes: { screenshotDisplayType: "APP_IPHONE_61" } }] },
      "GET /v1/appScreenshotSets/SET/appScreenshots": { data: [{ type: "appScreenshots", id: "S0", attributes: { sourceFileChecksum: "old" } }] },
      "POST /v1/appScreenshots": () => ({ json: { data: { type: "appScreenshots", id: `N${++n}`, attributes: { uploadOperations: [] } } } }),
    });
    await syncStore(new AscClient(KEY, fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", dir, check, keepRelease: true });
    expect(calls.filter((c) => c.method === "PATCH" && c.path.startsWith("/v1/appStoreVersions/")).map((c) => JSON.stringify(c.body)).join()).not.toContain("releaseType");
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/v1/appScreenshots/S0"]);
    expect(calls.find((c) => c.path === "/v1/appScreenshotSets/SET/relationships/appScreenshots")?.body).toEqual({ data: [{ type: "appScreenshots", id: "N1" }, { type: "appScreenshots", id: "N2" }] });
  });

  it("심사 중인 버전뿐이면 건드리지 않고 멈춘다. 이미 낸 버전 번호면 올리라고 한다", async () => {
    const dir = await repo(FILES);
    const check = await checkStore(dir);
    const busy = freshApp({ "GET /v1/apps/123/appStoreVersions": { data: [{ type: "appStoreVersions", id: "V", attributes: { versionString: "1.0.0", appStoreState: "WAITING_FOR_REVIEW" } }] } });
    const o = await syncStore(new AscClient(KEY, busy.fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", dir, check });
    expect(o.stopped).toContain("WAITING_FOR_REVIEW");
    expect(o.versionId).toBeUndefined();
    expect(busy.calls.some((c) => c.path.startsWith("/v1/appStoreVersion") && c.method !== "GET")).toBe(false);
    const same = freshApp({ "GET /v1/apps/123/appStoreVersions": { data: [{ type: "appStoreVersions", id: "V", attributes: { versionString: "1.0.0", appVersionState: "READY_FOR_DISTRIBUTION" } }] } });
    const o2 = await syncStore(new AscClient(KEY, same.fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", dir, check });
    expect(o2.stopped).toContain("이미 낸 버전");
  });

  it("한 항목이 실패해도 나머지는 계속하고 ⚠️ 로 알린다", async () => {
    const dir = await repo(FILES);
    const check = await checkStore(dir);
    const { fetchImpl } = freshApp({ "PATCH /v1/ageRatingDeclarations/AGE": () => ({ status: 409, json: { errors: [{ detail: "unknown attribute 'violenceCartoonOrFantasy'" }] } }) });
    const o = await syncStore(new AscClient(KEY, fetchImpl), { ascAppId: "123", info: INFO, appVersion: "1.0.0", phone: "1", dir, check });
    expect(o.results.filter((r) => !r.ok).map((r) => r.label)).toEqual(["연령 등급"]);
    expect(syncText(o)).toContain("⚠️ 연령 등급 — 409 PATCH /v1/ageRatingDeclarations/AGE: unknown attribute");
    expect(o.versionId).toBe("VER");
  });

  it("빌드 목록: 처리 끝난 빌드의 번호·버전·업로드 시각", async () => {
    const { calls, fetchImpl } = freshApp();
    expect(await listBuilds(new AscClient(KEY, fetchImpl), "123")).toEqual([{ id: "B7", number: "7", version: "1.0.0", uploaded: "2026-12-21 05:00" }]);
    const q = calls[0];
    expect(q.path).toBe("/v1/builds");
  });
});

function slack(files: Record<string, string | Buffer | object>, config: Record<string, unknown>, fetchImpl?: typeof fetch) {
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const updates: string[] = [];
  const notifier = {
    async post(_c: string, t: string, x: { threadTs?: string; blocks?: unknown[] } = {}) { posts.push({ text: t, ...x }); return `p${posts.length}`; },
    async update(_c: string, ts: string, t: string, blocks?: unknown[]) { updates.push(`${ts} ${t} ${JSON.stringify(blocks)}`); },
  } as unknown as Notifier;
  const github = { clone: async (_r: string, dir: string) => void (await repo(files, dir)) };
  const store = new Store(":memory:");
  const made = store.createApp({ slug: "pogni", name: "포그니", idea: "i", repo: "me/pogni", created_by: "U1", connected: true });
  store.updateApp(made.id, { slack_channel_id: "C1", status: "ready" });
  const deps = { store, notifier, github, fetch: fetchImpl, config: { WORKSPACE_DIR: tmpdir(), APPS_DOMAIN: "example.kr", ASC_KEYS: [], ASC_KEY_DIR: "/nope", ...config }, queue: new SerialQueue() } as unknown as Deps;
  return { deps, app: store.getApp(made.id)!, posts, updates };
}

describe("Slack 흐름 (반영·빌드 선택)", () => {
  it("키가 없으면 반영 버튼 없이 이유를, 있으면 확인 창 달린 [App Store Connect 에 반영]", async () => {
    const no = slack(FILES, {});
    await postStoreCheck(no.deps, no.app, "T1");
    expect(JSON.stringify(no.posts[0].blocks)).not.toContain("store_sync_run");
    expect(no.posts[0].text).toContain("ASC_KEYS");
    const yes = slack(FILES, { ASC_KEYS: ["KEY1:iss-1"] });
    await postStoreCheck(yes.deps, yes.app, "T1");
    const card = JSON.stringify(yes.posts[0].blocks);
    expect(card).toContain(`"action_id":"store_sync_run"`);
    expect(card).toContain("App Store Connect 에 반영할까요?");
    const noAsc = slack({ ...FILES, "mobile/eas.json": { submit: { production: { ios: {} } } } }, { ASC_KEYS: ["KEY1:iss-1"] });
    await postStoreCheck(noAsc.deps, noAsc.app, "T1");
    expect(noAsc.posts[0].text).toContain("ascAppId");
  });

  it("[반영] → 결과와 빌드 버튼, [빌드 선택] → 버전에 연결하고 카드 정리", async () => {
    const keyDir = await mkdtemp(join(tmpdir(), "asc-"));
    await writeFile(join(keyDir, "AuthKey_KEY1.p8"), PEM);
    const { calls, fetchImpl } = freshApp({ "PATCH /v1/appStoreVersions/VER/relationships/build": { json: undefined } });
    const t = slack(FILES, { ASC_KEYS: ["KEY1:iss-1"], ASC_KEY_DIR: keyDir, ASC_REVIEW_PHONE: "+82 10-1" }, fetchImpl);
    await runStoreSync(t.deps, String(t.app.id), "U1", { ts: "card", threadTs: "T1" });
    expect(t.updates[0]).toContain("반영을 시작했어요");
    const result = t.posts[0];
    expect(result.threadTs).toBe("T1");
    expect(result.text).toContain("App Store Connect 반영 결과");
    expect(result.text).not.toContain("⚠️");
    const privacy = calls.find((c) => c.path === "/v1/appInfoLocalizations/AIL")?.body as { data: { attributes: { privacyPolicyUrl: string } } };
    expect(privacy.data.attributes.privacyPolicyUrl).toBe("https://api-pogni.example.kr/privacy");
    const value = buildValue(t.app.id, "123", "VER", { id: "B7", number: "7", version: "1.0.0", uploaded: "" });
    expect(JSON.stringify(result.blocks)).toContain(`"value":"${value}"`);
    expect(JSON.stringify(result.blocks)).toContain("1.0.0 (7)");
    await runStoreBuild(t.deps, value, "U1", { ts: "card2", threadTs: "T1" });
    expect(calls.find((c) => c.method === "PATCH" && c.path === "/v1/appStoreVersions/VER/relationships/build")?.body).toEqual({ data: { type: "builds", id: "B7" } });
    expect(t.updates[1]).toContain("빌드 7");
  });

  it("[반영] 은 키 파일이 없거나 필수 스크린샷이 없으면 아무것도 쓰지 않고 이유를 던진다", async () => {
    const { calls, fetchImpl } = freshApp();
    const t = slack(FILES, { ASC_KEYS: ["KEY1:iss-1"] }, fetchImpl);
    await expect(runStoreSync(t.deps, String(t.app.id), "U1", { ts: "card", threadTs: "T1" })).rejects.toThrow("AuthKey_KEY1.p8");
    const { ["store/screenshots/iphone-6.3/01.png"]: _s, ...noShots } = FILES;
    const u = slack(noShots, { ASC_KEYS: ["KEY1:iss-1"] }, fetchImpl);
    await expect(runStoreSync(u.deps, String(u.app.id), "U1", { ts: "card", threadTs: "T1" })).rejects.toThrow("스크린샷");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

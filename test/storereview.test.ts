import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import {
  ascPreflight,
  isReviewStatusRequest,
  isReviewSubmitRequest,
  offerReviewStatus,
  offerReviewSubmit,
  permissionProblems,
  pollStoreReviews,
  reviewNews,
  runReviewCancel,
  runReviewRelease,
  runReviewSubmit,
} from "../src/flows/storereview.js";
import { isStoreSubmitRequest } from "../src/flows/store.js";
import { AscClient } from "../src/integrations/appstoreconnect.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const KEY = { keyId: "KEY1", issuerId: "iss-1", privateKey: PEM };

type Route = (body: unknown, url: string) => { status?: number; json?: unknown };
interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** 경로(쿼리 빼고)로 답하는 가짜 App Store Connect. 실제 애플에는 아무것도 보내지 않는다 */
function fakeAsc(routes: Record<string, Route | object>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string, init: { method?: string; body?: unknown } = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, path: url.pathname, body });
    const r = routes[`${method} ${url.pathname}`];
    const out = typeof r === "function" ? (r as Route)(body, input) : r ? { json: r } : method === "GET" ? { status: 404, json: { errors: [{ detail: "not found" }] } } : { json: undefined };
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const ver = (id: string, state: string, v = "1.0.0") => ({ type: "appStoreVersions", id, attributes: { versionString: v, appVersionState: state } });
const sub = (id: string, state: string) => ({ type: "reviewSubmissions", id, attributes: { state, platform: "IOS" } });

/** 제출 준비가 다 된 앱 (버전 VER, 빌드 8, 연락처 있음, 제출 기록 없음) */
function readyApp(over: Record<string, Route | object> = {}) {
  return fakeAsc({
    "GET /v1/apps/123": { data: { type: "apps", id: "123" } },
    "GET /v1/apps/123/appStoreVersions": { data: [ver("VER", "PREPARE_FOR_SUBMISSION")] },
    "GET /v1/reviewSubmissions": { data: [] },
    "GET /v1/appStoreVersions/VER/build": { data: { type: "builds", id: "B8", attributes: { version: "8", processingState: "VALID", expired: false, usesNonExemptEncryption: false } } },
    "GET /v1/appStoreVersions/VER/appStoreReviewDetail": { data: { type: "appStoreReviewDetails", id: "RD", attributes: { contactFirstName: "성진", contactLastName: "송", contactEmail: "a@b.kr", contactPhone: "+82 10-0", demoAccountRequired: false } } },
    ...over,
  });
}

const APP_JSON = {
  expo: {
    name: "포그니",
    version: "1.0.0",
    plugins: ["expo-router", ["expo-secure-store", { faceIDPermission: false }], ["expo-image-picker", { photosPermission: "사진을 골라요", cameraPermission: "사진을 찍어요", microphonePermission: false }]],
    ios: { supportsTablet: false, config: { usesNonExemptEncryption: false }, infoPlist: { NSCameraUsageDescription: "사진을 찍어요" } },
  },
};
const FILES: Record<string, object | string> = {
  "mobile/app.json": APP_JSON,
  "mobile/eas.json": { submit: { production: { ios: { ascAppId: "123" } } } },
};

async function repo(files: Record<string, object | string>, root: string) {
  for (const [p, v] of Object.entries(files)) {
    await mkdir(join(root, p, ".."), { recursive: true });
    await writeFile(join(root, p), typeof v === "string" ? v : JSON.stringify(v));
  }
}

async function slack(files: Record<string, object | string>, fetchImpl: typeof fetch) {
  const keyDir = await mkdtemp(join(tmpdir(), "asc-"));
  await writeFile(join(keyDir, "AuthKey_KEY1.p8"), PEM);
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const updates: string[] = [];
  const notifier = {
    async post(_c: string, t: string, x: { threadTs?: string; blocks?: unknown[] } = {}) {
      posts.push({ text: t, ...x });
      return `p${posts.length}`;
    },
    async update(_c: string, ts: string, t: string, blocks?: unknown[]) {
      updates.push(`${ts} ${t} ${JSON.stringify(blocks)}`);
    },
  } as unknown as Notifier;
  const github = { clone: async (_r: string, dir: string) => void (await repo(files, dir)) };
  const store = new Store(":memory:");
  const made = store.createApp({ slug: "pogni", name: "포그니", idea: "i", repo: "me/pogni", created_by: "U1", connected: true });
  store.updateApp(made.id, { slack_channel_id: "C1", status: "ready" });
  const deps = {
    store,
    notifier,
    github,
    fetch: fetchImpl,
    config: { WORKSPACE_DIR: tmpdir(), APPS_DOMAIN: "example.kr", ASC_KEYS: ["KEY1:iss-1"], ASC_KEY_DIR: keyDir, ASC_REVIEW_POLL_MINUTES: 30 },
    queue: new SerialQueue(),
  } as unknown as Deps;
  return { deps, app: store.getApp(made.id)!, store, posts, updates };
}

const actionIds = (blocks?: unknown[]) =>
  JSON.stringify(blocks ?? [])
    .match(/"action_id":"[^"]+"/g)
    ?.map((s) => s.slice(13, -1)) ?? [];

describe("말 알아듣기", () => {
  it("심사 제출·상태를 알아듣고, '스토어 심사 준비' 는 점검표(0024) 몫으로 둔다", () => {
    expect(isReviewSubmitRequest("@파피 심사 제출해줘")).toBe(true);
    expect(isReviewSubmitRequest("앱스토어 심사 다시 제출해줘")).toBe(true);
    expect(isReviewSubmitRequest("심사에 올려줘")).toBe(true);
    expect(isReviewSubmitRequest("스토어 심사 준비해줘")).toBe(false);
    expect(isStoreSubmitRequest("스토어 심사 준비해줘")).toBe(true);
    expect(isReviewStatusRequest("심사 상태 알려줘")).toBe(true);
    expect(isReviewStatusRequest("심사 결과 어때?")).toBe(true);
    expect(isReviewSubmitRequest("심사 상태 알려줘")).toBe(false);
  });
});

describe("권한 문구 검사 (app.json)", () => {
  it("한국어 문구이거나 false 면 통과 (포그니·오후사이 지금 설정)", () => {
    expect(permissionProblems(APP_JSON)).toEqual([]);
  });

  it("12-22 거절 사례: expo-image-picker 옵션이 없으면 마이크 등 기본 영어 문구를 잡는다", () => {
    const p = permissionProblems({ expo: { plugins: ["expo-image-picker"] } });
    expect(p).toHaveLength(3);
    expect(p.join()).toContain("microphonePermission");
    expect(p.join()).toContain("false");
  });

  it("영어로 쓴 문구와 infoPlist 의 영어 NS…UsageDescription 도 잡는다", () => {
    const p = permissionProblems({
      expo: { plugins: [["expo-secure-store", { faceIDPermission: "Allow $(PRODUCT_NAME) to use Face ID" }]], ios: { infoPlist: { NSMicrophoneUsageDescription: "Allow mic", ITSAppUsesNonExemptEncryption: false } } },
    });
    expect(p).toHaveLength(2);
    expect(p.join()).toContain("faceIDPermission");
    expect(p.join()).toContain("NSMicrophoneUsageDescription");
  });
});

describe("App Store Connect 검사 (읽기만)", () => {
  it("다 준비됐으면 block 없이 버전·빌드를 돌려주고, 쓰는 요청은 없다", async () => {
    const { calls, fetchImpl } = readyApp();
    const pre = await ascPreflight(new AscClient(KEY, fetchImpl), "123");
    expect(pre.lines.filter((l) => l.level === "block")).toEqual([]);
    expect(pre.version).toMatchObject({ id: "VER", string: "1.0.0" });
    expect(pre.buildNumber).toBe("8");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("이미 심사 대기 중이면 막고 그 버전을 알려 준다 (지금 두 앱 상태)", async () => {
    const { fetchImpl } = readyApp({ "GET /v1/apps/123/appStoreVersions": { data: [ver("V2", "WAITING_FOR_REVIEW")] }, "GET /v1/reviewSubmissions": { data: [sub("S1", "WAITING_FOR_REVIEW")] } });
    const pre = await ascPreflight(new AscClient(KEY, fetchImpl), "123");
    expect(pre.lines[0]).toMatchObject({ level: "block", label: "심사 중인 제출" });
    expect(pre.inReview?.id).toBe("V2");
  });

  it("빌드가 없거나 연락처 전화가 비면 막는다", async () => {
    const { fetchImpl } = readyApp({
      "GET /v1/appStoreVersions/VER/build": { data: null },
      "GET /v1/appStoreVersions/VER/appStoreReviewDetail": { data: { type: "appStoreReviewDetails", id: "RD", attributes: { contactFirstName: "a", contactLastName: "b", contactEmail: "c" } } },
    });
    const pre = await ascPreflight(new AscClient(KEY, fetchImpl), "123");
    const blocks = pre.lines.filter((l) => l.level === "block").map((l) => `${l.label} ${l.note}`);
    expect(blocks.join()).toContain("빌드");
    expect(blocks.join()).toContain("contactPhone");
  });

  it("거절된 제출(UNRESOLVED_ISSUES)은 이어 쓰기로 표시한다", async () => {
    const { fetchImpl } = readyApp({ "GET /v1/apps/123/appStoreVersions": { data: [ver("VER", "REJECTED")] }, "GET /v1/reviewSubmissions": { data: [sub("S9", "UNRESOLVED_ISSUES")] } });
    const pre = await ascPreflight(new AscClient(KEY, fetchImpl), "123");
    expect(pre.reuse).toEqual({ id: "S9", state: "UNRESOLVED_ISSUES" });
    expect(pre.lines.some((l) => l.level === "block")).toBe(false);
  });
});

describe("Slack 흐름", () => {
  it("심사 제출해줘 → 점검표와 확인 창 달린 [심사 제출]", async () => {
    const { calls, fetchImpl } = readyApp();
    const t = await slack(FILES, fetchImpl);
    await offerReviewSubmit(t.deps, t.app, "T1");
    expect(t.posts[0].text).toContain("심사 제출 전 검사");
    expect(t.posts[0].text).not.toContain("⛔");
    expect(t.posts[0].text).toContain("개인정보 라벨");
    expect(actionIds(t.posts[0].blocks)).toEqual(["store_review_submit"]);
    expect(JSON.stringify(t.posts[0].blocks)).toContain("애플 심사에 제출할까요?");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("권한 문구가 영어 기본값이면 버튼 없이 막는다", async () => {
    const { fetchImpl } = readyApp();
    const t = await slack({ ...FILES, "mobile/app.json": { expo: { version: "1.0.0", plugins: ["expo-image-picker"], ios: { config: { usesNonExemptEncryption: false } } } } }, fetchImpl);
    await offerReviewSubmit(t.deps, t.app, "T1");
    expect(t.posts[0].text).toContain("⛔ 권한 문구");
    expect(t.posts[0].text).toContain("새 iOS 빌드");
    expect(actionIds(t.posts[0].blocks)).toEqual([]);
  });

  it("[심사 제출] → 제출 만들기·버전 넣기·submitted, 지켜보기 기록과 [제출 취소]", async () => {
    const { calls, fetchImpl } = readyApp({
      "POST /v1/reviewSubmissions": { data: sub("S1", "READY_FOR_REVIEW") },
      "GET /v1/reviewSubmissions/S1/items": { data: [] },
      "POST /v1/reviewSubmissionItems": { data: { type: "reviewSubmissionItems", id: "I1" } },
      "PATCH /v1/reviewSubmissions/S1": { data: sub("S1", "WAITING_FOR_REVIEW") },
    });
    const t = await slack(FILES, fetchImpl);
    await runReviewSubmit(t.deps, `${t.app.id}:123:VER`, "U1", { ts: "card", threadTs: "T1" });
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/reviewSubmissions", "POST /v1/reviewSubmissionItems", "PATCH /v1/reviewSubmissions/S1"]);
    expect(writes[0].body).toMatchObject({ data: { attributes: { platform: "IOS" }, relationships: { app: { data: { id: "123" } } } } });
    expect(writes[1].body).toMatchObject({ data: { relationships: { reviewSubmission: { data: { id: "S1" } }, appStoreVersion: { data: { id: "VER" } } } } });
    expect(writes[2].body).toMatchObject({ data: { attributes: { submitted: true } } });
    expect(t.updates[0]).toContain("심사 제출을 시작했어요");
    expect(t.posts[0].text).toContain("심사에 제출했어요");
    expect(actionIds(t.posts[0].blocks)).toEqual(["store_review_cancel"]);
    const rec = t.store.listWatchedStoreReviews();
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ submission_id: "S1", version_id: "VER", thread_ts: "T1" });
  });

  it("거절된 제출은 새로 만들지 않고 이어서 다시 보낸다", async () => {
    const { calls, fetchImpl } = readyApp({
      "GET /v1/apps/123/appStoreVersions": { data: [ver("VER", "REJECTED")] },
      "GET /v1/reviewSubmissions": { data: [sub("S9", "UNRESOLVED_ISSUES")] },
      "GET /v1/reviewSubmissions/S9/items": { data: [{ type: "reviewSubmissionItems", id: "I9", relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "VER" } } } }] },
      "PATCH /v1/reviewSubmissions/S9": { data: sub("S9", "WAITING_FOR_REVIEW") },
    });
    const t = await slack(FILES, fetchImpl);
    await runReviewSubmit(t.deps, `${t.app.id}:123:VER`, "U1", { ts: "card", threadTs: "T1" });
    expect(calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /v1/reviewSubmissions/S9"]);
  });

  it("버전 넣기가 실패하면 만든 제출을 취소하고 이유를 알린다 (안 보낸 제출이 남지 않게)", async () => {
    const { calls, fetchImpl } = readyApp({
      "POST /v1/reviewSubmissions": { data: sub("S1", "READY_FOR_REVIEW") },
      "GET /v1/reviewSubmissions/S1/items": { data: [] },
      "POST /v1/reviewSubmissionItems": () => ({ status: 409, json: { errors: [{ detail: "스크린샷이 필요해요" }] } }),
      "PATCH /v1/reviewSubmissions/S1": { data: sub("S1", "COMPLETE") },
    });
    const t = await slack(FILES, fetchImpl);
    await runReviewSubmit(t.deps, `${t.app.id}:123:VER`, "U1", { ts: "card", threadTs: "T1" });
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ data: { attributes: { canceled: true } } });
    expect(t.posts[0].text).toContain("스크린샷이 필요해요");
    expect(t.posts[0].text).toContain("취소했어요");
    expect(t.store.listWatchedStoreReviews()).toHaveLength(0);
  });

  it("누르는 사이에 심사 중이 되면 아무것도 쓰지 않고 멈춘다", async () => {
    const { calls, fetchImpl } = readyApp({ "GET /v1/apps/123/appStoreVersions": { data: [ver("VER", "WAITING_FOR_REVIEW")] } });
    const t = await slack(FILES, fetchImpl);
    await expect(runReviewSubmit(t.deps, `${t.app.id}:123:VER`, "U1", { ts: "card", threadTs: "T1" })).rejects.toThrow("제출할 수 없어요");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("심사 상태 → 지금 상태를 알리고 지켜보기 시작 (쓰는 요청 없음)", async () => {
    const { calls, fetchImpl } = readyApp({ "GET /v1/apps/123/appStoreVersions": { data: [ver("V2", "WAITING_FOR_REVIEW")] }, "GET /v1/reviewSubmissions": { data: [sub("S1", "WAITING_FOR_REVIEW")] } });
    const t = await slack(FILES, fetchImpl);
    await offerReviewStatus(t.deps, t.app, "T5");
    expect(t.posts[0].text).toContain("심사 대기 중");
    expect(actionIds(t.posts[0].blocks)).toEqual(["store_review_cancel"]);
    expect(t.store.listWatchedStoreReviews()[0]).toMatchObject({ version_id: "V2", submission_id: "S1", thread_ts: "T5" });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("상태 확인과 알림", () => {
  async function watched(state: Record<string, Route | object>) {
    const { calls, fetchImpl } = readyApp(state);
    const t = await slack(FILES, fetchImpl);
    const rec = t.store.watchStoreReview({ app_id: t.app.id, asc_app_id: "123", submission_id: "S1", version_id: "V2", version_string: "1.0.0", channel_id: "C1", thread_ts: "T1", last_state: "WAITING_FOR_REVIEW/WAITING_FOR_REVIEW" });
    return { ...t, calls, rec };
  }

  it("바뀌지 않으면 조용히, 승인되면 [출시] 버튼과 함께 한 번만 알린다", async () => {
    let state = "WAITING_FOR_REVIEW";
    const t = await watched({
      "GET /v1/appStoreVersions/V2": () => ({ json: { data: ver("V2", state) } }),
      "GET /v1/reviewSubmissions/S1": () => ({ json: { data: sub("S1", state === "WAITING_FOR_REVIEW" ? state : "COMPLETE") } }),
    });
    await pollStoreReviews(t.deps);
    expect(t.posts).toHaveLength(0);
    state = "PENDING_DEVELOPER_RELEASE";
    await pollStoreReviews(t.deps);
    await pollStoreReviews(t.deps);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0].threadTs).toBe("T1");
    expect(t.posts[0].text).toContain("승인됐어요");
    expect(actionIds(t.posts[0].blocks)).toEqual(["store_review_release"]);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("거절되면 App Store Connect 링크를 주고 지켜보기를 끝낸다 (사유 글은 API 로 못 읽음)", async () => {
    const t = await watched({ "GET /v1/appStoreVersions/V2": { data: ver("V2", "REJECTED") }, "GET /v1/reviewSubmissions/S1": { data: sub("S1", "UNRESOLVED_ISSUES") } });
    await pollStoreReviews(t.deps);
    expect(t.posts[0].text).toContain("거절됨");
    expect(t.posts[0].text).toContain("https://appstoreconnect.apple.com/apps/123/distribution");
    expect(t.store.listWatchedStoreReviews()).toHaveLength(0);
  });

  it("ASC 가 실패해도 던지지 않고 다음 확인 때 다시 본다", async () => {
    const t = await watched({ "GET /v1/appStoreVersions/V2": () => ({ status: 500, json: { errors: [{ detail: "down" }] } }) });
    await expect(pollStoreReviews(t.deps)).resolves.toBeUndefined();
    expect(t.posts).toHaveLength(0);
  });

  it("[출시] 는 출시 대기일 때만 release request 를 보낸다", async () => {
    const t = await watched({ "GET /v1/appStoreVersions/V2": { data: ver("V2", "PENDING_DEVELOPER_RELEASE") }, "POST /v1/appStoreVersionReleaseRequests": { data: { type: "appStoreVersionReleaseRequests", id: "R1" } } });
    await runReviewRelease(t.deps, String(t.rec.id), "U1", { ts: "card", threadTs: "T1" });
    const post = t.calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ data: { relationships: { appStoreVersion: { data: { id: "V2" } } } } });
    expect(t.updates[0]).toContain("출시를 눌렀어요");

    const t2 = await watched({ "GET /v1/appStoreVersions/V2": { data: ver("V2", "IN_REVIEW") } });
    await expect(runReviewRelease(t2.deps, String(t2.rec.id), "U1", { ts: "card", threadTs: "T1" })).rejects.toThrow("출시할 수 없어요");
    expect(t2.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("[제출 취소] 는 canceled=true 를 보내고 지켜보기를 끝낸다", async () => {
    const t = await watched({ "GET /v1/appStoreVersions/V2": { data: ver("V2", "WAITING_FOR_REVIEW") }, "GET /v1/reviewSubmissions/S1": { data: sub("S1", "WAITING_FOR_REVIEW") }, "PATCH /v1/reviewSubmissions/S1": { data: sub("S1", "CANCELING") } });
    await runReviewCancel(t.deps, String(t.rec.id), "U1", { ts: "card", threadTs: "T1" });
    expect(t.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ data: { attributes: { canceled: true } } });
    expect(t.store.listWatchedStoreReviews()).toHaveLength(0);
  });

  it("상태 문구: 심사 중엔 취소 버튼, 출시되면 끝", () => {
    const r = { version_string: "1.0.0", asc_app_id: "123" };
    expect(reviewNews(r, "IN_REVIEW", "IN_REVIEW")).toMatchObject({ cancel: true, done: false });
    expect(reviewNews(r, "READY_FOR_DISTRIBUTION", "COMPLETE")).toMatchObject({ done: true });
    expect(reviewNews(r, "DEVELOPER_REJECTED", "COMPLETE").text).toContain("취소");
  });
});

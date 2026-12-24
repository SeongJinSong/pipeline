import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseSettingRequest, runSetting } from "../src/flows/appsettings.js";
import type { Exec } from "../src/flows/appstatus.js";
import type { Deps } from "../src/flows/context.js";
import { isIosBuildRequest, namedTarget, startNamedBuild } from "../src/flows/iosbuild.js";
import { isPlayUploadRequest, uploadToClosedTest } from "../src/flows/playtest.js";
import { inviteTester, isTesterRequest, parseTester, pollTesterInvites } from "../src/flows/testers.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const b64 = (o: unknown) => ({ data: { content: Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64") } });

/** 가짜 Slack·GitHub 과, 부른 순서를 적는 가짜 fetch */
async function world(route: (method: string, path: string, body: unknown) => [number, unknown] | undefined, config: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "appops-"));
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  await writeFile(join(dir, "AuthKey_K.p8"), pem);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  await writeFile(join(dir, "play.json"), JSON.stringify({ type: "service_account", client_email: "x@y.z", private_key: rsa }));
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const posts: string[] = [];
  const store = new Store(":memory:");
  const rec = store.createApp({ slug: "demo", name: "데모", idea: "i", repo: "me/demo", created_by: "U1" });
  store.updateApp(rec.id, { slack_channel_id: "C1" });
  const deps = {
    store,
    queue: new SerialQueue(),
    config: { ASC_KEYS: ["K:I"], ASC_KEY_DIR: dir, GOOGLE_PLAY_KEY_FILE: join(dir, "play.json"), APPS_OPS_COMMAND: "sudo -n /x/ops", ...config },
    notifier: { post: async (_c: string, t: string) => (posts.push(t), "ts"), update: async () => undefined },
    github: {
      octokit: {
        repos: {
          getContent: async ({ path }: { path: string }) => {
            if (path === "mobile/eas.json") return b64({ submit: { production: { ios: { ascAppId: "77" } } } });
            if (path === "mobile/app.json") return b64({ expo: { version: "1.0.0", android: { package: "kr.demo.app" } } });
            throw new Error("404");
          },
        },
      },
    },
    fetch: async (url: string, init?: { method?: string; body?: unknown }) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : init?.body;
      calls.push({ method, path: decodeURIComponent(u.pathname + u.search), body });
      const [status, data] = route(method, decodeURIComponent(u.pathname + u.search), body) ?? [200, { data: [] }];
      return new Response(typeof data === "string" ? data : JSON.stringify(data), { status });
    },
  } as unknown as Deps;
  const writes = () => calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
  return { deps, store, posts, calls, writes, app: store.getApp(rec.id)! };
}

describe("아이폰 테스터 초대", () => {
  it("말 알아듣기와 이름 나누기", () => {
    for (const t of ["테스터 초대 홍길동 a@b.com", "아이폰 테스터 추가해줘 <mailto:a@b.com|a@b.com> 홍길동", "테스터 초대해줘"]) expect(isTesterRequest(t), t).toBe(true);
    for (const t of ["테스터 초대 화면 만들어줘", "테스터가 앱이 안 켜진대", "테스터 초대하지 마 a@b.com"]) expect(isTesterRequest(t), t).toBe(false);
    expect(parseTester("테스터 초대 홍길동 <mailto:A@b.com|A@b.com>")).toEqual({ email: "a@b.com", lastName: "홍", firstName: "길동" });
    expect(parseTester("아이폰 테스터로 남궁민수님 a@b.com 추가해줘")).toEqual({ email: "a@b.com", lastName: "남궁", firstName: "민수" });
    expect(parseTester("테스터 초대 Jane Doe j@d.io")).toEqual({ email: "j@d.io", lastName: "Doe", firstName: "Jane" });
    expect(parseTester("테스터 초대 a@b.com")).toContain("이름");
    expect(parseTester("테스터 초대 홍길동 a@b.com c@d.com")).toContain("한 명씩");
  });

  const GROUPS = { data: [{ type: "betaGroups", id: "EXT", attributes: { name: "외부", isInternalGroup: false } }, { type: "betaGroups", id: "G1", attributes: { name: "Team", isInternalGroup: true, hasAccessToAllBuilds: true } }] };

  it("팀에 없으면 이 앱만 보이는 마케팅 역할로 초대하고, 수락하면 내부 그룹에 넣고 이메일을 지운다", async () => {
    let accepted = false;
    const w = await world((m, p) => {
      if (p.startsWith("/v1/users?")) return [200, { data: accepted ? [{ type: "users", id: "U", attributes: { username: "A@b.com", allAppsVisible: false } }] : [] }];
      if (p.includes("/visibleApps")) return [200, { data: [{ type: "apps", id: "77" }] }];
      if (p.startsWith("/v1/userInvitations") && m === "GET") return [200, { data: w.writes().length && !accepted ? [{ type: "userInvitations", id: "I", attributes: { email: "a@b.com" } }] : [] }];
      if (p.startsWith("/v1/betaGroups?")) return [200, GROUPS];
    });
    await inviteTester(w.deps, w.app, "T1", "테스터 초대 홍길동 a@b.com");
    expect(w.writes()).toEqual(["POST /v1/userInvitations"]);
    const sent = w.calls.find((c) => c.method === "POST")!.body as { data: { attributes: object; relationships: object } };
    expect(sent.data.attributes).toMatchObject({ roles: ["MARKETING"], allAppsVisible: false, provisioningAllowed: false });
    expect(sent.data.relationships).toEqual({ visibleApps: { data: [{ type: "apps", id: "77" }] } });
    expect(w.posts.at(-1)).toContain("초대 메일을 보냈어요");

    await pollTesterInvites(w.deps); // 아직 수락 전
    expect(w.store.listWaitingTesterInvites()).toHaveLength(1);
    accepted = true;
    await pollTesterInvites(w.deps);
    expect(w.writes()).toEqual(["POST /v1/userInvitations", "POST /v1/betaTesters"]);
    expect(JSON.stringify(w.calls.at(-1)!.body)).toContain('"G1"');
    expect(w.posts.at(-1)).toContain("`Team` 그룹에 넣었어요");
    expect(w.store.listWaitingTesterInvites()).toEqual([]);
    await pollTesterInvites(w.deps);
    expect(w.posts).toHaveLength(2);
  });

  it("이미 팀원이면 이 앱을 볼 수 있게 하고 바로 넣는다", async () => {
    const w = await world((_m, p) => {
      if (p.startsWith("/v1/users?")) return [200, { data: [{ type: "users", id: "U", attributes: { username: "a@b.com", allAppsVisible: false } }] }];
      if (p.startsWith("/v1/betaGroups?")) return [200, GROUPS];
      if (p.startsWith("/v1/betaTesters?") && !p.includes("betaGroups")) return [200, { data: [{ type: "betaTesters", id: "BT", attributes: { email: "a@b.com" } }] }];
    });
    await inviteTester(w.deps, w.app, "T1", "테스터 초대 홍길동 a@b.com");
    expect(w.writes()).toEqual(["POST /v1/users/U/relationships/visibleApps", "POST /v1/betaGroups/G1/relationships/betaTesters"]);
  });

  it("키에 팀 초대 권한이 없으면 사람이 할 일을 알리고, 수락 뒤 그룹은 넣는다", async () => {
    let accepted = false;
    const w = await world((m, p) => {
      if (p.startsWith("/v1/users?") || p.startsWith("/v1/userInvitations")) return [403, { errors: [{ detail: "forbidden" }] }];
      if (p.startsWith("/v1/betaGroups?")) return [200, GROUPS];
      if (m === "POST" && p === "/v1/betaTesters") return accepted ? [201, { data: { type: "betaTesters", id: "x" } }] : [409, { errors: [{ detail: "not a team member" }] }];
    });
    await inviteTester(w.deps, w.app, "T1", "테스터 초대 홍길동 a@b.com");
    expect(w.posts.at(-1)).toContain("권한 부족");
    await pollTesterInvites(w.deps);
    expect(w.posts).toHaveLength(1);
    accepted = true;
    await pollTesterInvites(w.deps);
    expect(w.posts.at(-1)).toContain("그룹에 넣었어요");
  });

  it("안드로이드 테스터는 사람이 넣어야 한다고 알린다", async () => {
    const w = await world(() => undefined);
    await inviteTester(w.deps, w.app, "T1", "안드로이드 테스터 추가 홍길동 a@b.com");
    expect(w.posts[0]).toContain("Play Console");
    expect(w.calls).toEqual([]);
  });
});

describe("서버 설정", () => {
  it("말 알아듣기", () => {
    expect(parseSettingRequest("서버 설정 보여줘")).toEqual({ show: true });
    expect(parseSettingRequest("서버 설정 INQUIRY_FROM=2027-01-08")).toEqual({ key: "INQUIRY_FROM", value: "2027-01-08" });
    expect(parseSettingRequest("서버 설정 DAILY_FREE_LIMIT 를 20 으로 바꿔줘")).toEqual({ key: "DAILY_FREE_LIMIT", value: "20" });
    expect(parseSettingRequest("서버 설정 INQUIRY_SLACK_CHANNEL_ID = <#C0123456789|문의>")).toEqual({ key: "INQUIRY_SLACK_CHANNEL_ID", value: "C0123456789" });
    expect(parseSettingRequest("서버 설정 INQUIRY_FROM 비워줘")).toEqual({ key: "INQUIRY_FROM", value: "" });
    for (const t of ["서버 설정 화면 만들어줘", "알림 설정 바꿔줘"]) expect(parseSettingRequest(t), t).toBeNull();
  });

  it("앞뒤 값을 보여 주고, 스크립트가 거절하면 이유를 그대로 알린다", async () => {
    const w = await world(() => undefined);
    const exec = vi.fn<Exec>(async (_c, a) => {
      if (a.includes("settings")) return { code: 0, stdout: "INQUIRY_FROM=off\n", stderr: "" };
      if (a.includes("LOGIN_REQUIRED")) throw new Error("명령 실패 (1): x\n❌ LOGIN_REQUIRED 은(는) 여기서 바꿀 수 있는 설정이 아니에요");
      return { code: 0, stdout: "changed\n", stderr: "" };
    });
    await runSetting(w.deps, w.app, "T1", { key: "INQUIRY_FROM", value: "2027-01-08" }, exec);
    expect(exec).toHaveBeenLastCalledWith("sudo", ["-n", "/x/ops", "set", "demo", "INQUIRY_FROM", "2027-01-08"]);
    expect(w.posts.at(-1)).toContain("`off` 에서 `2027-01-08` 로");
    await runSetting(w.deps, w.app, "T1", { key: "LOGIN_REQUIRED", value: "0" }, exec);
    expect(w.posts.at(-1)).toContain("바꿀 수 있는 설정이 아니에요");
  });

  it("스크립트의 목록: 비밀값·로그인·개인정보 수집·자동 삭제는 못 바꾸고, 줄바꿈으로 다른 줄을 넣지 못한다", () => {
    const run = (k: string, v: string) => spawnSync("bash", [join(import.meta.dirname, "../deploy/app-ops.sh"), "check-setting", "demo", k, v]).status;
    for (const [k, v] of [["INQUIRY_FROM", "2027-01-08"], ["INQUIRY_FROM", "off"], ["INQUIRY_FROM", ""], ["DAILY_FREE_LIMIT", "20"], ["PONI_MODEL", "claude-opus-5-6"], ["SIGNUP_SLACK_CHANNEL_ID", "C0123456789"]]) expect(run(k, v), k).toBe(0);
    for (const [k, v] of [["INQUIRY_FROM", "off\nLOGIN_REQUIRED=0"], ["INQUIRY_FROM", "2027-13-01"], ["DAILY_FREE_LIMIT", "-1"], ["PONI_MAX_CONCURRENT", "50"]]) expect(run(k, v), k).toBe(1);
    for (const k of ["KAKAO_CLIENT_SECRET", "TOKEN_KEY", "DATABASE_URL", "LOGIN_REQUIRED", "GOOGLE_FAKE_LOGIN", "CORS_ORIGINS", "PHOTO_ORIGINAL_FROM", "ARCHIVE_DAYS", "PATH", ""]) expect(run(k, "1"), k).toBe(1);
  });
});

describe("Play 비공개 테스트", () => {
  const LINK = "https://expo.dev/artifacts/eas/abc123.aab";
  const play = (commit: (p: string) => [number, unknown]) => (m: string, p: string): [number, unknown] | undefined => {
    if (p === "/token") return [200, { access_token: "t" }];
    if (p.startsWith("/artifacts/")) return [200, "AAB"];
    if (p.includes(":commit")) return commit(p);
    if (p.includes("/bundles")) return [200, { versionCode: 7 }];
    if (m === "POST" && p.endsWith("/edits")) return [200, { id: "E" }];
    return [200, {}];
  };
  it("말 알아듣기", () => {
    for (const t of ["플레이 비공개 테스트에 올려줘", `비공개 테스트에 올려줘 <${LINK}>`, "안드로이드 비공개 테스트 업로드해줘"]) expect(isPlayUploadRequest(t), t).toBe(true);
    for (const t of ["플레이 스토어에 출시해줘", "비공개 테스트 올리지 말고 기다려", "비공개 앨범 만들어줘"]) expect(isPlayUploadRequest(t), t).toBe(false);
  });
  it("AAB 를 alpha 트랙에만 출시한다", async () => {
    const w = await world(play(() => [200, {}]));
    await uploadToClosedTest(w.deps, w.app, "T1", `비공개 테스트에 올려줘 <${LINK}>`, "U1");
    const base = "/androidpublisher/v3/applications/kr.demo.app/edits";
    expect(w.writes()).toEqual(["POST /token", `POST ${base}`, `POST /upload${base}/E/bundles?uploadType=media`, `PUT ${base}/E/tracks/alpha`, `POST ${base}/E:commit`]);
    expect(w.calls.find((c) => c.method === "PUT")!.body).toEqual({ track: "alpha", releases: [{ versionCodes: ["7"], status: "completed" }] });
    expect(w.posts.at(-1)).toContain("버전 7");
  });
  it("사람이 보내야 하는 앱이면 그렇게 알리고, 실패하면 편집을 지우고 이유를 말한다", async () => {
    const hand = await world(play((p) => (p.includes("?") ? [200, {}] : [400, { error: { message: "Please set the query parameter changesNotSentForReview to true" } }])));
    await uploadToClosedTest(hand.deps, hand.app, "T1", `비공개 테스트에 올려줘 ${LINK}`, "U1");
    expect(hand.posts.at(-1)).toContain("검토를 위해 전송");
    const bad = await world(play(() => [403, { error: { message: "The caller does not have permission" } }]));
    await uploadToClosedTest(bad.deps, bad.app, "T1", `비공개 테스트에 올려줘 ${LINK}`, "U1");
    expect(bad.writes().at(-1)).toMatch(/^DELETE /);
    expect(bad.posts.at(-1)).toContain("서비스 계정에 이 앱의");
  });
  it("키가 없으면 빌드하기 전에 멈춘다", async () => {
    const w = await world(() => undefined, { GOOGLE_PLAY_KEY_FILE: undefined });
    await uploadToClosedTest(w.deps, w.app, "T1", "비공개 테스트에 올려줘", "U1");
    expect(w.posts).toEqual([expect.stringContaining("GOOGLE_PLAY_KEY_FILE")]);
  });
});

describe("대상을 정해 말한 빌드", () => {
  it("하나로 정해지면 그 대상, 아니면 고르는 버튼", () => {
    const cases: Record<string, string | null> = { "iOS 빌드해줘": "ios", "안드로이드 빌드해줘": "android", "안드로이드 apk 뽑아줘": "apk", "앱 업데이트해줘": "ota", "앱 빌드해줘": null, "iOS 안드로이드 빌드해줘": null };
    for (const [t, want] of Object.entries(cases)) {
      expect(isIosBuildRequest(t), t).toBe(true);
      expect(namedTarget(t), t).toBe(want);
    }
  });

  it("버튼 없이 바로 돌리고 결과를 돌려준다. 앱 업데이트는 심사 중이면 미룬다", async () => {
    let version = "READY_FOR_DISTRIBUTION";
    const w = await world((_m, p) => (p.includes("appStoreVersions") ? [200, { data: [{ type: "v", id: "V", attributes: { versionString: "1.0.0", appVersionState: version } }] }] : p.startsWith("/v1/apps/77") ? [200, { data: { type: "apps", id: "77" } }] : undefined));
    const dispatch = vi.fn(async () => undefined);
    const gh = w.deps.github.octokit as unknown as { repos: Record<string, unknown>; actions: unknown };
    const base = gh.repos.getContent as (a: { path: string }) => Promise<unknown>;
    gh.repos.getContent = async (a: { path: string }) => (/(eas-update|android-build)\.yml$/.test(a.path) ? b64("on:\n  workflow_dispatch:\n    inputs:\n      profile:\n        default: production\n") : base(a));
    gh.repos.listCommits = async () => ({ data: [{ sha: "abcdef123", commit: { message: "x" } }] });
    gh.actions = {
      createWorkflowDispatch: dispatch,
      listWorkflowRuns: async (a: { status?: string }) => ({ data: { workflow_runs: a.status ? [] : [{ id: 1, html_url: "u", created_at: new Date().toISOString() }] } }),
      getWorkflowRun: async () => ({ data: { status: "completed", conclusion: "success", html_url: "u" } }),
      listJobsForWorkflowRun: async () => ({ data: { jobs: [{ id: 1, steps: [] }] } }),
      downloadJobLogsForWorkflowRun: async () => ({ data: "https://expo.dev/artifacts/eas/zz.aab" }),
    };
    const fast = { sleep: async () => undefined, intervalMs: 1, maxWaitMs: 50 };
    expect(await startNamedBuild(w.deps, w.app, "T1", "android", "U1", fast)).toEqual({ ok: true, file: "https://expo.dev/artifacts/eas/zz.aab", played: false });
    expect(await startNamedBuild(w.deps, w.app, "T1", "ota", "U1", fast)).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledTimes(2);
    version = "IN_REVIEW";
    expect(await startNamedBuild(w.deps, w.app, "T1", "ota", "U1", fast)).toEqual({ ok: false });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(w.store.getApp(w.app.id)!.update_pending).toBe("T1");
  });
});

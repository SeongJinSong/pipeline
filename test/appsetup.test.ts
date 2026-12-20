import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { applySetup, finishFirstIosBuild, firstIosCommands, hide, isAppSetupRequest, offerAppSetup, runAppSetup } from "../src/flows/appsetup.js";
import { offerIosBuildAfterMerge, PLAY_SUBMIT_STEP, runIosBuild } from "../src/flows/iosbuild.js";
import { agentEnv } from "../src/integrations/agent.js";
import { ExpoClient } from "../src/integrations/expo.js";
import { Store } from "../src/store.js";
import { exec } from "../src/util/exec.js";
import { SerialQueue } from "../src/util/serial.js";

const TOKEN = "expo-secret-token";
const PRIVATE = "MIIprivatekeyline0123456789abcdef";
const KEY = JSON.stringify({ type: "service_account", client_email: "bot@x.iam", private_key: `-----BEGIN PRIVATE KEY-----\n${PRIVATE}\n-----END PRIVATE KEY-----\n` });
const APP_JSON = { expo: { name: "포그니", slug: "pogni", ios: { bundleIdentifier: "kr.pogni.app" }, android: { package: "kr.pogni.app" } } };
const EAS_JSON = { submit: { production: { ios: {} } } };

async function setup(o: { files?: Record<string, unknown>; config?: Record<string, unknown>; openPrs?: unknown[]; asc?: string | null; pushFails?: boolean; failStep?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "appsetup-"));
  const keyFile = join(root, "play.json");
  await writeFile(keyFile, KEY);
  const files: Record<string, unknown> = {
    "mobile/app.json": APP_JSON,
    "mobile/eas.json": EAS_JSON,
    ".github/workflows/ios-build.yml": "name: ios",
    ...o.files,
  };
  const text = (v: unknown) => (typeof v === "string" ? v : `${JSON.stringify(v, null, 2)}\n`);
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const updates: string[] = [];
  const calls: string[] = [];
  const pushed: Record<string, string> = {};
  const notifier = {
    async post(_c: string, t: string, x: { threadTs?: string; blocks?: unknown[] } = {}) { posts.push({ text: t, ...x }); return `p${posts.length}`; },
    async update(_c: string, ts: string, t: string) { updates.push(`${ts} ${t}`); },
  } as unknown as Notifier;
  const github = {
    octokit: {
      paginate: async (fn: (a: unknown) => Promise<{ data: unknown[] }>, a: unknown) => (await fn(a)).data,
      pulls: { list: async () => ({ data: o.openPrs ?? [] }), listFiles: async () => ({ data: [{ filename: "mobile/app.json" }] }) },
      repos: {
        async getContent({ path }: { path: string }) {
          if (files[path] === undefined) throw Object.assign(new Error("nf"), { status: 404 });
          return { data: { content: Buffer.from(text(files[path])).toString("base64") } };
        },
        listCommits: async () => ({ data: [{ sha: "abcdef1234", commit: { message: "m" } }] }),
      },
      actions: {
        listWorkflowRuns: async (a: { status?: string }) => ({ data: { workflow_runs: a.status ? [] : [{ id: 9, html_url: "https://gh/run/9", created_at: new Date().toISOString() }] } }),
        createWorkflowDispatch: async (a: { workflow_id: string }) => void calls.push(`dispatch ${a.workflow_id}`),
        getWorkflowRun: async () => ({ data: { status: "completed", conclusion: "failure", html_url: "https://gh/run/9" } }),
        listJobsForWorkflowRun: async () => ({ data: { jobs: [{ steps: [{ name: o.failStep, conclusion: "failure" }] }] } }),
      },
    },
    setSecret: async (_r: string, name: string) => void calls.push(`secret ${name}`),
    async clone(_r: string, dir: string) {
      for (const [p, v] of Object.entries(files)) {
        if (v === undefined) continue;
        await mkdir(join(dir, p, ".."), { recursive: true });
        await writeFile(join(dir, p), text(v));
      }
      for (const a of [["init", "-q", "-b", "main"], ["config", "user.name", "t"], ["config", "user.email", "t@t"], ["add", "-A"], ["commit", "-qm", "init"]]) await exec("git", a, { cwd: dir });
    },
    async push(dir: string, branch: string) {
      if (o.pushFails) throw new Error(`denied ${TOKEN} ${PRIVATE}`);
      calls.push(`push ${branch}`);
      const names = (await exec("git", ["diff", "--name-only", "main", "HEAD"], { cwd: dir })).stdout.trim().split("\n");
      for (const n of names) pushed[n] = await readFile(join(dir, n), "utf8");
    },
    openPr: async (_r: string, _b: string, title: string) => { calls.push(`pr ${title}`); return 41; },
  };
  const expo = {
    ensureProject: async (a: string, s: string) => { calls.push(`expo ${a}/${s}`); return "proj-1"; },
    findAscAppId: async () => o.asc ?? null,
  };
  const store = new Store(":memory:");
  const config = { EXPO_TOKEN: TOKEN, EXPO_ACCOUNT: "ohusai", GOOGLE_PLAY_KEY_FILE: keyFile, WORKSPACE_DIR: root, ...o.config };
  const deps = { store, notifier, github, config, queue: new SerialQueue() } as unknown as Deps;
  const made = store.createApp({ slug: "pogni", name: "포그니", idea: "i", repo: "me/pogni", created_by: "U1", connected: true });
  store.updateApp(made.id, { slack_channel_id: "C1", status: "ready" });
  const app = store.getApp(made.id)!;
  const all = () => JSON.stringify([posts, updates]);
  return { deps, app, store, posts, updates, calls, pushed, expo, all };
}
const at = { ts: "card", threadTs: "T1" };

describe("앱 출시 준비", () => {
  it("짧은 요청만 알아듣는다", () => {
    for (const t of ["앱 출시 준비해줘", "포그니 앱 출시 설정 해줘"]) expect(isAppSetupRequest(t)).toBe(true);
    for (const t of ["앱 출시 준비 됐어?", "앱 출시 준비 하지 마", "앱 출시해줘", "앱 빌드해줘"]) expect(isAppSetupRequest(t)).toBe(false);
  });

  it("1·15 요청하면 정보와 대상 버튼만 보이고 아무것도 바꾸지 않는다", async () => {
    const t = await setup();
    await offerAppSetup(t.deps, t.app, "T1");
    const card = JSON.stringify(t.posts[0].blocks);
    for (const s of ["me/pogni", "포그니", "kr.pogni.app", "app_setup_run:ios", "app_setup_run:android", "app_setup_run:all", "app_setup_cancel"]) expect(card).toContain(s);
    expect(t.calls).toEqual([]);
  });

  it("3·4 토큰이나 앱 설정이 없으면 이름만 알리고 멈춘다", async () => {
    const a = await setup({ config: { EXPO_TOKEN: undefined } });
    await offerAppSetup(a.deps, a.app, "T1");
    expect(a.posts[0].text).toContain("EXPO_TOKEN");
    expect(a.posts[0].blocks).toBeUndefined();
    const b = await setup({ files: { "mobile/app.json": undefined } });
    await offerAppSetup(b.deps, b.app, "T1");
    expect(b.posts[0].text).toContain("mobile/app.json");
    const c = await setup({ files: { ".github/workflows/ios-build.yml": undefined } });
    await offerAppSetup(c.deps, c.app, "T1");
    expect(JSON.stringify(c.posts[0].blocks)).toContain("ios-build.yml");
    expect(JSON.stringify(c.posts[0].blocks)).not.toContain("app_setup_run:ios");
  });

  it("5·16·20 모두 시작: Secrets → Expo → 설정 PR 하나. 자동 머지하지 않는다", async () => {
    const t = await setup();
    await runAppSetup(t.deps, `${t.app.id}:all`, "U1", at, t.expo);
    expect(t.calls.slice(0, 3)).toEqual(["secret EXPO_TOKEN", "secret GOOGLE_SERVICE_ACCOUNT_KEY", "expo ohusai/pogni"]);
    expect(t.calls.filter((c) => c.startsWith("pr "))).toHaveLength(1);
    expect(Object.keys(t.pushed).sort()).toEqual([".github/workflows/android-build.yml", "mobile/app.json", "mobile/eas.json"]);
    expect(JSON.parse(t.pushed["mobile/app.json"]).expo).toEqual({ ...APP_JSON.expo, owner: "ohusai", extra: { eas: { projectId: "proj-1" } } });
    expect(JSON.parse(t.pushed["mobile/eas.json"]).submit.production.android).toEqual({ serviceAccountKeyPath: "/tmp/google-play-key.json", track: "internal", releaseStatus: "draft" });
    const change = t.store.getOpenChangeByThread(t.app.id, "T1")!;
    expect([change.status, change.pr_number]).toEqual(["preview", 41]);
    expect(t.all()).toContain("change_approve");
    expect(t.all() + JSON.stringify(t.pushed)).not.toContain(TOKEN);
    expect(t.all() + JSON.stringify(t.pushed)).not.toContain(PRIVATE);
  });

  it("6·12 이미 연결된 프로젝트와 열린 설정 PR 은 다시 만들지 않는다", async () => {
    const linked = { expo: { ...APP_JSON.expo, owner: "ohusai", extra: { eas: { projectId: "old" } } } };
    const a = await setup({ files: { "mobile/app.json": linked } });
    await runAppSetup(a.deps, `${a.app.id}:ios`, "U1", at, a.expo);
    expect(a.calls).toEqual(["secret EXPO_TOKEN"]);
    expect(a.all()).toContain("first_ios_done");
    const b = await setup({ openPrs: [{ number: 5, html_url: "https://gh/pull/5", head: { ref: "pipeline/3-app-setup" } }] });
    await runAppSetup(b.deps, `${b.app.id}:ios`, "U1", at, b.expo);
    expect(b.calls.some((c) => c.startsWith("pr ") || c.startsWith("push"))).toBe(false);
    expect(b.all()).toContain("https://gh/pull/5");
  });

  it("17 구글 키가 없으면 안드로이드만 멈추고 iOS 는 계속한다", async () => {
    const t = await setup({ config: { GOOGLE_PLAY_KEY_FILE: undefined } });
    await runAppSetup(t.deps, `${t.app.id}:all`, "U1", at, t.expo);
    expect(t.calls).not.toContain("secret GOOGLE_SERVICE_ACCOUNT_KEY");
    expect(Object.keys(t.pushed)).toEqual(["mobile/app.json"]);
    expect(t.all()).toContain("GOOGLE_PLAY_KEY_FILE");
  });

  it("8·9 [완료]: 제출이 없으면 버튼을 두고, 있으면 앱 번호만 바꾼 PR", async () => {
    const linked = { expo: { ...APP_JSON.expo, owner: "ohusai", extra: { eas: { projectId: "p" } } } };
    const a = await setup({ files: { "mobile/app.json": linked }, asc: null });
    await finishFirstIosBuild(a.deps, String(a.app.id), "U1", at, a.expo);
    expect(a.posts[0].text).toContain("안 보여요");
    expect([a.calls, a.updates]).toEqual([[], []]);
    const b = await setup({ files: { "mobile/app.json": linked }, asc: "6800000001" });
    await finishFirstIosBuild(b.deps, String(b.app.id), "U1", at, b.expo);
    expect(Object.keys(b.pushed)).toEqual(["mobile/eas.json"]);
    expect(JSON.parse(b.pushed["mobile/eas.json"])).toEqual({ submit: { production: { ios: { ascAppId: "6800000001" } } } });
    expect(b.updates).toHaveLength(1);
  });

  it("10·11 머지 뒤 첫 iOS 는 맥 명령, 앱 번호가 있으면 빌드 버튼 (자동 빌드 없음)", async () => {
    const a = await setup();
    await offerIosBuildAfterMerge(a.deps, a.app, "T1", 41);
    expect(a.all()).toContain("eas-cli@latest build -p ios --profile production --auto-submit");
    expect(a.all()).not.toContain("ios_build_run");
    const b = await setup({ files: { "mobile/eas.json": { submit: { production: { ios: { ascAppId: "1" } } } } } });
    await offerIosBuildAfterMerge(b.deps, b.app, "T1", 41);
    expect(b.all()).toContain("ios_build_run:ios");
    expect([...a.calls, ...b.calls]).toEqual([]);
  });

  it("첫 iOS 빌드 명령은 줄여 보이지 않게 짧은 줄로, 준비와 빌드를 나눠 보여 준다", async () => {
    const t = await setup();
    await offerIosBuildAfterMerge(t.deps, t.app, "T1", 41);
    const texts = (t.posts[0].blocks as Array<{ text?: { text: string } }>).map((b) => b.text?.text ?? "");
    const [prepare, build] = firstIosCommands("me/pogni");
    expect(texts.filter((x) => x.includes("```"))).toHaveLength(2);
    expect(texts.some((x) => x.includes(`\`\`\`${prepare}\`\`\``))).toBe(true);
    expect(texts.some((x) => x.includes(`\`\`\`${build}\`\`\``))).toBe(true);
    for (const line of [prepare, build].join("\n").split("\n")) expect(line.length).toBeLessThanOrEqual(80);
    await exec("bash", ["-n", "-c", prepare]);
  });

  it("13 오류 글과 로그에 비밀값이 없다", async () => {
    const t = await setup({ pushFails: true });
    const logs: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logs.push(a.join(" "));
    try {
      await runAppSetup(t.deps, `${t.app.id}:all`, "U1", at, t.expo);
    } finally {
      console.error = orig;
    }
    expect(t.posts.at(-1)!.text).toContain("denied *** ***");
    expect(t.all() + logs.join()).not.toMatch(new RegExp(`${TOKEN}|${PRIVATE}`));
    expect(hide(`a ${TOKEN}`, [TOKEN, undefined])).toBe("a ***");
  });

  it("14·20 코드 작업용 에이전트 환경에는 넘기지 않는다", () => {
    const env = agentEnv({ EXPO_TOKEN: TOKEN, GOOGLE_PLAY_KEY_FILE: "/k", PATH: "/bin" }, { keepApiKey: false });
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("18 안드로이드 워크플로: 내부 테스트 제출, 키는 레포 밖, 단계 이름이 코드와 같다", async () => {
    const yml = await readFile("templates/mobile/android-build.yml", "utf8");
    expect(yml).toContain(`- name: ${PLAY_SUBMIT_STEP}`);
    expect(yml).toContain("> /tmp/google-play-key.json");
    expect(yml).toContain("--non-interactive");
  });

  it("19 Play 업로드가 거절되면 직접 올리는 방법을 알린다", async () => {
    const t = await setup({ failStep: PLAY_SUBMIT_STEP, files: { ".github/workflows/android-build.yml": "x", "mobile/eas.json": { submit: { production: { ios: { ascAppId: "1" } } } } } });
    await offerIosBuildAfterMerge(t.deps, t.app, "T1", 41);
    const id = JSON.stringify(t.posts[0].blocks).match(/"value":"([^":]+):android"/)![1];
    await runIosBuild(t.deps, `${id}:android`, "U1", { sleep: async () => {}, intervalMs: 1, maxWaitMs: 1000 });
    expect(t.posts.at(-1)!.text).toMatch(/\.aab.*직접 올린/s);
  });

  it("이미 있는 값은 덮어쓰지 않는다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "apply-"));
    await mkdir(join(dir, "mobile"));
    await writeFile(join(dir, "mobile/app.json"), JSON.stringify({ expo: { owner: "me", extra: { eas: { projectId: "keep" } } } }));
    await applySetup(dir, { owner: "x", projectId: "new", android: false });
    expect(JSON.parse(await readFile(join(dir, "mobile/app.json"), "utf8")).expo).toEqual({ owner: "me", extra: { eas: { projectId: "keep" } } });
  });
});

describe("ExpoClient", () => {
  const client = (replies: unknown[], sent: any[] = []) =>
    new ExpoClient(TOKEN, (async (_u: string, i: { body: string }) => { sent.push(JSON.parse(i.body)); return new Response(JSON.stringify(replies.shift())); }) as unknown as typeof fetch);
  const notFound = { errors: [{ message: "nf", extensions: { errorCode: "EXPERIENCE_NOT_FOUND" } }] };

  it("있으면 쓰고, 없을 때만 만든다", async () => {
    const sent: any[] = [];
    expect(await client([{ data: { app: { byFullName: { id: "a" } } } }], sent).ensureProject("o", "s")).toBe("a");
    expect(sent).toHaveLength(1);
    const made: any[] = [];
    expect(await client([notFound, { data: { account: { byName: { id: "acc" } } } }, { data: { app: { createApp: { id: "n" } } } }], made).ensureProject("o", "s")).toBe("n");
    expect(made[2].variables).toEqual({ appInput: { accountId: "acc", projectName: "s" } });
  });

  it("권한 오류는 '없음' 으로 보지 않고 멈추며 토큰을 가린다", async () => {
    await expect(client([{ errors: [{ message: `bad ${TOKEN}` }] }]).ensureProject("o", "s")).rejects.toThrow("bad ***");
  });
});

import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import type { AppRecord } from "../src/store.js";
import { allKeys, cancelIosBuild, declaredInputs, isIosBuildRequest, offerIosBuild, offerIosBuildAfterMerge, runIosBuild } from "../src/flows/iosbuild.js";

const app = { id: 7, slug: "ohusai", repo: "SeongJinSong/ohusai", slack_channel_id: "C1" } as AppRecord;

function fakeDeps(opts: { ota?: boolean; otaAlt?: boolean; android?: boolean; files?: string[]; workflow?: boolean; active?: boolean; runs?: Array<{ status: string; conclusion: string | null }>; failStep?: string; androidYaml?: string; log?: string; playStep?: boolean } = {}) {
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const calls: string[] = [];
  const inputs: Array<Record<string, string>> = [];
  const workflows: string[] = [];
  let n = 0;
  const notifier: Notifier = {
    async post(_c, text, o = {}) { posts.push({ text, ...o }); return `ts-${++n}`; },
    async update(_c, ts, text) { posts.push({ text: `[update ${ts}] ${text}` }); },
    async createChannel() { return "C"; },
    async invite() {},
    async archiveChannel() {},
  };
  let dispatched = false;
  const runs = [...(opts.runs ?? [{ status: "completed", conclusion: "success" }])];
  const octokit = {
    async paginate(fn: (a: unknown) => Promise<{ data: unknown[] }>, a: unknown) { return (await fn(a)).data; },
    pulls: {
      async listFiles() { return { data: (opts.files ?? []).map((filename) => ({ filename })) }; },
    },
    repos: {
      async getContent({ path }: { path: string }) {
        if (path.endsWith("ios-build.yml") && opts.workflow === false) throw new Error("404");
        if (path.endsWith("android-build.yml") && !opts.android) throw new Error("404");
        if (path.endsWith("eas-update.yml") && !opts.ota) throw new Error("404");
        if (path.endsWith("app-update.yml") && !opts.otaAlt) throw new Error("404");
        if (path.endsWith("android-build.yml") && opts.androidYaml) return { data: { content: Buffer.from(opts.androidYaml).toString("base64") } };
        if (path === "mobile/app.json") return { data: { content: Buffer.from(JSON.stringify({ expo: { version: "1.0.0" } })).toString("base64") } };
        return { data: {} };
      },
      async listCommits() { return { data: [{ sha: "abcdef1234", commit: { message: "feat: 시간 다이얼\n\n본문" } }] }; },
    },
    actions: {
      async listWorkflowRuns(a: { status?: string; event?: string }) {
        if (a.status) return { data: { workflow_runs: opts.active && a.status === "in_progress" ? [{ html_url: "https://gh/run/1" }] : [] } };
        return { data: { workflow_runs: dispatched ? [{ id: 9, html_url: "https://gh/run/9", created_at: new Date().toISOString() }] : [] } };
      },
      async createWorkflowDispatch(a: { ref: string; workflow_id: string; inputs: { requested_by: string } }) {
        calls.push(`dispatch ${a.ref} ${a.inputs.requested_by}`);
        workflows.push(a.workflow_id);
        inputs.push(a.inputs);
        dispatched = true;
      },
      async getWorkflowRun() { return { data: { ...(runs.shift() ?? { status: "in_progress", conclusion: null }), html_url: "https://gh/run/9" } }; },
      async listJobsForWorkflowRun() {
        const steps = [{ name: "타입 검사", conclusion: opts.failStep ? "failure" : "success" }];
        if (opts.playStep) steps.push({ name: "Play 내부 테스트에 올리기", conclusion: "success" });
        return { data: { jobs: [{ id: 1, steps }] } };
      },
      async downloadJobLogsForWorkflowRun() { return { data: opts.log ?? "" }; },
    },
  };
  const deps = { notifier, github: { octokit }, store: { getApp: () => undefined } } as unknown as Deps;
  return { deps, posts, calls, inputs, workflows };
}

const valueOf = (blocks: unknown[] | undefined) => JSON.stringify(blocks).match(/"value":"([^"]+)"/)![1];
const fast = { sleep: async () => {}, intervalMs: 1, maxWaitMs: 50 };

describe("isIosBuildRequest", () => {
  it("짧은 iOS 빌드 요청만", () => {
    for (const t of ["iOS 빌드해줘", "ios 빌드 진행해", "테스트플라이트 올려줘", "아이폰 앱 빌드해줘", "TestFlight 에 올려"]) expect(isIosBuildRequest(t)).toBe(true);
    for (const t of ["빌드해줘", "iOS 빌드 하지 마", "iOS 빌드 되나?", "아이폰에서 시간 선택이 이상해", "x".repeat(50) + " ios 빌드"]) expect(isIosBuildRequest(t)).toBe(false);
  });
});

describe("offerIosBuild / runIosBuild", () => {
  it("버전·최근 커밋을 보여 주고 [빌드]를 누르면 main 에서 실행하고 결과를 알린다 (한 번만)", async () => {
    const { deps, posts, calls } = fakeDeps();
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).toContain("버전 1.0.0");
    expect(blocks).toContain("abcdef1 feat: 시간 다이얼");
    const id = valueOf(posts[0].blocks);
    await runIosBuild(deps, id, "U1", fast);
    expect(calls).toEqual(["dispatch main U1"]);
    expect(posts.some((p) => p.text.includes("https://gh/run/9") && p.threadTs === "t1")).toBe(true);
    expect(posts.at(-1)!.text).toMatch(/✅ .*TestFlight/);
    await expect(runIosBuild(deps, id, "U1", fast)).rejects.toThrow(/만료/);
  });

  it("실패하면 실패한 단계를 알린다", async () => {
    const { deps, posts } = fakeDeps({ runs: [{ status: "in_progress", conclusion: null }, { status: "completed", conclusion: "failure" }], failStep: "x" });
    await offerIosBuild(deps, app, "t1");
    await runIosBuild(deps, valueOf(posts[0].blocks), "U1", fast);
    expect(posts.at(-1)!.text).toMatch(/❌ .*타입 검사/);
  });

  it("워크플로가 없거나 이미 빌드 중이면 버튼을 띄우지 않는다", async () => {
    const a = fakeDeps({ workflow: false });
    await offerIosBuild(a.deps, app, "t1");
    expect(a.posts[0].text).toContain("워크플로");
    expect(a.posts[0].blocks).toBeUndefined();
    const b = fakeDeps({ active: true });
    await offerIosBuild(b.deps, app, "t1");
    expect(b.posts[0].text).toContain("모두 진행 중");
  });

  it("[취소]하면 실행하지 않는다", async () => {
    const { deps, posts, calls } = fakeDeps();
    await offerIosBuild(deps, app, "t1");
    const id = valueOf(posts[0].blocks);
    await cancelIosBuild(deps, id.split(":")[0], "U1");
    expect(posts.at(-1)!.text).toContain("취소");
    await expect(runIosBuild(deps, id, "U1", fast)).rejects.toThrow(/만료/);
    expect(calls).toEqual([]);
  });
});

describe("빌드 대상 고르기", () => {
  it("iOS·Android 워크플로가 다 있으면 대상별 버튼과 [모두], [모두]는 둘 다 실행", async () => {
    const { deps, posts, calls } = fakeDeps({ android: true });
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).toContain("ios_build_run:ios");
    expect(blocks).toContain("ios_build_run:android");
    expect(blocks).toContain("ios_build_run:all");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:all`, "U1", fast);
    expect(calls.sort()).toEqual(["dispatch main U1", "dispatch main U1"]);
  });

  it("Android 워크플로가 없으면 iOS 버튼만, 없는 이유를 적는다", async () => {
    const { deps, posts } = fakeDeps();
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).not.toContain("ios_build_run:android");
    expect(blocks).not.toContain("ios_build_run:all");
    expect(blocks).toContain("android-build.yml");
  });

  it("짧은 Android·앱 빌드 요청도 받는다", () => {
    for (const t of ["안드로이드 빌드해줘", "aos 빌드", "앱 배포해줘", "앱 빌드 해줘", "앱 업데이트해줘", "앱 업데이트 보내줘"]) expect(isIosBuildRequest(t)).toBe(true);
    for (const t of ["앱 업데이트 알림 화면 고쳐줘", "앱 업데이트 안내 문구 바꿔줘"]) expect(isIosBuildRequest(t)).toBe(false);
  });
});

describe("offerIosBuildAfterMerge", () => {
  it("머지된 PR 이 앱 코드를 바꿨으면 앱 배포(빌드) 버튼을 띄운다", async () => {
    const { deps, posts } = fakeDeps({ files: ["mobile/src/Calendar.tsx", "backend/src/app.mjs"] });
    expect(await offerIosBuildAfterMerge(deps, app, "t1", 21)).toBe(true);
    expect(posts[0].text).toContain("PR #21");
    expect(posts[0].text).toContain("앱도 배포할까요");
    expect(posts[0].threadTs).toBe("t1");
    expect(JSON.stringify(posts[0].blocks)).toContain("ios_build_run");
  });

  it("백엔드·문서만 바뀌었거나 워크플로가 없으면 아무 말도 안 한다", async () => {
    const a = fakeDeps({ files: ["backend/src/app.mjs", "docs/plans/x.md"] });
    expect(await offerIosBuildAfterMerge(a.deps, app, "t1", 21)).toBe(false);
    expect(a.posts).toEqual([]);
    const b = fakeDeps({ workflow: false, files: ["mobile/App.tsx"] });
    expect(await offerIosBuildAfterMerge(b.deps, app, "t1", 21)).toBe(false);
    expect(b.posts).toEqual([]);
  });

  it("이미 빌드 중이면 버튼 대신 안내만", async () => {
    const { deps, posts } = fakeDeps({ active: true, files: ["mobile/App.tsx"] });
    await offerIosBuildAfterMerge(deps, app, "t1", 21);
    expect(posts.at(-1)!.text).toContain("이미 앱 빌드가 돌고 있어요");
    expect(posts.at(-1)!.blocks).toBeUndefined();
  });
});

const APP_YAML = `on:
  workflow_dispatch:
    inputs:
      profile:
        description: "preview = APK"
        type: choice
        options: [preview, production]

jobs: {}
`;

describe("안드로이드 APK", () => {
  it("워크플로 입력 이름을 읽는다", () => {
    expect([...declaredInputs(APP_YAML)!]).toEqual(["profile"]);
    expect(declaredInputs("on:\n  workflow_dispatch:\n    inputs:\n      requested_by:\n        default: ''\n      profile:\n        default: preview\n")).toEqual(new Set(["requested_by", "profile"]));
    expect(declaredInputs("on:\n  workflow_dispatch:\njobs: {}\n")).toEqual(new Set());
    expect(declaredInputs("")).toBeUndefined();
  });

  it("profile 입력이 있으면 [APK] 버튼, 누르면 선언된 입력만 보내고 APK 링크를 알린다", async () => {
    const log = "2026 https://expo.dev/accounts/mujuhoney/projects/pogni/builds/0a1b-2c3d\n2026 https://expo.dev/artifacts/eas/abc123.apk\n";
    const { deps, posts, inputs } = fakeDeps({ android: true, androidYaml: APP_YAML, log });
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).toContain("ios_build_run:apk");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:apk`, "U1", fast);
    expect(inputs).toEqual([{ profile: "preview" }]);
    expect(posts.at(-1)!.text).toContain("https://expo.dev/artifacts/eas/abc123.apk");
    expect(posts.at(-1)!.text).toContain("builds/0a1b-2c3d");
  });

  it("Play 업로드 단계가 없는 레포의 AAB 빌드는 직접 올리라고 안내한다", async () => {
    const { deps, posts, inputs } = fakeDeps({ android: true, androidYaml: APP_YAML, log: "https://expo.dev/artifacts/eas/x.aab" });
    await offerIosBuild(deps, app, "t1");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:android`, "U1", fast);
    expect(inputs).toEqual([{ profile: "production" }]);
    expect(posts.at(-1)!.text).toContain("Play Console");
    expect(posts.at(-1)!.text).toContain("x.aab");
  });

  it("profile 입력이 없는 (템플릿) 워크플로면 APK 는 못 고르고, [모두]는 AAB·APK 를 같이 돌리지 않는다", async () => {
    const { deps, posts } = fakeDeps({ android: true, playStep: true });
    await offerIosBuild(deps, app, "t1");
    expect(JSON.stringify(posts[0].blocks)).not.toContain("ios_build_run:apk");
    expect(allKeys([{ key: "ios" }, { key: "android", group: "android" }, { key: "apk", group: "android" }])).toEqual(["ios", "android"]);
  });

  it("APK 요청 문장도 받는다", () => {
    for (const t of ["apk 빌드해줘", "APK 만들어줘", "apk 뽑아줘"]) expect(isIosBuildRequest(t)).toBe(true);
  });
});

describe("EAS 업데이트 (docs/plans/0027)", () => {
  it("eas-update.yml 이 있으면 확인 창이 붙은 버튼이 나오고 [모두 빌드]에는 안 들어간다", async () => {
    const { deps, posts, calls } = fakeDeps({ ota: true, android: true, androidYaml: "on:\n  workflow_dispatch:\n    inputs:\n      profile:\n        default: production\n" });
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).toContain("ios_build_run:ota");
    expect(blocks).toContain("깔린 앱(TestFlight·APK)에 바로 보내요");
    expect(blocks).toContain("1~3분");
    expect(blocks).toContain("ios_build_run:all");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:all`, "U1", fast);
    expect(calls).toHaveLength(2);
    expect(posts.some((p) => p.text.includes("⚡"))).toBe(false);
  });

  it("[EAS 업데이트]를 누르면 main 에서 실행하고 껐다 켜라고 알린다", async () => {
    const { deps, posts, calls } = fakeDeps({ ota: true });
    await offerIosBuild(deps, app, "t1");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:ota`, "U1", fast);
    expect(calls).toEqual(["dispatch main U1"]);
    expect(posts.some((p) => p.text.includes("보통 1~3분"))).toBe(true);
    expect(posts.some((p) => p.text.includes("✅ 업데이트를 올렸어요") && p.threadTs === "t1")).toBe(true);
  });

  it("app-update.yml 이름(포그니)으로도 찾아서 그 파일을 실행한다", async () => {
    const { deps, posts, calls, workflows } = fakeDeps({ otaAlt: true });
    await offerIosBuild(deps, app, "t1");
    expect(JSON.stringify(posts[0].blocks)).toContain("ios_build_run:ota");
    const id = valueOf(posts[0].blocks).split(":")[0];
    await runIosBuild(deps, `${id}:ota`, "U1", fast);
    expect(workflows).toEqual(["app-update.yml"]);
    expect(calls).toHaveLength(1);
  });

  it("워크플로가 없는 앱은 한 줄 안내만", async () => {
    const { deps, posts } = fakeDeps();
    await offerIosBuild(deps, app, "t1");
    const blocks = JSON.stringify(posts[0].blocks);
    expect(blocks).not.toContain("ios_build_run:ota");
    expect(blocks).toContain("아직 EAS 업데이트");
  });

  it("allKeys 는 solo 를 뺀다, 말로도 부른다", () => {
    expect(allKeys([{ key: "ios" }, { key: "ota", solo: true }])).toEqual(["ios"]);
    expect(isIosBuildRequest("EAS 업데이트 해줘")).toBe(true);
    expect(isIosBuildRequest("eas update 올려줘")).toBe(true);
  });
});

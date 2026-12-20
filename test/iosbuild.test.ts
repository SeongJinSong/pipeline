import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import type { AppRecord } from "../src/store.js";
import { cancelIosBuild, isIosBuildRequest, offerIosBuild, offerIosBuildAfterMerge, runIosBuild } from "../src/flows/iosbuild.js";

const app = { id: 7, slug: "ohusai", repo: "SeongJinSong/ohusai", slack_channel_id: "C1" } as AppRecord;

function fakeDeps(opts: { android?: boolean; files?: string[]; workflow?: boolean; active?: boolean; runs?: Array<{ status: string; conclusion: string | null }>; failStep?: string } = {}) {
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const calls: string[] = [];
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
      async createWorkflowDispatch(a: { ref: string; inputs: { requested_by: string } }) {
        calls.push(`dispatch ${a.ref} ${a.inputs.requested_by}`);
        dispatched = true;
      },
      async getWorkflowRun() { return { data: { ...(runs.shift() ?? { status: "in_progress", conclusion: null }), html_url: "https://gh/run/9" } }; },
      async listJobsForWorkflowRun() { return { data: { jobs: [{ steps: [{ name: "타입 검사", conclusion: opts.failStep ? "failure" : "success" }] }] } }; },
    },
  };
  const deps = { notifier, github: { octokit } } as unknown as Deps;
  return { deps, posts, calls };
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
    for (const t of ["안드로이드 빌드해줘", "aos 빌드", "앱 배포해줘", "앱 빌드 해줘"]) expect(isIosBuildRequest(t)).toBe(true);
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

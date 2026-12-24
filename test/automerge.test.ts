import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { appAfterMerge, flushPendingUpdate } from "../src/flows/appupdate.js";
import { isAdmin, wantsHold } from "../src/flows/automerge.js";
import { requestChange } from "../src/flows/change.js";
import { needsNewBuild, riskyFiles, touches, type PrFile } from "../src/flows/changerisk.js";
import type { Deps, Notifier } from "../src/flows/context.js";
import { isRevertRequest, revertLast } from "../src/flows/revert.js";
import type { ReviewResult } from "../src/integrations/codex.js";
import { configureGitIdentity } from "../src/integrations/github.js";
import { Store } from "../src/store.js";
import { exec } from "../src/util/exec.js";
import { SerialQueue } from "../src/util/serial.js";

const f = (filename: string, patch?: string, changes = 3): PrFile => ({ filename, changes, patch });

describe("바뀐 파일로 위험 판단", () => {
  it("DB 구조·로그인·약관·배포 설정은 멈춘다", () => {
    for (const x of [
      f("backend/migrations/022_x.sql", "+ALTER TABLE a"),
      f("mobile/src/app/login.tsx", "+x"),
      f("mobile/src/screens/LoginScreen.tsx", "+x"),
      f("backend/src/apple.mjs", "+x"),
      f("backend/legal.json", "+x"),
      f("web/app/privacy/page.tsx", "+x"),
      f(".github/workflows/a.yml", "+x"),
      f("backend/src/app.mjs", "+  await q('DELETE FROM photos')"),
      f("backend/src/app.mjs", "-  if (!session) return"),
      f("backend/src/app.mjs", undefined, 900),
      { ...f("backend/src/x.mjs", "+x"), previous: "backend/src/auth.mjs" },
    ]) expect(riskyFiles([x]), x.filename).toHaveLength(1);
  });
  it("화면·문구·문서·시험·그림은 넘긴다. 바뀌지 않은 앞뒤 줄은 보지 않는다", () => {
    expect(
      riskyFiles([
        f("mobile/src/app/index.tsx", "+const token = 1"),
        f("backend/src/app.mjs", " const session = 1\n+const title = '안녕'"),
        f("backend/test/auth.test.mjs", "+x"),
        f("docs/plans/issue-1-login.md", "+로그인"),
        f("web/public/apple-icon.png", undefined),
        f("backend/package-lock.json", undefined),
      ]),
    ).toEqual([]);
  });
  it("앱 코드·새 빌드가 필요한 변경", () => {
    expect(touches([f("mobile/README.md")], "mobile")).toBe(false);
    expect(touches([f("mobile/src/a.ts")], "mobile")).toBe(true);
    expect(needsNewBuild([f("mobile/app.json")])).toBe(true);
    expect(needsNewBuild([f("mobile/src/a.ts")])).toBe(false);
  });
});

describe("말 알아듣기", () => {
  it("되돌려줘", () => {
    for (const t of ["되돌려줘", "방금 거 되돌려줘", "방금 머지한 거 되돌려줘", "롤백해줘", "마지막 배포를 롤백해 주세요", "이 PR 되돌려줘"]) expect(isRevertRequest(t), t).toBe(true);
    for (const t of ["버튼 색 되돌려줘", "되돌리기 버튼 만들어줘", "되돌리지 마", "어제 화면으로 되돌려줘"]) expect(isRevertRequest(t), t).toBe(false);
  });
  it("관리자가 직접 보고 머지하겠다는 말", () => {
    for (const t of ["PR만 올려줘", "고치고 머지는 하지 마", "배포 전에 보여줘", "배포는 내가 할게"]) expect(wantsHold(t), t).toBe(true);
    for (const t of ["버튼 색 바꿔줘", "고치고 배포까지 해줘"]) expect(wantsHold(t), t).toBe(false);
  });
  it("관리자 목록이 비어 있으면 아무도 관리자가 아니다", () => {
    expect(isAdmin({ config: { SLACK_ALLOWED_USERS: [] as string[] } as Config }, "U1")).toBe(false);
  });
});

/** 진짜 git 으로 도는 원격 + 가짜 GitHub·Slack */
async function world() {
  const root = await mkdtemp(join(tmpdir(), "pipeline-auto-"));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const git = (cwd: string, ...a: string[]) => exec("git", a, { cwd }).then((r) => r.stdout.trim());
  await exec("git", ["init", "--bare", "-b", "main", remote]);
  await exec("git", ["init", "-b", "main", seed]);
  await configureGitIdentity(seed);
  await mkdir(join(seed, "backend"), { recursive: true });
  await writeFile(join(seed, "backend/package.json"), JSON.stringify({ name: "b", version: "1.0.0", scripts: { check: "test ! -f broken" } }));
  await writeFile(join(seed, "backend/a.mjs"), "export const a = 1;\n");
  await git(seed, "add", "-A");
  await git(seed, "commit", "-m", "init");
  await git(seed, "remote", "add", "origin", remote);
  await git(seed, "push", "origin", "main");

  const prs: Array<{ number: number; head: string; state: string; sha?: string; expected?: string }> = [];
  let n = 0;
  const clone = async (_r: string, dir: string, branch?: string) => {
    await exec("git", ["clone", "--quiet", ...(branch ? ["--branch", branch] : []), remote, dir]);
    await configureGitIdentity(dir);
  };
  const github = {
    owner: "me",
    clone,
    push: async (dir: string, b: string) => void (await git(dir, "push", "-u", "origin", b)),
    headSha: (dir: string) => git(dir, "rev-parse", "HEAD"),
    ensureLabel: async () => undefined,
    commentIssue: async () => undefined,
    commitsAhead: async () => 0,
    createIssue: async () => ++n,
    openPr: async (_r: string, head: string) => (prs.push({ number: ++n, head, state: "open" }), n),
    getPr: async (_r: string, num: number) => {
      const p = prs.find((x) => x.number === num)!;
      return { state: p.state === "open" ? "open" : "closed", merged: p.state === "merged", mergeSha: p.sha ?? null, headSha: "h" };
    },
    prFiles: async (_r: string, num: number): Promise<PrFile[]> => {
      const p = prs.find((x) => x.number === num)!;
      const range = p.sha ? `${p.sha}^..${p.sha}` : `main...${p.head}`;
      const names = (await git(remote, "diff", "--name-only", range)).split("\n").filter(Boolean);
      return Promise.all(names.map(async (filename) => ({ filename, changes: 1, patch: (await git(remote, "diff", range, "--", filename)).split("@@").slice(2).join("@@") })));
    },
    mergePr: async (_r: string, num: number, sha?: string) => {
      const p = prs.find((x) => x.number === num)!;
      p.expected = sha;
      const dir = await mkdtemp(join(root, "merge-"));
      await clone("", dir);
      await git(dir, "merge", "--squash", `origin/${p.head}`);
      await git(dir, "commit", "-m", `PR ${num}`);
      await git(dir, "push", "origin", "main");
      p.state = "merged";
      return (p.sha = await git(dir, "rev-parse", "HEAD"));
    },
  };
  const posts: string[] = [];
  const notifier = {
    post: async (_c: string, t: string) => (posts.push(t), `ts-${posts.length}`),
    update: async (_c: string, _ts: string, t: string) => void posts.push(t),
  } as unknown as Notifier;
  const verdicts: ReviewResult[] = [];
  let edits: Record<string, string> = { "backend/a.mjs": "export const a = 2;\n" };
  let onReview: (cwd: string) => Promise<void> = async () => undefined;
  const store = new Store(":memory:");
  const deps = {
    config: { WORKSPACE_DIR: join(root, "ws"), REVIEW_MAX_ROUNDS: 0, CODEX_BIN: "codex", AUTO_MERGE: true, SLACK_ALLOWED_USERS: ["ADMIN"] } as unknown as Config,
    store,
    github,
    notifier,
    reviewerNotifier: { post: async () => "r", update: async () => undefined } as unknown as Notifier,
    queue: new SerialQueue(),
    runAgent: async (o: { cwd: string }) => {
      for (const [p, text] of Object.entries(edits)) {
        await mkdir(dirname(join(o.cwd, p)), { recursive: true });
        await writeFile(join(o.cwd, p), text);
      }
      return { ok: true, summary: "요약", costUsd: 0, turns: 1 };
    },
    runReview: async (o: { cwd: string }) => {
      await onReview(o.cwd);
      return verdicts.shift() ?? { verdict: "approve", summary: "좋아요", findings: [] };
    },
  } as unknown as Deps;
  const rec = store.createApp({ slug: "demo", name: "Demo", idea: "i", repo: "me/demo", created_by: "U1" });
  store.updateApp(rec.id, { slack_channel_id: "C1", status: "ready" });
  const app = store.getApp(rec.id)!;
  return {
    deps, store, app, posts, prs, verdicts, remote, git,
    edit: (e: Record<string, string>) => void (edits = e),
    onReview: (fn: typeof onReview) => void (onReview = fn),
    ask: async (userId: string, request = "숫자 바꿔줘", threadTs = "T1") => {
      await requestChange(deps, app, { threadTs, userId, request });
      while (deps.queue.pending("demo")) await deps.queue.run("demo", async () => undefined);
      return store.getLatestChangeByThread(app.id, threadTs)!;
    },
    main: (p: string) => git(remote, "show", `main:${p}`),
  };
}

describe("자동 머지", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => {
    w = await world();
  });

  it("관리자 요청 + 리뷰·검사 통과: 리뷰한 커밋을 머지하고 '사람 차례' 안내는 없다", async () => {
    const c = await w.ask("ADMIN");
    expect(c.status).toBe("merged");
    expect(c.merge_sha).toBe(w.prs[0].sha);
    expect(w.prs[0].expected).toBe(w.store.listReviews(c.id)[0].head_sha);
    expect(w.posts.join("\n")).toContain("자동으로 머지했어요");
    expect(w.posts.join("\n")).not.toContain("사람 차례");
    expect(await w.main("backend/a.mjs")).toContain("a = 2");
  });

  it("관리자가 아니거나, 중간에 보탰거나, 머지하지 말라고 했거나, 꺼져 있으면 버튼을 기다린다", async () => {
    expect((await w.ask("U9")).status).toBe("preview");
    expect((await w.ask("ADMIN", "이어서 고쳐줘")).status).toBe("preview");
    expect((await w.ask("ADMIN", "PR만 올려줘", "T2")).status).toBe("preview");
    (w.deps.config as { AUTO_MERGE: boolean }).AUTO_MERGE = false;
    expect((await w.ask("ADMIN", "바꿔줘", "T3")).status).toBe("preview");
    expect(w.posts.join("\n")).not.toContain("자동으로 머지하지 않은 이유");
    expect(w.posts.at(-1)).toContain("사람 차례");
  });

  it("DB 를 건드리면 멈추고 이유를 말한다", async () => {
    w.edit({ "backend/migrations/002_x.sql": "ALTER TABLE a ADD b int;\n" });
    expect((await w.ask("ADMIN")).status).toBe("preview");
    expect(w.posts.at(-1)).toContain("자동으로 머지하지 않은 이유: 확인이 필요한 변경이에요: DB 구조 (`backend/migrations/002_x.sql`)");
  });

  it("검사가 실패하거나 리뷰 뒤에 커밋이 더 올라오면 머지하지 않는다", async () => {
    w.edit({ "backend/broken": "x" });
    expect((await w.ask("ADMIN")).status).toBe("preview");
    expect(w.posts.at(-1)).toContain("`npm run check` 가 실패했어요");

    w.edit({ "backend/a.mjs": "export const a = 3;\n" });
    w.onReview(async (cwd) => {
      const branch = await w.git(cwd, "branch", "--show-current");
      const d = await mkdtemp(join(tmpdir(), "push-"));
      await exec("git", ["clone", "--quiet", "--branch", branch, w.remote, d]);
      await configureGitIdentity(d);
      await w.git(d, "commit", "--allow-empty", "-m", "몰래");
      await w.git(d, "push", "origin", branch);
    });
    expect((await w.ask("ADMIN", "또 바꿔줘", "T2")).status).toBe("preview");
    expect(w.posts.at(-1)).toContain("새 커밋이 올라왔어요");
  });

  it("리비 지적이 남으면 머지하지 않는다", async () => {
    w.verdicts.push({ verdict: "changes_requested", summary: "문제", findings: [{ severity: "must", file: "a", line: 1, issue: "x", suggestion: "y" }] });
    expect((await w.ask("ADMIN")).status).toBe("preview");
  });

  it("되돌려줘: 코드는 되돌리고 마이그레이션과 계획 문서는 남긴다. 다시 부르면 되돌린 것을 되돌린다", async () => {
    (w.deps.config as { AUTO_MERGE: boolean }).AUTO_MERGE = false;
    w.edit({ "backend/a.mjs": "export const a = 2;\n", "backend/migrations/002_x.sql": "SELECT 1;\n" });
    const c = await w.ask("ADMIN");
    const { approveChange } = await import("../src/flows/change.js");
    await approveChange(w.deps, c.id, "ADMIN");
    (w.deps.config as { AUTO_MERGE: boolean }).AUTO_MERGE = true;

    await revertLast(w.deps, w.app, { threadTs: "T9", inThread: false, userId: "ADMIN" });
    expect(w.posts.join("\n")).toContain("DB 변경은 되돌아가지 않아요");
    expect(await w.main("backend/a.mjs")).toContain("a = 1");
    expect(await w.main("backend/migrations/002_x.sql")).toBe("SELECT 1;");
    expect(await w.git(w.remote, "ls-tree", "-r", "--name-only", "main", "docs/plans")).toMatch(/issue-1-.*\n.*revert-pr-2/);
    expect(w.store.getChange(c.id)!.reverted).toBe(1);

    await revertLast(w.deps, w.app, { threadTs: "T9", inThread: true, userId: "ADMIN" });
    expect(await w.main("backend/a.mjs")).toContain("a = 2");
  });

  it("되돌릴 것이 없거나 뒤에 같은 곳이 바뀌었으면 그대로 둔다", async () => {
    await revertLast(w.deps, w.app, { threadTs: "T9", inThread: true, userId: "ADMIN" });
    expect(w.posts.at(-1)).toContain("되돌릴 머지가 없어요");
    const first = await w.ask("ADMIN");
    w.edit({ "backend/a.mjs": "export const a = 7;\n" });
    await w.ask("ADMIN", "또", "T2");
    await revertLast(w.deps, w.app, { threadTs: "T1", inThread: true, userId: "ADMIN" });
    expect(w.posts.at(-1)).toContain("자동으로 되돌리지 못했어요");
    expect(await w.main("backend/a.mjs")).toContain("a = 7");
    expect(w.store.getChange(first.id)!.reverted).toBe(0);
  });
});

describe("머지 뒤 앱 업데이트", () => {
  async function setup(o: { yaml: string; versionState: string; files?: PrFile[] }) {
    const dir = await mkdtemp(join(tmpdir(), "asc-"));
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    await writeFile(join(dir, "AuthKey_K.p8"), privateKey.export({ type: "pkcs8", format: "pem" }) as string);
    const state = { version: o.versionState };
    const dispatch = vi.fn(async () => ({}));
    const b64 = (s: string) => ({ data: { content: Buffer.from(s).toString("base64") } });
    const octokit = {
      repos: {
        getContent: async ({ path }: { path: string }) => {
          if (path === "mobile/eas.json") return b64(JSON.stringify({ submit: { production: { ios: { ascAppId: "77" } } } }));
          if (path.endsWith("eas-update.yml")) return b64(o.yaml);
          throw new Error("404");
        },
      },
      actions: {
        listWorkflowRuns: async ({ status }: { status?: string }) => ({ data: { workflow_runs: status ? [] : [{ id: 1, html_url: "u", created_at: new Date(Date.now() + 1000).toISOString() }] } }),
        createWorkflowDispatch: dispatch,
        getWorkflowRun: async () => new Promise(() => undefined),
      },
    };
    const store = new Store(":memory:");
    const rec = store.createApp({ slug: "demo", name: "Demo", idea: "i", repo: "me/demo", created_by: "U1" });
    store.updateApp(rec.id, { slack_channel_id: "C1" });
    const c = store.createChange({ app_id: rec.id, slack_thread_ts: "T1", requested_by: "ADMIN", request: "x", branch: "b" });
    store.updateChange(c.id, { pr_number: 5, status: "merged" });
    const posts: string[] = [];
    const deps = {
      store,
      config: { ASC_KEYS: ["K:I"], ASC_KEY_DIR: dir },
      github: { octokit, prFiles: async () => o.files ?? [f("mobile/src/a.ts", "+x")] },
      notifier: { post: async (_c: string, t: string) => (posts.push(t), "ts"), update: async () => undefined },
      fetch: async (url: string) => {
        const data = url.includes("appStoreVersions") ? [{ type: "v", id: "V1", attributes: { versionString: "1.0.0", appVersionState: state.version } }] : url.includes("reviewSubmissions") ? [] : { type: "apps", id: "77" };
        return new Response(JSON.stringify({ data }));
      },
    } as unknown as Deps;
    const go = (backendOk = true) => appAfterMerge(deps, store.getApp(rec.id)!, store.getChange(c.id)!, { userId: "ADMIN", backendOk });
    return { deps, store, posts, dispatch, state, go, appId: rec.id };
  }
  const BUTTON = "on:\n  workflow_dispatch:\n";

  it("심사 중이면 미루고 지켜보다가, 끝나면 보낸다", async () => {
    const s = await setup({ yaml: BUTTON, versionState: "IN_REVIEW" });
    await s.go();
    expect(s.posts.at(-1)).toContain("앱 업데이트는 미뤘어요");
    expect(s.dispatch).not.toHaveBeenCalled();
    expect(s.store.listWatchedStoreReviews()).toHaveLength(1);
    await flushPendingUpdate(s.deps, s.appId);
    expect(s.dispatch).not.toHaveBeenCalled();
    s.state.version = "READY_FOR_DISTRIBUTION";
    void flushPendingUpdate(s.deps, s.appId);
    await vi.waitFor(() => expect(s.dispatch).toHaveBeenCalledTimes(1));
    expect(s.store.getApp(s.appId)!.update_pending).toBeNull();
  });

  it("심사 중이 아니면 바로 보낸다. 서버가 안 바뀌었거나 심사 상태를 모르면 보내지 않는다", async () => {
    const ok = await setup({ yaml: BUTTON, versionState: "READY_FOR_DISTRIBUTION" });
    await ok.go();
    await vi.waitFor(() => expect(ok.dispatch).toHaveBeenCalledTimes(1));

    const server = await setup({ yaml: BUTTON, versionState: "READY_FOR_DISTRIBUTION", files: [f("mobile/src/a.ts"), f("backend/src/a.mjs")] });
    await server.go(false);
    expect(server.posts.at(-1)).toContain("서버가 새 버전으로 바뀌지 않아서");
    expect(server.dispatch).not.toHaveBeenCalled();

    const unknown = await setup({ yaml: BUTTON, versionState: "x" });
    (unknown.deps.config as { ASC_KEYS: string[] }).ASC_KEYS = [];
    await unknown.go();
    expect(unknown.posts.join("\n")).toContain("확인하지 못해 앱 업데이트를 자동으로 보내지 않았어요");
    expect(unknown.dispatch).not.toHaveBeenCalled();
  });

  it("머지하면 스스로 도는 레포에서는 또 보내지 않는다", async () => {
    const s = await setup({ yaml: "on:\n  push:\n    branches: [main]\nx: ${{ github.event_name == 'push' && 'android' || 'all' }}\n", versionState: "IN_REVIEW" });
    await s.go();
    expect(s.posts).toEqual([expect.stringContaining("안드로이드만")]);
    expect(s.dispatch).not.toHaveBeenCalled();
  });
});

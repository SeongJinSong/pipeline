import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { approveChange, isDeployRequest, offerDeploy, rejectChange, requestChange } from "../src/flows/change.js";
import type { Deps, Notifier } from "../src/flows/context.js";
import { configureGitIdentity } from "../src/integrations/github.js";
import { findTossProject } from "../src/integrations/appsintoss.js";
import { Store } from "../src/store.js";
import { exec } from "../src/util/exec.js";
import { SerialQueue } from "../src/util/serial.js";

/** 로컬 bare 레포를 원격처럼 쓰는 가짜 GitHub */
function fakeGitHub(remote: string) {
  const prs: Array<{ number: number; head: string; state: string; body?: string; headSha?: string }> = [];
  const issues: Array<{ number: number; title: string; body: string; state: string; comments: string[]; labels: string[] }> = [];
  const labels: string[] = [];
  const board: Array<{ number: number; status?: string }> = [];
  return {
    prs,
    issues,
    board,
    labels,
    failIssues: false,
    async ensureLabel(_repo: string, name: string) {
      if (!labels.includes(name)) labels.push(name);
    },
    async createIssue(this: { failIssues: boolean }, _repo: string, title: string, body: string, issueLabels: string[] = []) {
      if (this.failIssues) throw Object.assign(new Error("Resource not accessible by personal access token"), { status: 403 });
      // 이슈와 PR 은 번호를 공유한다 (GitHub 과 같게)
      const number = issues.length + prs.length + 1;
      issues.push({ number, title, body, state: "open", comments: [], labels: issueLabels });
      return number;
    },
    async commentIssue(_repo: string, n: number, body: string) {
      issues.find((i) => i.number === n)!.comments.push(body);
    },
    async closeIssue(_repo: string, n: number, reason: string) {
      issues.find((i) => i.number === n)!.state = `closed:${reason}`;
    },
    async addToProject(_projectId: string, _repo: string, number: number, status?: string) {
      board.push({ number, status });
    },
    owner: "me",
    authedUrl: () => remote,
    async clone(_repo: string, dir: string, branch?: string) {
      await exec("git", ["clone", ...(branch ? ["--branch", branch] : []), remote, dir]);
      await configureGitIdentity(dir);
    },
    async push(dir: string, branch: string) {
      await exec("git", ["push", "-u", "origin", branch], { cwd: dir });
    },
    async openPr(_repo: string, head: string, _title: string, body: string) {
      const number = issues.length + prs.length + 1;
      prs.push({ number, head, state: "open", body });
      return number;
    },
    async mergePr(_repo: string, n: number) {
      prs.find((p) => p.number === n)!.state = "merged";
      return "merged-sha";
    },
    async closePr() {},
    async getPr(_repo: string, n: number) {
      const p = prs.find((x) => x.number === n)!;
      const headSha = p.headSha ?? (await exec("git", ["rev-parse", p.head], { cwd: remote })).stdout.trim();
      return { state: p.state === "open" ? "open" : "closed", merged: p.state === "merged", mergeSha: "merged-sha", headSha };
    },
    async commitsAhead(_repo: string, base: string, head: string) {
      const r = await exec("git", ["rev-list", "--count", `${base}..${head}`], { cwd: remote }).catch(() => undefined);
      return r ? Number(r.stdout.trim()) : 0;
    },
    async headSha(dir: string) {
      return (await exec("git", ["rev-parse", "HEAD"], { cwd: dir })).stdout.trim();
    },
  };
}

function fakeNotifier() {
  const posts: Array<{ channel: string; text: string; threadTs?: string; blocks?: unknown[] }> = [];
  let n = 0;
  const notifier: Notifier = {
    async post(channel, text, opts = {}) {
      posts.push({ channel, text, ...opts });
      return `ts-${++n}`;
    },
    async update(channel, ts, text, blocks) {
      posts.push({ channel, text: `[update ${ts}] ${text}`, blocks });
    },
    async createChannel() {
      return "C-NEW";
    },
    async invite() {},
    async archiveChannel() {},
  };
  return { notifier, posts };
}

describe("요구사항 → PR → 승인 흐름", () => {
  let remote: string;
  let deps: Deps;
  let gh: ReturnType<typeof fakeGitHub>;
  let posts: ReturnType<typeof fakeNotifier>["posts"];
  let agentCalls: Array<{ cwd: string; prompt: string }>;

  beforeEach(async () => {
    const root = await mkdtemp(join(tmpdir(), "pipeline-test-"));
    remote = join(root, "remote.git");
    const seed = join(root, "seed");
    await exec("git", ["init", "--bare", "-b", "main", remote]);
    await exec("git", ["init", "-b", "main", seed]);
    await configureGitIdentity(seed);
    await writeFile(join(seed, "README.md"), "# app\n");
    await exec("git", ["add", "-A"], { cwd: seed });
    await exec("git", ["commit", "-m", "init"], { cwd: seed });
    await exec("git", ["remote", "add", "origin", remote], { cwd: seed });
    await exec("git", ["push", "origin", "main"], { cwd: seed });

    gh = fakeGitHub(remote);
    const n = fakeNotifier();
    posts = n.posts;
    agentCalls = [];
    deps = {
      config: {
        WORKSPACE_DIR: join(root, "ws"),
        CLAUDE_MODEL: "test-model",
        AGENT_MAX_BUDGET_USD: 1,
      } as Config,
      store: new Store(":memory:"),
      claude: {} as never,
      github: gh as never,
      vercel: {
        waitForCommit: async () => ({ url: "https://preview.example", state: "READY" }),
        publicEnv: async (_id: string, target: string) => ({ NEXT_PUBLIC_API_URL: `https://api.${target}` }),
      } as never,
      notifier: n.notifier,
      queue: new SerialQueue(),
      runAgent: async (opts) => {
        agentCalls.push({ cwd: opts.cwd, prompt: opts.prompt });
        const file = join(opts.cwd, "README.md");
        await writeFile(file, (await readFile(file, "utf8")) + `\n- ${agentCalls.length}\n`);
        opts.onProgress?.("✏️ README.md");
        return { ok: true, summary: `변경 ${agentCalls.length}`, costUsd: 0.5, turns: 3 };
      },
    };
  });

  it("새 요청은 PR을 열고, 같은 스레드 추가 요청은 같은 브랜치에 커밋, 승인하면 머지", async () => {
    const app = deps.store.createApp({ slug: "demo", name: "Demo", idea: "i", repo: "me/demo", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C1", vercel_project_id: "prj", status: "ready" });
    const ready = deps.store.getApp(app.id)!;

    await requestChange(deps, ready, { threadTs: "T1", userId: "U1", request: "Add hero section" });
    let change = deps.store.getOpenChangeByThread(app.id, "T1")!;
    expect(change.status).toBe("preview");
    expect(change.pr_number).toBe(2); // #1 은 요청 이슈
    expect(change.preview_url).toBe("https://preview.example");
    expect(change.branch).toBe("pipeline/1-add-hero-section");

    await requestChange(deps, ready, { threadTs: "T1", userId: "U1", request: "버튼 색 바꿔줘" });
    change = deps.store.getChange(change.id)!;
    expect(gh.prs).toHaveLength(1); // 새 PR 없이 이어서
    expect(change.cost_usd).toBeCloseTo(1.0);
    expect(agentCalls[1].prompt).toContain("Add hero section");
    const log = await exec("git", ["log", "--oneline", change.branch], { cwd: remote });
    expect(log.stdout.trim().split("\n")).toHaveLength(3);

    const lastBlocks = posts.filter((p) => p.blocks?.length).at(-1)!.blocks as Array<{ type: string }>;
    expect(lastBlocks.some((b) => b.type === "actions")).toBe(true);

    await approveChange(deps, change.id, "U2");
    expect(deps.store.getChange(change.id)!.status).toBe("merged");
    expect(gh.prs[0].state).toBe("merged");
    expect(posts.at(-1)!.text).toContain("프로덕션 배포 완료");

    // 두 번 눌러도 다시 머지하지 않는다
    await approveChange(deps, change.id, "U2");
    expect(posts.at(-1)!.text).toBe("이미 처리된 요청이에요.");
  });

  it("연결한 비-Vercel 레포: 프리뷰 없이 버튼, 배포는 머지로 끝, 머지 실패면 그대로 유지", async () => {
    const app = deps.store.createApp({ slug: "mh", name: "mujuhoney", idea: "i", repo: "me/mh", created_by: "U1", connected: true });
    deps.store.updateApp(app.id, { slack_channel_id: "C9", status: "ready" });
    const ready = deps.store.getApp(app.id)!;
    await requestChange(deps, ready, { threadTs: "T9", userId: "U3", request: "배너 문구 바꿔줘" });
    const change = deps.store.getOpenChangeByThread(app.id, "T9")!;
    expect(change.status).toBe("preview");
    expect(agentCalls[0].prompt).toContain("CLAUDE.md");
    expect(JSON.stringify(posts.at(-1)!.blocks)).toContain("머지하면 자동 배포");

    const realMerge = gh.mergePr;
    gh.mergePr = async () => {
      throw Object.assign(new Error("Pull Request is not mergeable"), { name: "HttpError", status: 405 });
    };
    await approveChange(deps, change.id, "U4");
    expect(deps.store.getChange(change.id)!.status).toBe("preview");
    expect(posts.at(-1)!.text).toContain("머지하지 못했어요");

    gh.mergePr = realMerge;
    const buttons = [{ type: "section", text: { type: "mrkdwn", text: "PR" } }, { type: "actions", elements: [] }];
    await approveChange(deps, change.id, "U4", { ts: "btn-1", blocks: buttons });
    expect(deps.store.getChange(change.id)!.status).toBe("merged");
    expect(posts.at(-1)!.text).toContain("자동 배포");
    // 결과 글에 누가·어느 PR 인지 남고, 누른 버튼은 걷힌다
    expect(posts.at(-1)!.text).toContain("<@U4>");
    expect(posts.at(-1)!.text).toMatch(/PR #\d+/);
    const settled = posts.find((p) => p.text.startsWith("[update btn-1]"))!;
    expect(JSON.stringify(settled.blocks)).not.toContain('"actions"');
    expect(JSON.stringify(settled.blocks)).toContain("배포(머지)했어요");
  });

  it("앱인토스 미니앱: PR마다 테스트 번들, 승인하면 main 번들을 올리고 출시는 콘솔에서 하라고 알린다", async () => {
    // 기본 브랜치에 미니앱 설정을 넣는다
    const seed = join(deps.config.WORKSPACE_DIR, "..", "seed");
    await writeFile(join(seed, "package.json"), "{}");
    await writeFile(join(seed, "apps-in-toss.config.ts"), "export default {}");
    await exec("git", ["add", "-A"], { cwd: seed });
    await exec("git", ["commit", "-m", "toss"], { cwd: seed });
    await exec("git", ["push", "origin", "main"], { cwd: seed });

    const uploads: Array<{ dir: string; memo: string; env?: Record<string, string> }> = [];
    deps.config.APPS_IN_TOSS_PR_UPLOADS = true;
    deps.toss = {
      enabled: true,
      findProject: (dir) => findTossProject(dir),
      async buildAndUpload(dir, memo, env) {
        uploads.push({ dir, memo, env });
        return { appName: "toss-demo", deploymentId: `d-${uploads.length}`, scheme: `intoss-private://toss-demo?_deploymentId=d-${uploads.length}` };
      },
    };
    const app = deps.store.createApp({ slug: "toss-demo", name: "T", idea: "i", repo: "me/t", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C7", vercel_project_id: "prj" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T7", userId: "U1", request: "홈 화면 만들어줘" });
    expect(uploads[0].memo).toMatch(/^PR #2 홈 화면 만들어줘/);
    expect(uploads[0].env).toEqual({ NEXT_PUBLIC_API_URL: "https://api.preview" });
    expect(posts.at(-1)!.text).toContain("intoss-private://toss-demo?_deploymentId=d-1");
    expect(posts.at(-1)!.threadTs).toBe("T7");

    const change = deps.store.getOpenChangeByThread(app.id, "T7")!;
    await approveChange(deps, change.id, "U2");
    expect(uploads[1].memo).toMatch(/^main merged-/);
    expect(uploads[1].env).toEqual({ NEXT_PUBLIC_API_URL: "https://api.production" });
    expect(posts.at(-1)!.text).toContain("아직 사용자에게는 안 나갔어요");

  });

  it("앱인토스 키가 없으면 업로드 없이 안내만, 미니앱이 아니면 아무 말도 안 한다", async () => {
    const uploads: string[] = [];
    deps.toss = {
      enabled: false,
      findProject: (dir) => findTossProject(dir),
      async buildAndUpload(dir) {
        uploads.push(dir);
        throw new Error("호출되면 안 됨");
      },
    };
    const app = deps.store.createApp({ slug: "plain", name: "P", idea: "i", repo: "me/p", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C8", vercel_project_id: "prj" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T8", userId: "U1", request: "글자 키워줘" });
    expect(posts.some((p) => p.text.includes("앱인토스"))).toBe(false);

    const seed = join(deps.config.WORKSPACE_DIR, "..", "seed");
    await writeFile(join(seed, "package.json"), "{}");
    await writeFile(join(seed, "apps-in-toss.config.ts"), "export default {}");
    await exec("git", ["add", "-A"], { cwd: seed });
    await exec("git", ["commit", "-m", "toss"], { cwd: seed });
    await exec("git", ["push", "origin", "main"], { cwd: seed });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T10", userId: "U1", request: "버튼 추가" });
    expect(posts.at(-1)!.text).toContain("APPS_IN_TOSS_API_KEY");
    expect(uploads).toHaveLength(0);
  });

  it("에이전트가 아무것도 안 바꾸면 PR을 만들지 않는다", async () => {
    deps.runAgent = async () => ({ ok: true, summary: "이미 돼 있어요", costUsd: 0.1, turns: 1 });
    const app = deps.store.createApp({ slug: "d2", name: "D2", idea: "i", repo: "me/d2", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C2" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T9", userId: "U1", request: "noop" });
    expect(gh.prs).toHaveLength(0);
    expect(posts.at(-1)!.text).toContain("코드 변경 없이");
  });

  it("에이전트에게 Slack·이슈 읽기 도구를 이번 스레드 범위로 주고, 끝나면 회수한다", async () => {
    const granted: unknown[] = [];
    let revoked = 0;
    let seen: { prompt: string; mcpServers?: unknown } | undefined;
    deps.agentTools = {
      grant: async (scope) => {
        granted.push(scope);
        return {
          servers: { pipeline: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer s" } } },
          id: "g1",
          revoke: () => void revoked++,
        };
      },
    };
    deps.runAgent = async (opts) => {
      seen = opts;
      return { ok: true, summary: "읽기만 했어요", costUsd: 0, turns: 1 };
    };
    const app = deps.store.createApp({ slug: "d3", name: "D3", idea: "i", repo: "me/d3", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C3" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T3", userId: "U1", request: "위의 조사 내용 반영해줘" });
    expect(granted).toEqual([{ repo: "me/d3", channel: "C3", threadTs: "T3" }]);
    expect(revoked).toBe(1);
    expect(seen?.mcpServers).toHaveProperty("pipeline");
    expect(seen?.prompt).toContain("Slack 채널 C3 의 스레드 ts=T3");
    expect(seen?.prompt).toContain("github_read_issue");
  });

  it("요청마다 이슈 → 계획 문서 → PR(Closes) → 보드, 이어서 요청하면 같은 문서·이슈에 덧붙이고 닫으면 이슈도 닫는다", async () => {
    const app = deps.store.createApp({ slug: "tr", name: "Tr", idea: "i", repo: "me/tr", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C5", project_id: "PVT_1", project_url: "https://github.com/users/me/projects/1" });
    const ready = deps.store.getApp(app.id)!;

    await requestChange(deps, ready, { threadTs: "T5", userId: "U1", request: "로그인 페이지 추가" });
    let change = deps.store.getOpenChangeByThread(app.id, "T5")!;
    expect(change.issue_number).toBe(1);
    expect(gh.issues[0].title).toBe("로그인 페이지 추가");
    // "로그인" 은 🔴: 라벨을 먼저 만들고 이슈·PR·계획 문서·Slack 에 위험도를 남긴다
    expect(gh.labels).toEqual(["slack-request", "risk:red"]);
    expect(gh.issues[0].labels).toEqual(["slack-request", "risk:red"]);
    expect(gh.issues[0].body).toContain("risk:red");
    expect(gh.prs[0].body).toContain("🔴");
    expect(posts.some((p) => p.text.includes("🔴"))).toBe(true);
    expect(change.pr_number).toBe(2);
    const plan = `docs/plans/issue-1-${change.branch.replace(/^pipeline\/\d+-/, "")}.md`;
    expect(gh.prs[0].body).toContain("Closes #1");
    expect(gh.prs[0].body).toContain(plan);
    expect(agentCalls[0].prompt).toContain(plan);
    expect(gh.board).toEqual([
      { number: 1, status: "In Progress" },
      { number: 2, status: "In Progress" },
    ]);
    const doc1 = (await exec("git", ["show", `${change.branch}:${plan}`], { cwd: remote })).stdout;
    expect(doc1).toContain("- Issue: #1");
    expect(doc1).toContain("- 위험도: 🔴");
    expect(doc1).toContain("## 범위와 결정");
    const msg = (await exec("git", ["log", "-1", "--format=%B", change.branch], { cwd: remote })).stdout;
    expect(msg).toContain("Refs #1");

    await requestChange(deps, ready, { threadTs: "T5", userId: "U2", request: "비밀번호 찾기도" });
    change = deps.store.getChange(change.id)!;
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].comments[0]).toContain("비밀번호 찾기도");
    const doc2 = (await exec("git", ["show", `${change.branch}:${plan}`], { cwd: remote })).stdout;
    expect(doc2).toContain("추가 요청 — 비밀번호 찾기도");
    expect(doc2).not.toContain("> 로그인 페이지 추가"); // 원문은 Issue에, 문서에는 요약만
    expect(doc2).toContain("에이전트 작업 결과");
    expect(doc2).toContain("  > 변경 2");

    await rejectChange(deps, change.id, "U1");
    expect(gh.issues[0].state).toBe("closed:not_planned");
  });

  it("이슈를 만들 권한이 없어도 계획 문서와 PR은 만든다", async () => {
    gh.failIssues = true;
    const app = deps.store.createApp({ slug: "ni", name: "Ni", idea: "i", repo: "me/ni", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C6" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T6", userId: "U1", request: "Add footer" });
    const change = deps.store.getOpenChangeByThread(app.id, "T6")!;
    expect(change.issue_number).toBeNull();
    expect(change.status).toBe("preview");
    expect(gh.prs[0].body).toContain(`docs/plans/change-${change.id}-add-footer.md`);
    expect(gh.prs[0].body).not.toContain("Closes");
    expect(gh.board).toHaveLength(0); // 보드 없는 앱
  });

  /** GitHub 화면에서 squash 머지한 것처럼: main 에 브랜치 내용을 한 커밋으로 올리고, PR 은 merged 로 */
  async function mergeOnGitHub(prNumber: number) {
    const pr = gh.prs.find((p) => p.number === prNumber)!;
    const tmp = join(deps.config.WORKSPACE_DIR, "..", `gh-merge-${prNumber}`);
    await exec("git", ["clone", remote, tmp]);
    await configureGitIdentity(tmp);
    pr.headSha = (await exec("git", ["rev-parse", `origin/${pr.head}`], { cwd: tmp })).stdout.trim();
    await exec("git", ["merge", "--squash", `origin/${pr.head}`], { cwd: tmp });
    await exec("git", ["commit", "-m", `squash #${prNumber}`], { cwd: tmp });
    await exec("git", ["push", "origin", "main"], { cwd: tmp });
    pr.state = "merged";
    return tmp;
  }

  it("GitHub 에서 직접 머지된 PR: 다음 요청은 새 PR 로, 머지 뒤 옛 브랜치에 올라간 커밋도 옮긴다", async () => {
    const app = deps.store.createApp({ slug: "pg", name: "Pogni", idea: "i", repo: "me/pg", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C1", vercel_project_id: "prj" });
    const ready = deps.store.getApp(app.id)!;
    await requestChange(deps, ready, { threadTs: "T1", userId: "U1", request: "무료 제한 꺼줘" });
    const first = deps.store.getOpenChangeByThread(app.id, "T1")!;
    const tmp = await mergeOnGitHub(first.pr_number!);
    // 예전 봇처럼 머지 뒤에도 같은 브랜치에 커밋이 올라간 상태
    await exec("git", ["checkout", "-b", first.branch, `origin/${first.branch}`], { cwd: tmp });
    await writeFile(join(tmp, "late.txt"), "자정 수정\n");
    await exec("git", ["add", "-A"], { cwd: tmp });
    await exec("git", ["commit", "-m", "late fix"], { cwd: tmp });
    await exec("git", ["push", "origin", first.branch], { cwd: tmp });

    await requestChange(deps, ready, { threadTs: "T1", userId: "U2", request: "제목 포그니로" });
    expect(deps.store.getChange(first.id)!.status).toBe("merged");
    expect(posts.some((p) => p.text.includes("GitHub 에서 직접 머지돼 있었어요"))).toBe(true);
    expect(posts.some((p) => p.text.includes("main 에 없던 수정 1개를 새 PR 로 옮겼어요"))).toBe(true);
    expect(gh.prs).toHaveLength(2);
    const next = deps.store.getOpenChangeByThread(app.id, "T1")!;
    expect(next.id).not.toBe(first.id);
    expect(next.pr_number).toBe(gh.prs[1].number);
    expect(next.branch).not.toBe(first.branch);
    expect(agentCalls[1].prompt).toContain(`이전 PR #${first.pr_number} 은 이미 main 에 머지`);
    // 새 브랜치 = main(squash 포함) + 옮긴 커밋 + 이번 수정
    const files = (await exec("git", ["ls-tree", "--name-only", next.branch], { cwd: remote })).stdout;
    expect(files).toContain("late.txt");
    const ahead = (await exec("git", ["rev-list", "--count", `main..${next.branch}`], { cwd: remote })).stdout.trim();
    expect(Number(ahead)).toBeGreaterThanOrEqual(2);
  });

  it("이미 GitHub 에서 머지된 PR 의 [배포]: 실패 대신 배포 마무리 + main 에 없는 커밋 안내", async () => {
    const app = deps.store.createApp({ slug: "pg2", name: "P2", idea: "i", repo: "me/pg2", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C2", vercel_project_id: "prj" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T2", userId: "U1", request: "a" });
    const change = deps.store.getOpenChangeByThread(app.id, "T2")!;
    const tmp = await mergeOnGitHub(change.pr_number!);
    await exec("git", ["checkout", "-b", change.branch, `origin/${change.branch}`], { cwd: tmp });
    await writeFile(join(tmp, "late.txt"), "x\n");
    await exec("git", ["add", "-A"], { cwd: tmp });
    await exec("git", ["commit", "-m", "late"], { cwd: tmp });
    await exec("git", ["push", "origin", change.branch], { cwd: tmp });
    gh.mergePr = async () => {
      throw Object.assign(new Error("Pull Request is not mergeable"), { status: 405 });
    };
    await approveChange(deps, change.id, "U2");
    expect(deps.store.getChange(change.id)!.status).toBe("merged");
    expect(posts.some((p) => p.text.includes("이미 머지돼 있었어요"))).toBe(true);
    expect(posts.some((p) => p.text.includes("머지하지 못했어요"))).toBe(false);
    expect(posts.at(-1)!.text).toContain("수정 1개는 main 에 없어서");
  });

  it("'배포해줘' 는 코드 수정 대신 [배포] 버튼을 다시 띄운다", async () => {
    expect(isDeployRequest("배포해서 보고싶어")).toBe(true);
    expect(isDeployRequest("머지해줘")).toBe(true);
    expect(isDeployRequest("배포 전에 버튼 색 바꿔줘")).toBe(false);
    expect(isDeployRequest("제목을 포그니로 바꾸고 촬영 요령에 예시 그림 넣어줘, 그리고 배포까지 해줘 부탁해요 꼭이요")).toBe(false);

    const app = deps.store.createApp({ slug: "pg3", name: "P3", idea: "i", repo: "me/pg3", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C3", vercel_project_id: "prj" });
    const ready = deps.store.getApp(app.id)!;
    expect(await offerDeploy(deps, ready, "T3")).toBe(false); // 열린 PR 없음
    await requestChange(deps, ready, { threadTs: "T3", userId: "U1", request: "a" });
    const calls = agentCalls.length;
    expect(await offerDeploy(deps, ready, "T3")).toBe(true);
    expect(agentCalls).toHaveLength(calls);
    const last = posts.at(-1)!;
    expect(last.threadTs).toBe("T3");
    expect(JSON.stringify(last.blocks)).toContain("change_approve");
    expect(gh.prs[0].state).toBe("open"); // 말만으로 머지하지 않음

    // 머지된 뒤 "머지 되었어?" 는 새 작업을 시작하지 않고 상태만 답한다
    expect(isDeployRequest("머지 되었어?")).toBe(true);
    const change = deps.store.getOpenChangeByThread(app.id, "T3")!;
    await approveChange(deps, change.id, "U1");
    const before = agentCalls.length;
    expect(await offerDeploy(deps, ready, "T3")).toBe(true);
    expect(agentCalls).toHaveLength(before);
    expect(posts.at(-1)!.text).toMatch(/PR #\d+> 은 이미 main 에 머지됐어요/);

    // 그 사이 PR 없이 끝난 작업(코드 변경 없음)이 있어도 마지막 PR 상태로 답한다
    const junk = deps.store.createChange({ app_id: app.id, slack_thread_ts: "T3", requested_by: "U1", request: "머지 되었어?", branch: "x" });
    deps.store.updateChange(junk.id, { status: "failed" });
    const n = posts.length;
    expect(await offerDeploy(deps, ready, "T3")).toBe(true);
    expect(agentCalls).toHaveLength(before);
    expect(posts.slice(n).some((p) => /이미 main 에 머지됐어요/.test(p.text))).toBe(true);
  });

  it("에이전트가 찍은 화면은 작업이 끝나면 스레드에 올린다", async () => {
    const { ShotCollector } = await import("../src/integrations/browser.js");
    const shots = new ShotCollector();
    const uploads: Array<{ channel: string; threadTs: string; names: string[]; comment?: string }> = [];
    deps.shots = shots;
    deps.notifier.upload = async (channel, threadTs, files, comment) => {
      uploads.push({ channel, threadTs, names: files.map((f) => f.title), comment });
    };
    deps.agentTools = {
      grant: async () => ({ servers: {}, id: "g9", revoke: () => undefined }),
    };
    const inner = deps.runAgent;
    deps.runAgent = async (opts) => {
      shots.add("g9", { label: "mobile localhost:3123", data: Buffer.from([1]), mimetype: "image/jpeg" });
      return inner(opts);
    };
    const app = deps.store.createApp({ slug: "pg4", name: "P4", idea: "i", repo: "me/pg4", created_by: "U1" });
    deps.store.updateApp(app.id, { slack_channel_id: "C4", vercel_project_id: "prj" });
    await requestChange(deps, deps.store.getApp(app.id)!, { threadTs: "T4", userId: "U1", request: "머리말 줄바꿈 고쳐줘" });
    expect(uploads).toEqual([{ channel: "C4", threadTs: "T4", names: ["mobile localhost:3123"], comment: expect.stringContaining("찍은 화면 1장") }]);
    expect(shots.take("g9")).toEqual([]);
  });
});

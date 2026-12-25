import { beforeEach, describe, expect, it, vi } from "vitest";
import { addOpsLine, holdMark, isBundleRequest, offerBundle, parseHoldRequest, runBundle, setHold, stepsFor } from "../src/flows/bundle.js";
import type { PrFile } from "../src/flows/changerisk.js";
import type { Deps, Notifier } from "../src/flows/context.js";
import { isReviewSwapRequest } from "../src/flows/reviewswap.js";
import type { OpenPr } from "../src/integrations/github.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const h = vi.hoisted(() => ({ verify: vi.fn(), deploy: vi.fn(), review: vi.fn() }));
vi.mock("../src/flows/automerge.js", async (orig) => ({ ...(await orig<object>()), verify: h.verify }));
vi.mock("../src/flows/appbackend.js", async (orig) => ({ ...(await orig<object>()), deployEc2Backend: h.deploy }));
vi.mock("../src/flows/storereview.js", async (orig) => ({ ...(await orig<object>()), iosReviewState: h.review }));

const f = (filename: string, patch = "+x"): PrFile => ({ filename, changes: 1, patch });

describe("말 알아듣기", () => {
  it("묶어서 내기", () => {
    for (const t of ["지금까지 한 거 내줘", "오늘 한 거 다 배포해줘", "만든 거 전부 내보내줘", "PR 모아서 내줘", "출시 묶음", "지금까지 한 작업 출시하자"]) expect(isBundleRequest(t), t).toBe(true);
    for (const t of ["배포해줘", "운영 배포해줘", "내 정보 화면 만들어줘", "지금까지 한 거 내지 말고 기다려", "지금까지 한 거 어떻게 배포해?", "심사 제출해줘"]) expect(isBundleRequest(t), t).toBe(false);
  });
  it("보류", () => {
    expect(parseHoldRequest("145번은 보류해줘")).toEqual({ on: true, numbers: [145] });
    expect(parseHoldRequest("PR #12, 13번 보류 풀어줘")).toEqual({ on: false, numbers: [12, 13] });
    expect(parseHoldRequest("보류 풀어줘")).toEqual({ on: false, numbers: [] });
    expect(parseHoldRequest("이 PR은 보류해줘")).toEqual({ on: true, numbers: [] });
    for (const t of ["주문 보류 기능 만들어줘", "보류 버튼 색 바꿔줘", "145번 고쳐줘"]) expect(parseHoldRequest(t), t).toBeNull();
  });
  it("심사 빌드 바꾸기", () => {
    for (const t of ["심사 빌드 바꿔줘", "심사 중인 빌드 새 걸로 교체해줘"]) expect(isReviewSwapRequest(t), t).toBe(true);
    for (const t of ["심사 빌드 바꾸지 마", "심사 제출해줘", "빌드해줘"]) expect(isReviewSwapRequest(t), t).toBe(false);
  });
  it("제목 표시: 지금 머지하면 안 되는 것만 멈춘다", () => {
    for (const t of ["[보류] a", "[심사후 머지] a", "[심사 후 머지] a", "[배포 금지] a", "[WIP] a", "[머지 후 새 AAB 필요] [보류] a"]) expect(holdMark(t), t).toBeTruthy();
    for (const t of ["[머지 후 새 AAB 필요] a", "[포그니] a", "feat: 보류 기능", "a [보류]"]) expect(holdMark(t), t).toBeNull();
  });
});

describe("할 일 정하기", () => {
  const un = (...files: PrFile[]) => ({ commits: ["a"], files, capped: false });
  const linked = { backend_host: "ec2", deployed_sha: "d" };
  it("바뀐 곳만 내보낸다", () => {
    expect(stepsFor(linked, {}, [f("mobile/src/a.ts")])).toEqual({ server: "no", app: "update" });
    expect(stepsFor(linked, {}, [f("backend/src/a.mjs")])).toEqual({ server: "yes", app: "no" });
    expect(stepsFor(linked, { server: un(f("backend/a.mjs")), app: un(f("mobile/a.ts")) }, [])).toEqual({ server: "yes", app: "update" });
    expect(stepsFor(linked, {}, [f("docs/a.md")])).toEqual({ server: "no", app: "no" });
  });
  it("설정이 바뀌었으면, 또는 마지막 빌드 뒤에 바뀐 적이 있으면 새 빌드", () => {
    expect(stepsFor(linked, {}, [f("mobile/app.json")]).app).toBe("build");
    expect(stepsFor(linked, { build: un(f("mobile/package.json")) }, [f("mobile/src/a.ts")]).app).toBe("build");
    // 앱에서 나갈 것이 없으면 빌드하지 않는다
    expect(stepsFor(linked, { build: un(f("mobile/package.json")) }, [f("backend/a.mjs")]).app).toBe("no");
  });
  it("연결 안 된 서버와 기록이 없는 서버", () => {
    expect(stepsFor({ backend_host: null, deployed_sha: null }, {}, [f("backend/a.mjs")]).server).toBe("unlinked");
    expect(stepsFor({ backend_host: "ec2", deployed_sha: null }, {}, []).server).toBe("yes");
  });
});

it("운영 기록: 맨 위에 넣고 10개만, 다른 절은 그대로", () => {
  let doc = "# 운영\n\n## 남은 일\n- a\n";
  for (let i = 1; i <= 12; i++) doc = addOpsLine(doc, `- ${i}`);
  doc = addOpsLine(`${doc}\n## 조심할 것\n- b\n`, "- 13");
  expect(doc).toBe(`# 운영\n\n## 남은 일\n- a\n\n## 파피가 낸 기록\n\n${[13, 12, 11, 10, 9, 8, 7, 6, 5, 4].map((n) => `- ${n}`).join("\n")}\n\n## 조심할 것\n- b\n`);
});

type Fake = OpenPr & { files: PrFile[]; state: "open" | "closed"; merged?: boolean };

function world(workflows: Record<string, string> = { "eas-update.yml": "on:\n  workflow_dispatch:\n    inputs:\n      platform:\n        type: choice\n" }) {
  const log: string[] = [];
  const posts: Array<{ text: string; blocks?: unknown[] }> = [];
  const prs: Fake[] = [];
  const add = (number: number, title: string, files: PrFile[], over: Partial<Fake> = {}) => prs.push({ number, title, files, draft: false, headSha: `h${number}`, branch: `b${number}`, base: "main", fork: false, state: "open", ...over });
  const get = (n: number) => prs.find((p) => p.number === n)!;
  const github = {
    listOpenPrs: async () => prs.filter((p) => p.state === "open").map((p) => ({ ...p })),
    prFiles: async (_r: string, n: number) => get(n).files,
    getPr: async (_r: string, n: number) => ({ ...get(n), merged: Boolean(get(n).merged), mergeSha: null }),
    renamePr: async (_r: string, n: number, title: string) => void (get(n).title = title),
    changesSince: async () => ({ commits: [], files: [], capped: false }),
    mergePr: async (_r: string, n: number, sha: string) => {
      log.push(`merge ${n} ${sha}`);
      const p = prs.find((x) => x.number === n);
      if (p) Object.assign(p, { state: "closed", merged: true });
      return `m${n}`;
    },
    clone: async () => undefined,
    headSha: async () => "mainsha1",
    openPr: async () => 999,
    octokit: {
      git: { getRef: async () => ({ data: { object: { sha: "main" } } }), createRef: async () => undefined },
      repos: {
        getContent: async ({ path }: { path: string }) => {
          const text = path === "docs/ops.md" ? "# 운영\n" : workflows[path.replace(".github/workflows/", "")];
          if (text === undefined) throw Object.assign(new Error("404"), { status: 404 });
          return { data: { sha: "f", content: Buffer.from(text).toString("base64") } };
        },
        listCommits: async () => ({ data: [] }),
        createOrUpdateFileContents: async ({ content }: { content: string }) => (log.push(`ops ${Buffer.from(content, "base64").toString("utf8").split("KST: ")[1].trim()}`), { data: { commit: { sha: "c" } } }),
      },
      actions: {
        createWorkflowDispatch: async ({ workflow_id, inputs }: { workflow_id: string; inputs: object }) => void log.push(`dispatch ${workflow_id} ${JSON.stringify(inputs)}`),
        listWorkflowRuns: async ({ status, event }: { status?: string; event?: string }) => ({
          data: { workflow_runs: status ? [] : [{ id: 1, html_url: "run", created_at: new Date(Date.now() + 1000).toISOString(), status: "completed", conclusion: "success", event }] },
        }),
        getWorkflowRun: async () => ({ data: { status: "completed", conclusion: "success", html_url: "run" } }),
        listJobsForWorkflowRun: async () => ({ data: { jobs: [] } }),
      },
    },
  };
  const notifier = {
    post: async (_c: string, text: string, o: { blocks?: unknown[] } = {}) => (posts.push({ text, blocks: o.blocks }), `t${posts.length}`),
    update: async () => undefined,
  } as unknown as Notifier;
  const store = new Store(":memory:");
  const made = store.createApp({ slug: "a", name: "앱", idea: "i", repo: "me/a", created_by: "ADMIN" });
  store.updateApp(made.id, { slack_channel_id: "C", backend_host: "ec2", deployed_sha: "old" });
  const deps = { github, notifier, store, queue: new SerialQueue(), config: { WORKSPACE_DIR: "/tmp/bundle-test", SLACK_ALLOWED_USERS: ["ADMIN"] } } as unknown as Deps;
  const app = () => store.getApp(made.id)!;
  const card = () => JSON.stringify(posts.at(-1)!.blocks);
  const offer = async (admin = true) => (await offerBundle(deps, app(), "T", { admin }), card().match(/"value":"([^"]+)"/)?.[1]);
  const go = (id: string, user = "ADMIN") => runBundle(deps, id, user, { ts: "1", threadTs: "T" }, { sleep: async () => undefined });
  return { deps, store, app, prs, add, get, log, posts, card, offer, go };
}

const BUSY = { state: "busy", note: "버전 1.0.0 심사 대기 중" };

describe("묶어서 내기", () => {
  beforeEach(() => {
    h.verify.mockReset().mockResolvedValue(null);
    h.deploy.mockReset().mockResolvedValue("🖥 백엔드 배포 완료: x");
    h.review.mockReset().mockResolvedValue({ state: "clear" });
  });

  it("목록만으로는 아무것도 바뀌지 않는다. 뺀 이유와 ⚠️, 순서를 보여 준다", async () => {
    const w = world();
    w.add(1, "버튼 색", [f("mobile/src/a.ts")]);
    w.add(2, "표 추가", [f("backend/migrations/1.sql")]);
    w.add(3, "[심사후 머지] 큰 기능", [f("mobile/src/b.ts")]);
    w.add(4, "초안", [], { draft: true });
    w.add(5, "쌓은 PR", [], { base: "b1" });
    expect(await w.offer()).toBeTruthy();
    const c = w.card();
    expect(c).toContain("넣을 PR 2개");
    expect(c).toContain("⚠️ DB 구조");
    expect(c).toContain("[심사후 머지] 표시");
    expect(c).toContain("초안 PR");
    expect(c).toContain("서버를 한 번 배포");
    expect(w.log).toEqual([]);
    expect(h.deploy).not.toHaveBeenCalled();
  });

  it("관리자가 아니면 목록만 보고, 버튼 값을 알아도 못 누른다", async () => {
    const w = world();
    w.add(1, "a", [f("mobile/src/a.ts")]);
    expect(await w.offer(false)).toBeUndefined();
    const id = (await w.offer())!;
    await expect(w.go(id, "OTHER")).rejects.toThrow("관리자");
    expect(w.log).toEqual([]);
  });

  it("하나씩 머지하고 서버는 한 번, 심사 중이면 안드로이드에만 보내고 기록한다", async () => {
    h.review.mockResolvedValue(BUSY);
    const w = world();
    w.add(1, "a", [f("backend/a.mjs"), f("mobile/src/a.ts")]);
    w.add(2, "b", [f("backend/b.mjs")]);
    await w.go((await w.offer())!);
    expect(w.log.slice(0, 2)).toEqual(["merge 1 h1", "merge 2 h2"]);
    expect(h.deploy).toHaveBeenCalledTimes(1);
    expect(w.log[2]).toContain('"platform":"android"');
    expect(w.log[3]).toMatch(/^ops PR #1, #2 머지\. 서버 배포됨.*안드로이드.*iOS 는 심사 중이라 안 보냄/);
    expect(w.app().deployed_sha).toBe("mainsha1");
    // 파피가 만들지 않은 PR 도 되돌릴 수 있게 남는다
    expect(w.store.getLastMerged(w.app().id)?.pr_number).toBe(2);
  });

  it("심사 중이 아니면 iOS 에도 보낸다", async () => {
    const w = world();
    w.add(1, "a", [f("mobile/src/a.ts")]);
    await w.go((await w.offer())!);
    expect(w.log.find((l) => l.startsWith("dispatch"))).toContain('"platform":"all"');
    expect(h.deploy).not.toHaveBeenCalled();
  });

  it("검사 실패·새 커밋·그 사이 보류는 빼고 나머지를 계속한다", async () => {
    const w = world();
    for (const n of [1, 2, 3, 4]) w.add(n, `p${n}`, [f("backend/a.mjs")]);
    const id = (await w.offer())!;
    h.verify.mockImplementation(async (_d: unknown, _a: unknown, c: { branch: string }) => (c.branch === "b1" ? "main 과 충돌해요" : null));
    w.get(2).headSha = "new";
    await setHold(w.deps, w.app(), "T", { on: true, numbers: [3] });
    expect(w.get(3).title).toBe("[보류] p3");
    await w.go(id);
    expect(w.log.filter((l) => l.startsWith("merge")).slice(0, 1)).toEqual(["merge 4 h4"]);
    const last = w.posts.at(-1)!.text;
    for (const t of ["#1 은 뺐어요: main 과 충돌", "#2 은 뺐어요: 목록을 본 뒤 새 커밋", "#3 은 뺐어요: 목록을 본 뒤 [보류]"]) expect(last).toContain(t);
  });

  it("서버 배포가 실패하면 앱도 기록도 없이 멈춘다", async () => {
    h.deploy.mockResolvedValue("⚠️ 백엔드 배포 실패.");
    const w = world();
    w.add(1, "a", [f("backend/a.mjs"), f("mobile/src/a.ts")]);
    await w.go((await w.offer())!);
    expect(w.log).toEqual(["merge 1 h1"]);
    expect(w.posts.at(-1)!.text).toContain("여기서 멈췄어요");
    expect(w.app().deployed_sha).toBe("old");
  });

  it("같은 버튼은 한 번만", async () => {
    const w = world();
    w.add(1, "a", [f("docs/a.md")]);
    const id = (await w.offer())!;
    await w.go(id);
    await expect(w.go(id)).rejects.toThrow("만료");
  });

  it("안드로이드에만 보낼 수 없는 레포는 심사 중에 보내지 않고 미룬다", async () => {
    h.review.mockResolvedValue(BUSY);
    const w = world({ "eas-update.yml": "on:\n  workflow_dispatch:\n" });
    w.add(1, "a", [f("mobile/src/a.ts")]);
    await w.go((await w.offer())!);
    expect(w.log.some((l) => l.startsWith("dispatch"))).toBe(false);
    expect(w.app().update_pending).toBe("T");
  });

  it("머지하면 iOS 까지 바뀌는 레포는 심사 중에 앱 PR 을 뺀다", async () => {
    h.review.mockResolvedValue(BUSY);
    const w = world({ "app-update.yml": "on:\n  push:\n    branches: [main]\n" });
    w.add(1, "a", [f("mobile/src/a.ts")]);
    expect(await w.offer()).toBeUndefined();
    expect(w.card()).toContain("뺄 PR 1개");
  });

  it("머지로 안드로이드에만 나가는 레포는 심사 중에 따로 보내지 않는다", async () => {
    h.review.mockResolvedValue(BUSY);
    const w = world({ "app-update.yml": "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\nx: ${{ github.event_name == 'push' && 'android' || 'all' }}\n" });
    w.add(1, "a", [f("mobile/src/a.ts")]);
    await w.go((await w.offer())!);
    expect(w.log.some((l) => l.startsWith("dispatch"))).toBe(false);
    expect(w.log.at(-2)).toContain("안드로이드 앱 업데이트 보냄");
  });

  it("보류를 풀어도 다른 표시가 남아 있으면 알린다", async () => {
    const w = world();
    w.add(1, "[보류] [심사후 머지] a", []);
    await setHold(w.deps, w.app(), "T", { on: false, numbers: [] });
    expect(w.get(1).title).toBe("[심사후 머지] a");
    expect(w.posts.at(-1)!.text).toContain("[심사후 머지] 표시는 그대로");
  });
});

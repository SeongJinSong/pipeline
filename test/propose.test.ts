import { access, mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import type { Deps } from "../src/flows/context.js";
import { approveProposal, type ChangePlan, declineProposal, handleAppRequest, isDirectRequest, isGoAhead, isStop } from "../src/flows/propose.js";
import type { AgentRunOptions } from "../src/integrations/agent.js";
import { claudeCliArgs } from "../src/integrations/agent.js";
import { type AppRecord, Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const plan = (over: Partial<ChangePlan> = {}): ChangePlan => ({
  kind: "propose",
  reply: "",
  brief: "",
  current: "사진을 크게 볼 수만 있어요.",
  recommendation: "크게 보기 화면에 [저장] 버튼을 넣을게요.",
  notes: ["새 앱 빌드가 필요해요."],
  alternatives: ["여러 장 한 번에 저장: 작업이 더 커요."],
  mockups: [],
  ...over,
});

describe("개발 전 추천안 확인", () => {
  let deps: Deps;
  let app: AppRecord;
  let plans: Array<ChangePlan | Error>;
  let planCalls: AgentRunOptions[];
  let builds: AgentRunOptions[];
  let issues: string[];
  let posts: Array<{ ts: string; text: string; blocks?: unknown[] }>;
  let prState: string;

  const ask = (request: string, threadTs = "T1") => handleAppRequest(deps, app, { threadTs, userId: "U1", request });
  const card = () => posts.filter((p) => JSON.stringify(p.blocks ?? []).includes("proposal_go")).at(-1);

  beforeEach(async () => {
    const root = await mkdtemp(join(tmpdir(), "propose-"));
    plans = [];
    planCalls = [];
    builds = [];
    issues = [];
    posts = [];
    prState = "open";
    let n = 0;
    const store = new Store(":memory:");
    deps = {
      config: { WORKSPACE_DIR: root, CLAUDE_MODEL: "m", AGENT_MAX_BUDGET_USD: 1, CHANGE_CONFIRM: true } as Config,
      store,
      queue: new SerialQueue(),
      vercel: {},
      claude: {},
      notifier: {
        async post(_c: string, text: string, o: { blocks?: unknown[] } = {}) {
          const ts = `ts-${++n}`;
          posts.push({ ts, text, blocks: o.blocks });
          return ts;
        },
        async update(_c: string, ts: string, text: string, blocks?: unknown[]) {
          Object.assign(posts.find((p) => p.ts === ts)!, { text, blocks });
        },
      },
      github: {
        // 개발 단계의 git 은 change-flow.test.ts 가 본다. 여기서는 클론 → 에이전트 호출까지만
        async clone(_r: string, dir: string) {
          await mkdir(join(dir, ".git"), { recursive: true });
          const { exec } = await import("../src/util/exec.js");
          await exec("git", ["init", "-b", "main", dir]);
        },
        async ensureLabel() {},
        async createIssue(_r: string, _t: string, body: string) {
          issues.push(body);
          return issues.length;
        },
        async commentIssue() {},
        async getPr() {
          return { state: prState, merged: prState === "closed", headSha: "abc" };
        },
      },
      runAgent: async (o: AgentRunOptions) => {
        if (o.readOnly) {
          planCalls.push(o);
          const next = plans.shift()!;
          if (next instanceof Error) throw next;
          return { ok: true, summary: "", costUsd: 0, turns: 1, structured: next };
        }
        builds.push(o);
        return { ok: true, summary: "끝", costUsd: 0, turns: 1 };
      },
    } as unknown as Deps;
    const a = store.createApp({ slug: "demo", name: "Demo", idea: "i", repo: "me/demo", created_by: "U1" });
    store.updateApp(a.id, { slack_channel_id: "C1" });
    app = store.getApp(a.id)!;
  });

  it("새 기능은 추천안만 올리고, [이대로 개발]을 눌러야 확정한 방향으로 개발한다", async () => {
    plans = [plan()];
    await ask("앨범에 사진 다운로드 기능이 없어");
    expect(builds).toHaveLength(0);
    expect(issues).toHaveLength(0);
    expect(JSON.stringify(card()!.blocks)).toContain("크게 볼 수만");
    // 작업 폴더는 치운다
    await expect(access(planCalls[0].cwd)).rejects.toThrow();

    const p = deps.store.getOpenProposal(app.id, "T1")!;
    const pressed = card()!;
    await Promise.allSettled([approveProposal(deps, p.id, "U2"), approveProposal(deps, p.id, "U2")]);
    expect(builds).toHaveLength(1); // 두 번 눌러도 한 번
    expect(builds[0].prompt).toContain("앨범에 사진 다운로드 기능이 없어");
    expect(builds[0].prompt).toContain("[저장] 버튼을 넣을게요");
    expect(issues[0]).toContain("[저장] 버튼을 넣을게요");
    expect(JSON.stringify(pressed.blocks)).not.toContain("proposal_go");
    expect(JSON.stringify(pressed.blocks)).toContain("<@U2>");
    await expect(approveProposal(deps, p.id, "U2")).rejects.toThrow("이미 처리한");
  });

  it("답하면 추천안을 고치고, 옛 카드 버튼은 걷고, '진행해'로 개발한다", async () => {
    plans = [plan(), plan({ reply: "여러 장도 되게 바꿨어요.", recommendation: "여러 장을 골라 저장할게요." })];
    await ask("사진 다운로드가 없어");
    const old = card()!;
    await ask("여러 장도 되게 해줘");
    expect(builds).toHaveLength(0);
    expect(planCalls[1].prompt).toContain("사진 다운로드가 없어");
    expect(planCalls[1].prompt).toContain("여러 장도 되게 해줘");
    expect(JSON.stringify(old.blocks)).not.toContain("proposal_go");
    expect(JSON.stringify(card()!.blocks)).toContain("여러 장을 골라");
    await ask("좋아, 진행해줘!");
    expect(planCalls).toHaveLength(2);
    expect(builds[0].prompt).toContain("여러 장을 골라 저장할게요.");
    expect(builds[0].prompt).toContain("- 여러 장도 되게 해줘");
  });

  it("조사·글 요청이면 이슈·개발 없이 앱 정보만 넘겨 초안을 올린다", async () => {
    const prompts: string[] = [];
    deps.claude.generate = (async (_s: unknown, _sys: string, prompt: string) => {
      prompts.push(prompt);
      return { answer: "아는 분께 먼저 보내요. <!channel>", drafts: [{ title: "카톡", text: "써 봐 주세요 <3" }], sources: [{ title: "규정", url: "https://example.com/r" }, { title: "이상함", url: "javascript:x" }] };
    }) as never;
    plans = [plan({ kind: "write", brief: "뜨개 앱이에요.", current: "", recommendation: "" })];
    await ask("테스터 모집 글 써줘");
    await vi.waitFor(() => expect(posts.at(-1)!.text).toContain("써 봐 주세요 &lt;3"));
    expect(prompts[0]).toContain("뜨개 앱이에요.");
    const answer = posts.at(-2)!.text;
    expect(answer).not.toContain("<!channel>");
    expect(answer).toContain("<https://example.com/r|규정>");
    expect(answer).not.toContain("javascript");
    expect(builds).toHaveLength(0);
    expect(issues).toHaveLength(0);
  });

  it("조사가 실패하면 스레드에 알린다", async () => {
    deps.claude.generate = (async () => { throw new Error("시간 초과"); }) as never;
    plans = [plan({ kind: "write", brief: "뜨개 앱이에요." })];
    await ask("마케팅 조사해줘");
    await vi.waitFor(() => expect(posts.at(-1)!.text).toContain("시간 초과"));
  });

  describe("화면 시안", () => {
    const album = { title: "앨범 · 크게 보기", html: "<style>.b{color:red}</style><button class=b>저장</button>" };
    let uploads: Array<{ files: Array<{ title: string }>; posted: number }>;
    let rendered: string[];
    let renderFails: boolean;

    beforeEach(() => {
      uploads = [];
      rendered = [];
      renderFails = false;
      deps.renderHtml = async (html) => {
        if (renderFails) throw new Error("브라우저를 띄우지 못했어요");
        rendered.push(html);
        return { data: Buffer.from("jpg"), height: 800 };
      };
      deps.notifier.upload = async (_c, _t, files) => void uploads.push({ files, posted: posts.filter((p) => JSON.stringify(p.blocks ?? []).includes("proposal_go")).length });
    });

    it("버튼보다 먼저 올리고, 확정하면 개발 에이전트가 커밋되지 않는 파일로 받는다", async () => {
      plans = [plan({ mockups: [album] })];
      let seen = "";
      const run = deps.runAgent;
      deps.runAgent = async (o) => {
        if (!o.readOnly) seen = await readFile(join(o.cwd, ".git/mockups/1.html"), "utf8");
        return run(o);
      };
      await ask("앨범에 저장 버튼이 있으면 좋겠어");
      expect(uploads).toMatchObject([{ files: [{ title: "앨범 · 크게 보기" }], posted: 0 }]);
      expect(rendered[0]).toContain(album.html);
      expect(card()).toBeTruthy();
      await ask("진행해");
      expect(seen).toContain(album.html);
      expect(builds[0].prompt).toContain(".git/mockups/1.html: 앨범 · 크게 보기");
      expect(issues[0]).not.toContain("<button");
    });

    it("고칠 때 앞의 시안을 넘기고, 그대로인 시안은 다시 올리지 않는다", async () => {
      plans = [plan({ mockups: [album] }), plan({ reply: "네, 한 장씩이에요.", mockups: [album] }), plan({ mockups: [{ ...album, html: "<b>큰 버튼</b>" }] })];
      await ask("저장 버튼이 있으면 좋겠어");
      await ask("한 장씩 저장돼?");
      expect(planCalls[1].prompt).toContain(album.html);
      expect(uploads).toHaveLength(1);
      await ask("버튼을 더 크게");
      expect(uploads).toHaveLength(2);
    });

    it("그림을 못 만들어도 추천안과 버튼은 올라간다", async () => {
      renderFails = true;
      plans = [plan({ mockups: [album] })];
      await ask("저장 버튼이 있으면 좋겠어");
      expect(uploads).toHaveLength(0);
      expect(posts.some((p) => p.text.includes("시안 그림을 올리지 못했어요"))).toBe(true);
      expect(card()).toBeTruthy();
    });

    it("시안이 생기기 전에 저장한 추천안도 확정할 수 있다", async () => {
      plans = [plan()];
      await ask("저장 버튼이 있으면 좋겠어");
      const p = deps.store.getOpenProposal(app.id, "T1")!;
      const { mockups: _none, ...old } = JSON.parse(p.plan_json);
      deps.store.updateProposal(p.id, { plan_json: JSON.stringify(old) });
      await ask("진행해");
      expect(builds).toHaveLength(1);
      expect(builds[0].prompt).not.toContain("확정한 화면 시안");
    });
  });

  it("질문이면 이슈·개발 없이 답만 한다", async () => {
    plans = [plan({ kind: "answer", reply: "안드로이드는 테스터 12명이 필요해요.", current: "", recommendation: "" })];
    await ask("안드로이드 출시하려면 뭐가 남았어?");
    expect(posts.at(-1)!.text).toBe("<@U1> 안드로이드는 테스터 12명이 필요해요.");
    expect(builds).toHaveLength(0);
    expect(issues).toHaveLength(0);
    expect(deps.store.getOpenProposal(app.id, "T1")).toBeUndefined();
  });

  it("추천안을 두고 질문하면 답하고 추천안은 버튼과 함께 그대로 둔다", async () => {
    plans = [plan(), plan({ kind: "answer", reply: "한 장씩만 돼요.", current: "", recommendation: "" })];
    await ask("사진 다운로드가 없어");
    await ask("여러 장도 돼?");
    expect(posts.some((p) => p.text.includes("한 장씩만 돼요."))).toBe(true);
    expect(JSON.stringify(card()!.blocks)).toContain("[저장] 버튼을 넣을게요");
    await approveProposal(deps, deps.store.getOpenProposal(app.id, "T1")!.id, "U1");
    expect(builds).toHaveLength(1);
  });

  it("답이 비어 있으면 개발로 넘어가지 않고 알린다", async () => {
    plans = [plan({ kind: "answer", reply: " " })];
    await ask("이거 돼?");
    expect(posts.at(-1)!.text).toContain("확인하지 못했어요");
    expect(builds).toHaveLength(0);
  });

  it("말로 확정하며 조건을 덧붙이면 그 말도 개발에 넘긴다", async () => {
    plans = [plan(), plan({ kind: "go" })];
    await ask("사진 다운로드가 없어");
    await ask("그걸로 만들어줘. 버튼은 아래쪽에");
    expect(builds[0].prompt).toContain("[저장] 버튼을 넣을게요");
    expect(builds[0].prompt).toContain("버튼은 아래쪽에");
    expect(deps.store.getOpenProposal(app.id, "T1")).toBeUndefined();
  });

  it("버그처럼 분명한 요청과 '바로 해줘'는 확인 없이 개발한다", async () => {
    plans = [plan({ kind: "go", current: "", recommendation: "" })];
    await ask("저장 버튼 글자가 잘려", "A");
    expect(builds).toHaveLength(1);
    await ask("다크모드 바로 만들어줘", "B");
    expect(planCalls).toHaveLength(1);
    expect(builds).toHaveLength(2);
    expect(card()).toBeUndefined();
  });

  it("열린 PR 스레드는 바로 이어서, 머지된 PR 스레드의 새 기능은 다시 확인한다", async () => {
    const c = deps.store.createChange({ app_id: app.id, slack_thread_ts: "T1", requested_by: "U1", request: "r", branch: "b" });
    deps.store.updateChange(c.id, { status: "preview", pr_number: 5 });
    prState = "closed";
    plans = [plan()];
    await ask("이제 앨범 공유도 되면 좋겠어");
    expect(planCalls).toHaveLength(1);
    expect(card()).toBeDefined();
    prState = "open";
    const d = deps.store.createChange({ app_id: app.id, slack_thread_ts: "T2", requested_by: "U1", request: "r", branch: "b" });
    deps.store.updateChange(d.id, { status: "preview", pr_number: 6 });
    await ask("버튼 더 크게", "T2");
    expect(planCalls).toHaveLength(1);
  });

  it("그만두면 개발하지 않는다 (버튼·말)", async () => {
    plans = [plan(), plan()];
    await ask("기능 A", "A");
    await declineProposal(deps, deps.store.getOpenProposal(app.id, "A")!.id, "U1");
    await ask("기능 B", "B");
    await ask("그만둬", "B");
    expect(builds).toHaveLength(0);
    expect(deps.store.getOpenProposal(app.id, "B")).toBeUndefined();
  });

  it("현황 파악에 실패해도 확인 없이 개발하지 않고, 고치다 실패하면 앞의 추천안을 되살린다", async () => {
    plans = [new Error("CLI 죽음"), plan(), new Error("CLI 죽음")];
    await ask("기능 A");
    expect(builds).toHaveLength(0);
    expect(posts.at(-1)!.text).toContain("개발은 시작하지 않았어요");
    await ask("기능 A");
    await ask("조금 다르게");
    const p = deps.store.getOpenProposal(app.id, "T1")!;
    expect(p.status).toBe("open");
    expect(p.message_ts).toBe(card()!.ts);
    await approveProposal(deps, p.id, "U1");
    expect(builds).toHaveLength(1);
  });

  it("CHANGE_CONFIRM=false 면 예전처럼 바로 개발한다", async () => {
    deps.config.CHANGE_CONFIRM = false;
    await ask("새 기능");
    expect(planCalls).toHaveLength(0);
    expect(builds).toHaveLength(1);
  });
});

describe("추천안 말 알아듣기", () => {
  it("짧은 승낙만 바로 확정으로 본다", () => {
    for (const t of ["진행해", "네", "좋아요, 이대로 개발해줘", "ㄱㄱ", "그대로 해줘", "바로 해줘"]) expect(isGoAhead(t), t).toBe(true);
    for (const t of ["", "좋아 근데 여러 장도", "진행하지 마", "진행하면 얼마나 걸려?", "네?"]) expect(isGoAhead(t), t).toBe(false);
  });
  it("그만두기와 바로 하기", () => {
    for (const t of ["그만둬", "취소해줘", "하지마"]) expect(isStop(t), t).toBe(true);
    for (const t of ["취소 버튼도 넣어줘", "네"]) expect(isStop(t), t).toBe(false);
    for (const t of ["이거 바로 해줘", "바로 수정해 주세요", "묻지 말고 만들어줘"]) expect(isDirectRequest(t), t).toBe(true);
    for (const t of ["앨범에 바로가기 버튼 넣어줘", "저장이 바로 안 돼"]) expect(isDirectRequest(t), t).toBe(false);
  });
});

it("읽기 전용 실행에는 쓰기·셸 도구가 없다", () => {
  const args = claudeCliArgs({ prompt: "p", model: "m", readOnly: { system: "S", schema: { type: "object" } } });
  const after = (f: string) => args[args.indexOf(f) + 1];
  expect(after("--tools")).toBe("Read,Glob,Grep");
  expect(after("--allowedTools")).toBe("Read,Glob,Grep");
  expect(after("--permission-mode")).toBe("default");
  expect(after("--append-system-prompt")).toBe("S");
  expect(after("--json-schema")).toBe('{"type":"object"}');
});

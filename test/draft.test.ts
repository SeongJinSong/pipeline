import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { cancelDraft, draftHistory, draftSpec, reviseDraft, startDraft } from "../src/flows/draft.js";
import type { AppSpec, SpecTurn } from "../src/integrations/claude.js";
import { specMarkdown } from "../src/flows/launch.js";
import { specChanges } from "../src/flows/specdiff.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const base: AppSpec = {
  advice: {
    verdict: "hybrid" as const,
    summary: "핵심만 만들고 결제는 기존 서비스",
    alternatives: [{ name: "토스페이먼츠", what: "결제", price: "거래당 3.3%", url: "https://tosspayments.com" }],
    hard_parts: ["결제"],
  },
  name: "뜨개 카운터",
  slug: "knit-counter",
  one_liner: "단수 세기",
  target_users: "뜨개인",
  core_features: ["단수 카운트"],
  pages: [{ path: "/", purpose: "카운터" }],
  platform: "web",
  needs_backend: false,
  data_model: [],
  open_questions: ["로그인이 필요할까?"],
};

async function setup() {
  const store = new Store(await mkdtemp(join(tmpdir(), "draft-")));
  const posts: Array<{ channel: string; text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const seen: Array<{ history: SpecTurn[]; message: string }> = [];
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
  const claude = {
    async ideaToSpec() {
      return base;
    },
    async reviseSpec(_idea: string, spec: AppSpec, history: SpecTurn[], message: string) {
      seen.push({ history: [...history], message });
      if (message.endsWith("?")) return { reply: `답: ${message}`, spec };
      return {
        reply: `반영했어요: ${message}`,
        spec: { ...spec, core_features: [...spec.core_features, message], open_questions: [] },
      };
    },
  };
  const deps = { store, notifier, claude, queue: new SerialQueue() } as unknown as Deps;
  return { store, posts, seen, deps };
}

describe("PRD 스레드", () => {
  it("아이디어 → 스레드에 PRD 카드 (출시/접기 버튼)", async () => {
    const { posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "뜨개질 단수 세는 앱", userId: "U1", channel: "C1", rootTs: "100.1" });
    expect(d.status).toBe("drafting");
    expect(draftSpec(d).slug).toBe("knit-counter");
    expect(posts.every((p) => p.channel === "C1")).toBe(true);
    expect(posts[0].threadTs).toBe("100.1");
    const card = JSON.stringify(posts.at(-1)!.blocks);
    expect(card).toContain("draft_launch");
    expect(card).toContain("PRD v1");
    expect(card).toContain("핵심만 만들고 어려운 부분은 기존 서비스");
    expect(card).toContain("토스페이먼츠");
  });

  it("스레드 대화로 고치고, 이전 대화를 다음 수정에 넘긴다 (맥락 유지)", async () => {
    const { store, seen, posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "x", userId: "U1", channel: "C1", rootTs: "100.1" });
    await reviseDraft(deps, d.id, { userId: "U1", message: "목표 단수 알림 추가" });
    await reviseDraft(deps, d.id, { userId: "U2", message: "다크모드도" });
    expect(seen[0].history).toEqual([]);
    expect(seen[1].history.map((t) => t.text)).toEqual(["목표 단수 알림 추가", "반영했어요: 목표 단수 알림 추가"]);
    const fresh = store.getDraft(d.id)!;
    expect(draftSpec(fresh).core_features).toEqual(["단수 카운트", "목표 단수 알림 추가", "다크모드도"]);
    expect(draftHistory(fresh)).toHaveLength(4);
    expect(fresh.prd_version).toBe(3);
    // 맨 위 PRD 메시지(ts-1)를 v3 으로 바꿔 둔다
    const top = posts.filter((p) => p.text.startsWith("[update ts-1]")).at(-1)!;
    expect(JSON.stringify(top.blocks)).toContain("PRD v3");
  });

  it("고친 뒤엔 전체 PRD 대신 대화 답 + 바뀐 점만 올린다", async () => {
    const { posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "x", userId: "U1", channel: "C1", rootTs: "100.1" });
    await reviseDraft(deps, d.id, { userId: "U1", message: "목표 단수 알림 추가" });
    const reply = posts.find((p) => p.text.startsWith("[update ts-2]"))!;
    const json = JSON.stringify(reply.blocks);
    expect(json).toContain("반영했어요");
    expect(json).toContain("바뀐 점");
    expect(json).toContain("PRD v1 → v2");
    expect(json).toContain("➕ 기능: 목표 단수 알림 추가");
    expect(json).toContain("✅ 결정할 것: 로그인이 필요할까?");
    expect(json).toContain("draft_launch");
    // 전체 PRD(조언·페이지 목록)는 답에 다시 들어가지 않는다
    expect(json).not.toContain("토스페이먼츠");
    expect(json).not.toContain("*페이지*");
  });

  it("질문만 하고 스펙이 그대로면 답만 하고 버전도 그대로", async () => {
    const { store, posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "x", userId: "U1", channel: "C1", rootTs: "100.1" });
    const before = posts.length;
    await reviseDraft(deps, d.id, { userId: "U1", message: "로그인 꼭 필요해?" });
    const after = posts.slice(before);
    const reply = after.find((p) => p.text.startsWith("[update ts-2]"))!;
    expect(JSON.stringify(reply.blocks)).not.toContain("바뀐 점");
    expect(JSON.stringify(reply.blocks)).not.toContain("draft_launch");
    expect(after.some((p) => p.text.startsWith("[update ts-1]"))).toBe(false);
    expect(store.getDraft(d.id)!.prd_version).toBe(1);
  });

  it("옛 draft(맨 위 PRD 메시지를 모름)는 바뀐 PRD를 한 번 새로 올리고 기억한다", async () => {
    const { store, posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "x", userId: "U1", channel: "C1", rootTs: "100.1" });
    store.updateDraft(d.id, { prd_ts: null });
    await reviseDraft(deps, d.id, { userId: "U1", message: "알림" });
    const fresh = store.getDraft(d.id)!;
    expect(fresh.prd_ts).toBe(`ts-3`);
    expect(JSON.stringify(posts.at(-1)!.blocks)).toContain("PRD v2");
    expect(posts.at(-1)!.threadTs).toBe("100.1");
  });

  it("specChanges: 바뀐 필드만 줄로", () => {
    const next: AppSpec = {
      ...base,
      needs_backend: true,
      pages: [{ path: "/", purpose: "카운터와 알림" }, { path: "/settings", purpose: "설정" }],
      advice: { ...base.advice, verdict: "build" },
    };
    expect(specChanges(base, next)).toEqual([
      "✏️ 판단: 핵심만 만들고 나머지는 기존 서비스 → 직접 만들기",
      "✏️ 백엔드: 없음 → 필요",
      "✏️ 페이지: `/` 카운터 → `/` 카운터와 알림",
      "➕ 페이지: `/settings` 설정",
    ]);
    expect(specChanges(base, base)).toEqual([]);
  });

  it("접은 PRD는 더 고치지 않는다", async () => {
    const { seen, posts, deps } = await setup();
    const d = await startDraft(deps, { idea: "x", userId: "U1", channel: "C1", rootTs: "100.1" });
    await cancelDraft(deps, d.id, "U1");
    await reviseDraft(deps, d.id, { userId: "U1", message: "기능 추가" });
    expect(seen).toHaveLength(0);
    expect(posts.at(-1)!.text).toContain("접은 아이디어");
  });

  it("SPEC.md 에 PRD 대화 기록을 남긴다", () => {
    const md = specMarkdown(base, "아이디어", [
      { role: "user", text: "로그인 없이" },
      { role: "assistant", text: "로그인 뺐어요" },
    ]);
    expect(md).toContain("## PRD 대화 기록");
    expect(md).toContain("**사람**: 로그인 없이");
  });
});

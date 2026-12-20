import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import type { AppRecord } from "../src/store.js";
import { parsePreviewComment, watchAppPreview } from "../src/flows/apppreview.js";

const app = { id: 1, slug: "ohusai", repo: "me/ohusai", slack_channel_id: "C1" } as AppRecord;
const fast = { sleep: async () => {}, intervalMs: 1, findTries: 3, maxWaitMs: 50 };

function fake(opts: { workflow?: boolean; run?: boolean; conclusion?: string; comment?: string }) {
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const notifier = { async post(_c: string, text: string, o = {}) { posts.push({ text, ...o }); return "ts"; } } as unknown as Notifier;
  const octokit = {
    async paginate(fn: (a: unknown) => Promise<{ data: unknown[] }>, a: unknown) { return (await fn(a)).data; },
    repos: { async getContent() { if (opts.workflow === false) throw new Error("404"); return { data: {} }; } },
    issues: { async listComments() { return { data: opts.comment ? [{ body: "다른 댓글" }, { body: opts.comment }] : [] }; } },
    actions: {
      async listWorkflowRuns() { return { data: { workflow_runs: opts.run === false ? [] : [{ id: 5, html_url: "https://gh/run/5" }] } }; },
      async getWorkflowRun() { return { data: { status: "completed", conclusion: opts.conclusion ?? "success", html_url: "https://gh/run/5" } }; },
    },
  };
  return { deps: { notifier, github: { octokit } } as unknown as Deps, posts };
}

const COMMENT = "🚀 Expo preview is ready!\n<img src=\"https://qr.expo.dev/eas-update?slug=exp&projectId=abc&groupId=g1\" />\n[Show more](https://expo.dev/accounts/ohusai/projects/ohusai/updates/g1)";

describe("휴대폰 앱 PR 미리보기", () => {
  it("액션 댓글의 QR·링크를 뽑는다", () => {
    expect(parsePreviewComment(COMMENT)).toEqual({
      qr: "https://qr.expo.dev/eas-update?slug=exp&projectId=abc&groupId=g1",
      link: "https://expo.dev/accounts/ohusai/projects/ohusai/updates/g1",
      open: undefined,
    });
  });

  it("앱 레포 워크플로 댓글이면 폰에서 여는 링크를 올린다", async () => {
    const body = "<!-- app-preview -->\n📱 **폰 미리보기** (abc1234, 채널 `pr-21`)\n\nTestFlight 로 오후사이를 깐 iPhone 에서 열기: https://api-ohusai.earnandrich.co.kr/p/pr-21\n";
    expect(parsePreviewComment(body).open).toBe("https://api-ohusai.earnandrich.co.kr/p/pr-21");
    const { deps, posts } = fake({ comment: body });
    await watchAppPreview(deps, app, { prNumber: 21, sha: "abcdef123", threadTs: "T1" }, fast);
    expect(posts[0].text).toContain("<https://api-ohusai.earnandrich.co.kr/p/pr-21|여기를 눌러 열기>");
  });

  it("실행이 성공하면 QR 이미지와 링크를 스레드에 올린다", async () => {
    const { deps, posts } = fake({ comment: COMMENT });
    await watchAppPreview(deps, app, { prNumber: 21, sha: "abcdef123", threadTs: "T1" }, fast);
    expect(posts).toHaveLength(1);
    expect(posts[0].threadTs).toBe("T1");
    expect(posts[0].text).toContain("PR #21 폰 미리보기");
    expect(JSON.stringify(posts[0].blocks)).toContain("qr.expo.dev");
  });

  it("워크플로가 없거나 이 push 에 실행이 없으면 조용히, 실패면 알린다", async () => {
    const a = fake({ workflow: false });
    await watchAppPreview(a.deps, app, { prNumber: 21, sha: "s", threadTs: "T1" }, fast);
    expect(a.posts).toEqual([]);
    const b = fake({ run: false });
    await watchAppPreview(b.deps, app, { prNumber: 21, sha: "s", threadTs: "T1" }, fast);
    expect(b.posts).toEqual([]);
    const c = fake({ conclusion: "failure" });
    await watchAppPreview(c.deps, app, { prNumber: 21, sha: "s", threadTs: "T1" }, fast);
    expect(c.posts[0].text).toContain("만들지 못했어요");
  });
});

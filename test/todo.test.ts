import { beforeEach, describe, expect, it } from "vitest";
import type { Deps } from "../src/flows/context.js";
import { handleTodo, parseTodo, todosPrompt } from "../src/flows/todo.js";
import type { AppRecord } from "../src/store.js";

const app = { slug: "demo", name: "Demo", repo: "me/demo", slack_channel_id: "C1" } as AppRecord;

describe("나중에 할 일", () => {
  it("말 알아듣기", () => {
    expect(parseTodo("할 일: 안드로이드도 같은 사진 경험")).toEqual({ kind: "add", text: "안드로이드도 같은 사진 경험" });
    expect(parseTodo("todo에 넣어줘: 아이콘 바꾸기\n크기도")).toEqual({ kind: "add", text: "아이콘 바꾸기\n크기도" });
    expect(parseTodo("안드로이드 사진 경험 맞추기, todo 에 넣어줘")).toEqual({ kind: "add", text: "안드로이드 사진 경험 맞추기" });
    for (const t of ["할 일 보여줘", "할일 목록", "나중에 할 일 뭐 있어?", "todo"]) expect(parseTodo(t), t).toEqual({ kind: "list" });
    for (const t of ["할 일 12번 끝", "할일 #12 완료!", "todo 12 지워줘"]) expect(parseTodo(t), t).toEqual({ kind: "done", number: 12 });
  });

  it("앱의 할일 기능을 말하는 요청은 보통 요청으로 넘긴다", () => {
    for (const t of ["할일 추가 버튼이 안 눌려", "할일 완료 표시가 안 보여", "할일에 마감일 넣어줘", "할일 화면 보여줘 버튼 추가", "할일 목록이 안 떠", "남은 일 뭐야?", "할 일 12개 넘으면 접어줘"]) expect(parseTodo(t), t).toBeNull();
  });

  describe("저장·목록·끝", () => {
    let posts: string[];
    let open: Array<{ number: number; title: string; html_url: string; pull_request?: unknown }>;
    let closed: number[];
    let created: Array<{ title: string; labels: string[] }>;
    let deps: Deps;
    beforeEach(() => {
      posts = [];
      closed = [];
      created = [];
      open = [{ number: 12, title: "아이콘 바꾸기", html_url: "https://g/12" }, { number: 13, title: "PR", html_url: "https://g/13", pull_request: {} }];
      deps = {
        notifier: { post: async (_c: string, t: string) => (posts.push(t), "ts") },
        github: {
          octokit: { issues: { listForRepo: async () => ({ data: open }) } },
          ensureLabel: async () => undefined,
          createIssue: async (_r: string, title: string, _b: string, labels: string[]) => (created.push({ title, labels }), 14),
          closeIssue: async (_r: string, n: number) => void closed.push(n),
        },
      } as unknown as Deps;
    });
    const run = (text: string) => handleTodo(deps, app, { threadTs: "T1", userId: "U1", command: parseTodo(text)! });

    it("이슈로 저장하고, 목록에 있는 번호만 닫는다", async () => {
      await run("할 일: 푸시 문구 다듬기");
      expect(created).toEqual([{ title: "푸시 문구 다듬기", labels: ["todo"] }]);
      await run("할 일 보여줘");
      expect(posts.at(-1)).toContain("할 일 1개");
      await run("할 일 13번 끝");
      expect(closed).toEqual([]);
      await run("할 일 12번 끝");
      expect(closed).toEqual([12]);
    });

    it("답할 때 할 일을 함께 넘기고, 못 읽으면 비운다", async () => {
      expect(await todosPrompt(deps, app)).toContain("#12 아이콘 바꾸기");
      expect(await todosPrompt({ github: {} } as Deps, app)).toBe("");
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { blockLinks, githubTools, parseSlackLink, plainSlackText, SlackReader, slackTools } from "../src/integrations/agenttools.js";
import { allowedTools, claudeCliArgs } from "../src/integrations/agent.js";
import { AgentToolServer, type ToolDef } from "../src/integrations/toolserver.js";

describe("Slack 메시지 다듬기", () => {
  it("메시지 링크에서 채널·ts·스레드를 꺼낸다", () => {
    expect(parseSlackLink("https://mujuhoney.slack.com/archives/C0CM095BVPW/p1796030531179599")).toEqual({
      channel: "C0CM095BVPW",
      ts: "1796030531.179599",
      threadTs: undefined,
    });
    expect(
      parseSlackLink("https://x.slack.com/archives/C1/p1796030600000100?thread_ts=1796030531.179599&cid=C1")?.threadTs,
    ).toBe("1796030531.179599");
    expect(parseSlackLink("https://example.com")).toBeNull();
  });

  it("멘션·채널·링크 표기를 사람이 읽는 글로", () => {
    const names = new Map([["U1", "성진"]]);
    expect(plainSlackText("<@U1> <#C1|1_구천동벌꿀> <https://a.kr/x|목록> &amp; <https://b.kr>", names)).toBe(
      "@성진 #1_구천동벌꿀 목록 (https://a.kr/x) & https://b.kr",
    );
  });

  it("버튼에 숨은 링크를 꺼낸다", () => {
    const blocks = [
      { type: "section", text: { type: "mrkdwn", text: "후보 25건" } },
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "검토 목록 보기" }, url: "https://h.kr/list" }] },
    ];
    expect(blockLinks(blocks)).toEqual(["검토 목록 보기 → https://h.kr/list"]);
  });
});

function fakeSlack() {
  const calls: string[] = [];
  let joined = false;
  const thread = [
    { ts: "1.0", user: "U1", text: "<@U9> 이 링크 읽어줘", reply_count: 1, thread_ts: "1.0" },
    {
      ts: "1000000001.000001",
      thread_ts: "1.0",
      bot_id: "B1",
      bot_profile: { name: "알리미" },
      text: "농가 지원사업 후보 25건\n• 무주군 모범업소",
      blocks: [{ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "검토 목록 보기" }, url: "https://h.kr/list" }] }],
      attachments: [{ author_name: "알리미", text: "공유된 글", from_url: "https://x.slack.com/archives/C2/p1" }],
    },
  ];
  const slack = {
    users: { info: async ({ user }: { user: string }) => ({ user: { name: user, profile: { display_name: user === "U1" ? "성진" : "파피" } } }) },
    conversations: {
      replies: async ({ channel, ts }: { channel: string; ts: string }) => {
        calls.push(`replies ${channel} ${ts}`);
        if (channel === "C2" && !joined) throw new Error("An API error occurred: not_in_channel");
        return { messages: thread };
      },
      history: async ({ channel, limit }: { channel: string; limit: number }) => {
        calls.push(`history ${channel} ${limit}`);
        return { messages: [thread[1], thread[0]], has_more: true };
      },
      list: async () => ({ channels: [{ id: "C1", name: "1_구천동벌꿀", is_member: true, topic: { value: "벌꿀" } }] }),
      join: async ({ channel }: { channel: string }) => {
        calls.push(`join ${channel}`);
        joined = true;
        return {};
      },
    },
  };
  return { slack, calls };
}

describe("Slack 읽기 도구", () => {
  const scope = { repo: "me/app", channel: "C1", threadTs: "1.0" };
  const tool = (tools: ToolDef[], name: string) => tools.find((t) => t.name === name)!;

  it("인자 없이 부르면 이번 스레드를 읽고, 봇 글의 버튼 링크·공유 글까지 보여 준다", async () => {
    const { slack, calls } = fakeSlack();
    const tools = slackTools(new SlackReader(slack as never));
    const out = await tool(tools, "slack_read_thread").handler({}, scope);
    expect(calls).toEqual(["replies C1 1.0"]);
    expect(out).toContain("성진");
    expect(out).toContain("@파피 이 링크 읽어줘");
    expect(out).toContain("알리미 (앱)");
    expect(out).toContain("검토 목록 보기 → https://h.kr/list");
    expect(out).toContain("┃ 공유된 글");
  });

  it("링크는 그 스레드를 읽고 링크된 글에 표시, 봇이 없는 공개 채널은 들어가서 읽는다", async () => {
    const { slack, calls } = fakeSlack();
    const tools = slackTools(new SlackReader(slack as never));
    const out = await tool(tools, "slack_read_link").handler(
      { url: "https://x.slack.com/archives/C2/p1000000001000001?thread_ts=1.0&cid=C2" },
      scope,
    );
    expect(calls).toEqual(["replies C2 1.0", "join C2", "replies C2 1.0"]);
    expect(out).toContain("👉");
  });

  it("채널 이름으로 최근 글을 오래된 순으로 읽는다", async () => {
    const { slack, calls } = fakeSlack();
    const tools = slackTools(new SlackReader(slack as never));
    const out = (await tool(tools, "slack_read_channel").handler({ channel: "#1_구천동벌꿀", limit: 500 }, scope)) as string;
    expect(calls).toEqual(["history C1 200"]);
    expect(out.indexOf("이 링크 읽어줘")).toBeLessThan(out.indexOf("후보 25건"));
    expect(out).toContain("before_ts=1.0");
  });
});

describe("GitHub 이슈 읽기 도구", () => {
  it("이 작업 레포의 이슈만 본문·댓글까지 읽는다", async () => {
    const asked: unknown[] = [];
    const octokit = {
      issues: {
        get: async (p: unknown) => {
          asked.push(p);
          return { data: { title: "benefits 반영", state: "open", body: "본문", labels: [{ name: "risk:yellow" }], user: { login: "bot" }, created_at: "t" } };
        },
        listComments: async () => ({ data: [] }),
        listForRepo: async () => ({ data: [] }),
      },
      paginate: async () => [{ user: { login: "evan" }, created_at: "t2", body: "댓글" }],
    };
    const tools = githubTools(octokit as never);
    const out = await tools[0].handler({ number: 66, repo: "evil/other" }, { repo: "me/app" });
    expect(asked).toEqual([{ owner: "me", repo: "app", issue_number: 66 }]);
    expect(out).toContain("me/app#66 (이슈) [open] benefits 반영");
    expect(out).toContain("risk:yellow");
    expect(out).toContain("댓글");
  });
});

describe("도구 서버 (MCP over HTTP)", () => {
  let server: AgentToolServer | undefined;
  afterEach(async () => server?.close());

  it("작업마다 발급한 비밀값으로만 열리고, 범위를 도구에 넘기고, 회수하면 닫힌다", async () => {
    const echo: ToolDef = {
      name: "echo",
      description: "d",
      inputSchema: { type: "object", properties: {} },
      handler: async (a, scope) => `${scope.repo}:${String(a.x)}`,
    };
    const boom: ToolDef = { ...echo, name: "boom", handler: async () => Promise.reject(new Error("터짐")) };
    server = new AgentToolServer([echo, boom]);
    const grant = await server.grant({ repo: "me/app" });
    const { url, headers } = grant.servers.pipeline;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const rpc = (body: unknown, h: Record<string, string> = headers) =>
      fetch(url, { method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body) });

    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(["echo", "boom"]);
    const call = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { x: 7 } } })).json();
    expect(call.result.content[0].text).toBe("me/app:7");
    const failed = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "boom" } })).json();
    expect(failed.result).toMatchObject({ isError: true, content: [{ text: "실패: 터짐" }] });

    expect((await rpc({ jsonrpc: "2.0", id: 5, method: "tools/list" }, { Authorization: "Bearer wrong" })).status).toBe(401);
    grant.revoke();
    expect((await rpc({ jsonrpc: "2.0", id: 6, method: "tools/list" })).status).toBe(401);
  });

  it("claude CLI 에는 이 서버만 붙이고(--strict-mcp-config 유지) 그 도구를 허용한다", () => {
    const servers = { pipeline: { type: "http" as const, url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer s" } } };
    const args = claudeCliArgs({ prompt: "p", model: "m", mcpServers: servers });
    expect(args).toContain("--strict-mcp-config");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1])).toEqual({ mcpServers: servers });
    expect(args[args.indexOf("--allowedTools") + 1].split(",")).toContain("mcp__pipeline");
    expect(claudeCliArgs({ prompt: "p", model: "m" })).not.toContain("--mcp-config");
    expect(allowedTools()).not.toContain("mcp__pipeline");
  });
});

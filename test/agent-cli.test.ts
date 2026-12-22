import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentStreamCollector, claudeCliArgs, runCodingAgent } from "../src/integrations/agent.js";

describe("claude-cli 러너", () => {
  it("구독 로그인을 쓰도록 API 키를 자식 프로세스에서 지우고, stream-json 결과를 모은다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-cli-"));
    // 가짜 claude: 인자와 환경을 기록하고 파일을 하나 고친 뒤 stream-json 을 출력
    const bin = join(dir, "fake-claude.mjs");
    await writeFile(
      bin,
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync("seen.json", JSON.stringify({ args: process.argv.slice(2), key: process.env.ANTHROPIC_API_KEY ?? null }));
writeFileSync("hello.txt", "hi");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init" });
out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "hello.txt" } }] } });
out({ type: "result", subtype: "success", is_error: false, result: "hello.txt 를 만들었어요", total_cost_usd: 0.42, num_turns: 2 });
`,
    );
    await chmod(bin, 0o755);
    process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leak";
    const progress: string[] = [];
    const result = await runCodingAgent({
      cwd: dir,
      prompt: "make hello",
      model: "claude-opus-5-5",
      maxBudgetUsd: 1,
      runner: "claude-cli",
      claudeBin: bin,
      onProgress: (l) => progress.push(l),
    });
    delete process.env.ANTHROPIC_API_KEY;

    expect(result).toEqual({ ok: true, summary: "hello.txt 를 만들었어요", costUsd: 0.42, turns: 2 });
    expect(progress).toEqual(["✏️ hello.txt"]);
    const seen = JSON.parse(await readFile(join(dir, "seen.json"), "utf8"));
    expect(seen.key).toBeNull();
    expect(seen.args).toEqual(claudeCliArgs({ prompt: "make hello", model: "claude-opus-5-5" }));
    expect(seen.args).toContain("acceptEdits");
  });

  it("CLI 가 결과 없이 죽으면 실패로 보고한다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-cli-"));
    const bin = join(dir, "dead.mjs");
    await writeFile(bin, `#!/usr/bin/env node\nprocess.stderr.write("not logged in");\nprocess.exit(1);\n`);
    await chmod(bin, 0o755);
    const r = await runCodingAgent({ cwd: dir, prompt: "x", model: "m", maxBudgetUsd: 1, claudeBin: bin });
    expect(r.ok).toBe(false);
    expect(r.summary).toContain("not logged in");
  });

  it("claude 가 없으면 설치·로그인 안내와 함께 실패", async () => {
    await expect(
      runCodingAgent({ cwd: tmpdir(), prompt: "x", model: "m", maxBudgetUsd: 1, claudeBin: "/nonexistent/claude" }),
    ).rejects.toThrow("/login");
  });
});

it("에러 result 는 ok=false", () => {
  const c = new AgentStreamCollector();
  c.push({ type: "result", subtype: "error_max_turns", total_cost_usd: 1, num_turns: 150 });
  expect(c.finish()).toMatchObject({ ok: false, turns: 150 });
});

describe("큰 작업 병렬 처리 (docs/plans/0028)", () => {
  it("parallel=true 면 Task 를 허용하고 나누는 기준을 붙인다", () => {
    const args = claudeCliArgs({ prompt: "p", model: "m", parallel: true });
    const allowed = args[args.indexOf("--allowedTools") + 1].split(",");
    const denied = args[args.indexOf("--disallowedTools") + 1].split(",");
    const append = args[args.indexOf("--append-system-prompt") + 1];
    expect(allowed).toContain("Task");
    expect(denied).not.toContain("Task");
    expect(append).toContain("혼자 한다");
    expect(append).toContain("한 응답에서 Task 를 여러 번");
  });

  it("parallel=false 면 Task 를 막고 기준도 붙이지 않는다", () => {
    const args = claudeCliArgs({ prompt: "p", model: "m", parallel: false });
    expect(args[args.indexOf("--allowedTools") + 1].split(",")).not.toContain("Task");
    expect(args[args.indexOf("--disallowedTools") + 1].split(",")).toContain("Task");
    expect(args[args.indexOf("--append-system-prompt") + 1]).not.toContain("Task");
  });

  it("하위 에이전트에게 맡긴 일과 하위 에이전트의 도구 사용을 진행 상황에서 구분한다", () => {
    const lines: string[] = [];
    const c = new AgentStreamCollector((l) => lines.push(l));
    c.push({ type: "assistant", message: { content: [{ type: "tool_use", name: "Task", input: { description: "백엔드 API" } }] } });
    c.push({
      type: "assistant",
      parent_tool_use_id: "toolu_1",
      message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "server/api.ts" } }] },
    });
    expect(lines).toEqual(["🧩 나눠 맡김: 백엔드 API", "  ↳ ✏️ server/api.ts"]);
  });
});

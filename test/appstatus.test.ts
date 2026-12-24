import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { formatLogs, formatStats, groupErrors, isStatsRequest, parseLogRequest, showLogs, showStats, type Exec } from "../src/flows/appstatus.js";
import type { Deps, Notifier } from "../src/flows/context.js";
import type { AppRecord } from "../src/store.js";

const app = { slug: "ohusai", name: "오후사이", slack_channel_id: "C1" } as AppRecord;
function setup() {
  const posts: string[] = [];
  const notifier = { async post(_c: string, t: string) { posts.push(t); return "ts"; } } as unknown as Notifier;
  return { posts, deps: { notifier, config: { APPS_OPS_COMMAND: "sudo -n /x/ops" } } as unknown as Deps };
}
const ok = (stdout: string) => vi.fn<Exec>(async () => ({ code: 0, stdout, stderr: "" }));

describe("앱 상태 읽기", () => {
  it("말 알아듣기: 숫자·로그를 묻는 말만, 만들거나 고쳐 달라는 말은 보통 요청으로", () => {
    for (const t of ["가입자 몇 명이야?", "지금 회원 수 알려줘", "오늘 접속자는 몇 명이야", "이용 현황 보여줘", "사용자 통계", "DAU 얼마야"]) expect(isStatsRequest(t), t).toBe(true);
    for (const t of ["가입자 수 화면 만들어줘", "사용자 이름 바꿔줘", "회원가입이 안 돼", "회원 탈퇴 어떻게 해?", "이용약관 알려줘", "사용자 수정해줘"]) expect(isStatsRequest(t), t).toBe(false);
    expect(parseLogRequest("서버 로그 보여줘")).toBe(60);
    expect(parseLogRequest("3시간 에러 로그 봐줘")).toBe(180);
    expect(parseLogRequest("오늘 오류 로그")).toBe(1440);
    expect(parseLogRequest("99시간 서버 로그")).toBe(1440);
    expect(parseLogRequest("서버 상태 어때?")).toBe(60);
    for (const t of ["로그인 확인해줘", "서버 로그 남기게 해줘", "로그아웃 보여줘", "카카오 로그인 안 돼"]) expect(parseLogRequest(t), t).toBeNull();
  });

  it("집계: 가입자를 먼저, 모르는 줄은 버린다", () => {
    const out = formatStats("count photos 1200 3 4 50\ncount users 12 1 0 3\nactive usage_days 9 4 5 8\nERROR 이상한 줄 a@b.c\n")!;
    expect(out.split("\n")).toEqual([
      "• 가입자 *12* · 오늘 1, 어제 0, 최근 7일 3",
      "• 앱을 쓴 사람 · 오늘 4, 어제 5, 최근 7일 8",
      "• 사진 *1,200* · 오늘 3, 어제 4, 최근 7일 50",
    ]);
    expect(formatStats("")).toBeNull();
  });

  it("로그: 같은 오류를 묶고 상태를 보여 준다", () => {
    const log = [
      "ActiveState=active", "NRestarts=2", "MemoryCurrent=94371840", "Release=20261224-140900", "---",
      "2026-12-24T14:10:00+0900 node[1]: [req] GET /me 200",
      "2026-12-24T14:11:00+0900 node[1]: [push] send failed 11",
      "2026-12-24T14:12:00+0900 node[1]: [push] send failed 12",
    ].join("\n");
    expect(groupErrors(log.split("\n"))).toEqual([{ text: "[push] send failed 12", count: 2, last: "2026-12-24T14:12:00+0900" }]);
    const text = formatLogs(log, 60, "ohusai");
    expect(text).toContain("메모리 90MB");
    expect(text).toContain("자동 재시작 2번");
    expect(text).toContain("로그 3줄 중 오류로 보이는 줄 2개");
    expect(text).toContain("2번 (마지막 14:12)");
    expect(formatLogs("ActiveState=failed\n---\n", 60, "x")).toContain("❌ 서버 `app-x` 상태 failed");
  });

  it("허용된 명령만 부르고, 준비 전이면 방법을 알려 준다", async () => {
    const { deps, posts } = setup();
    const run = ok("count users 1 0 0 1\n");
    await showStats(deps, app, "T1", run);
    expect(run).toHaveBeenCalledWith("sudo", ["-n", "/x/ops", "stats", "ohusai"]);
    const logs = ok("ActiveState=active\n---\n");
    await showLogs(deps, app, "T1", 30, logs);
    expect(logs).toHaveBeenCalledWith("sudo", ["-n", "/x/ops", "logs", "ohusai", "30", "1500"]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await showStats(deps, app, "T1", async () => { throw new Error("sudo: a password is required"); });
    expect(posts.at(-1)).toContain("앱 상태 읽기");
    await showStats(deps, app, "T1", async () => { throw new Error("명령 실패 (1): sudo\n❌ 읽기 전용 DB 계정이 아직 없어요"); });
    expect(posts.at(-1)).toBe("⚠️ ❌ 읽기 전용 DB 계정이 아직 없어요");
  });

  it("스크립트가 비밀값과 개인정보를 가린다", () => {
    const secrets = [
      "kim@example.com", "eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl", "xoxb-123-abc", "Bearer abc.def", "postgres://u:pw@db/x", "/auth/callback?code=abcd1234&state=zz9",
      'token: "s3cr3t"', "01012345678", "010-1234-5678", "203.0.113.9", "6f9619ff-8b86-4d01-b42d-00cf4fc964ff", "a".repeat(40),
    ];
    const out = spawnSync("bash", ["deploy/app-ops.sh", "mask", "x"], { input: secrets.join("\n") + "\n[push] send failed 503\n", encoding: "utf8" }).stdout;
    for (const s of ["kim@", "eyJ", "xoxb-1", "abc.def", "u:pw", "abcd1234", "zz9", "s3cr3t", "12345678", "1234-5678", "203.0", "6f9619ff", "aaaa"]) expect(out, s).not.toContain(s);
    expect(out).toContain("[push] send failed 503");
  });
});

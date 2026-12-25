import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { parseCpu, cpuWindow, level } = require("../deploy/log-watch/usage.js");
const { sign, summarize, createChecker } = require("../deploy/log-watch/rds-watch.js");

describe("usage", () => {
  it("/proc/stat 에서 iowait 을 뺀 사용 시간을 읽는다", () => {
    expect(parseCpu("cpu  10 1 5 80 4 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\n")).toEqual({ busy: 16, total: 100 });
    expect(parseCpu("")).toBeNull();
  });

  it("창이 다 찬 뒤 평균을 내고, 재부팅하면 다시 모은다", () => {
    const push = cpuWindow(2);
    expect(push({ busy: 0, total: 0 })).toBeNull();
    expect(push({ busy: 100, total: 100 })).toBeNull();
    expect(push({ busy: 150, total: 200 })).toBe(75);
    expect(push({ busy: 150, total: 300 })).toBe(25);
    expect(push({ busy: 1, total: 10 })).toBeNull();
  });

  it("한 번만 알리고 충분히 내려와야 풀린다", () => {
    const l = level();
    const at = (v: number) => l(v >= 80, v < 70);
    expect([50, 80, 95, 75, 69, 50].map(at)).toEqual([null, "on", null, null, "off", null]);
  });
});

describe("rds-watch", () => {
  const cfg = { db: "mydb", cpuPct: 80, memMb: 80, minutes: 10 };

  async function run(reads: (object | Error)[]) {
    const out: string[] = [];
    let i = 0;
    const w = createChecker({
      cfg,
      slack: (t: string) => out.push(t),
      read: async () => {
        const r = reads[i++];
        if (r instanceof Error) throw r;
        return r;
      },
    });
    const per: number[] = [];
    for (const _ of reads) {
      const n = out.length;
      await w.check();
      per.push(out.length - n);
    }
    return { out, per, daily: w.takeDaily(), again: w.takeDaily() };
  }

  it("평소에는 조용하고 일일 요약만 남긴다", async () => {
    const r = await run([{ cpu: 5, memMb: 200 }, { cpu: 15, memMb: 100 }]);
    expect(r.out).toEqual([]);
    expect(r.daily).toBe("\n*[RDS mydb]* CPU 평균 10%, 최고 15% · 남은 메모리 평균 150MB, 최저 100MB");
    expect(r.again).toBe("");
  });

  it("CPU·메모리가 기준을 넘을 때와 회복될 때 한 번씩 알린다", async () => {
    const r = await run([{ cpu: 85, memMb: 200 }, { cpu: 75, memMb: 80 }, { cpu: 60, memMb: 90 }, { cpu: 5, memMb: 96 }]);
    expect(r.per).toEqual([1, 1, 1, 1]);
    expect(r.out[0]).toContain("평균 85%");
    expect(r.out[1]).toContain("남은 메모리가 80MB예요");
    expect(r.out[2]).toContain("60%로 내려왔어요");
    expect(r.out[3]).toContain("회복");
  });

  it("지표를 3번 연속 못 읽으면 한 번 알리고, 다시 읽으면 알린다", async () => {
    const e = new Error("CloudWatch 403 AccessDenied");
    const ok = { cpu: 5, memMb: 200 };
    expect((await run([e, e, ok, e, e, e, e, ok])).per).toEqual([0, 0, 0, 0, 0, 1, 0, 1]);
  });

  it("AWS 서명이 botocore 와 같다", () => {
    const h = sign({
      host: "monitoring.ap-northeast-2.amazonaws.com",
      region: "ap-northeast-2",
      service: "monitoring",
      headers: { "content-type": "application/x-amz-json-1.0", "x-amz-target": "T.Get" },
      body: '{"a":1}',
      creds: { id: "AKIDEXAMPLE", secret: "secret", token: "tok" },
      now: new Date("2026-01-02T03:04:05Z"),
    });
    // botocore SigV4Auth 로 같은 입력을 서명한 값
    expect(h.authorization).toMatch(/Signature=1e2c97a1b27fa9a1a36018b870a28360ff73074d600d9600cd09382b7ac1d000$/);
  });

  it("최근 값만 평균 내고, 값이 모자라면 실패로 본다", () => {
    const data = (n: number) => ({
      MetricDataResults: [
        { Id: "cpu", Values: [...Array(n).fill(10), 100] },
        { Id: "mem", Values: Array(n + 1).fill(2 * 1048576) },
      ],
    });
    expect(summarize(data(10), 10)).toEqual({ cpu: 10, memMb: 2 });
    expect(() => summarize(data(3), 10)).toThrow("최근 지표가 없음");
    expect(() => summarize({}, 10)).toThrow();
  });
});

describe("cdn-watch", () => {
  const cdn = require("../deploy/log-watch/cdn-watch.js");
  const cfg = { ids: ["E1"], freeGb: 1000, freeRequests: 10_000_000 };
  const setup = (store: Record<string, unknown> = {}) => {
    const sent: string[] = [];
    const env = { now: new Date("2027-01-15T00:00:00Z"), use: { gb: 0, requests: 0 } as { gb: number; requests: number } | Error };
    const w = cdn.createChecker({
      slack: (t: string) => sent.push(t), cfg, store, clock: () => env.now,
      read: async () => { if (env.use instanceof Error) throw env.use; return env.use; },
    });
    return { sent, env, w, store };
  };

  it("배포 ID 가 없으면 꺼지고, 여러 개와 잘못된 한도 값을 받는다", () => {
    expect(cdn.config({}).ids).toEqual([]);
    expect(cdn.config({ CDN_DISTRIBUTIONS: "E1 E2,E3", CDN_FREE_GB: "" })).toEqual({ ids: ["E1", "E2", "E3"], freeGb: 1000, freeRequests: 10_000_000 });
  });

  it("여러 배포의 하루 합계를 더하고, 비어 있으면 0", () => {
    const data = { MetricDataResults: [{ Id: "bytes0", Values: [1, 2] }, { Id: "requests0", Values: [9] }, { Id: "bytes1", Values: [4] }] };
    expect(cdn.total(data, "bytes")).toBe(7);
    expect(cdn.total({}, "bytes")).toBe(0);
    expect(cdn.buildQueries(["E1", "E2"]).map((q: { Id: string }) => q.Id)).toEqual(["bytes0", "requests0", "bytes1", "requests1"]);
  });

  it("50·90·100% 를 넘을 때 한 번씩만 알리고, 달이 바뀌면 다시 센다", async () => {
    const { sent, env, w } = setup();
    for (const gb of [499, 500, 700, 900, 999, 1000, 1200]) { env.use = { gb, requests: 0 }; await w.check(); }
    expect(sent).toHaveLength(3);
    expect(sent[0]).toContain("50%");
    expect(sent[1]).toContain("90%");
    expect(sent[2]).toContain("넘었어요. 지금부터");
    env.now = new Date("2027-02-01T02:00:00Z"); env.use = { gb: 1, requests: 0 }; await w.check();
    expect(sent).toHaveLength(3);
    env.use = { gb: 600, requests: 0 }; await w.check();
    expect(sent).toHaveLength(4);
  });

  it("전송량이 적어도 요청 수가 한도에 가까우면 알린다", async () => {
    const { sent, env, w } = setup();
    env.use = { gb: 20, requests: 9_100_000 }; await w.check();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("90%");
  });

  it("재시작해도 이미 보낸 단계는 다시 보내지 않는다", async () => {
    const a = setup(); a.env.use = { gb: 550, requests: 0 }; await a.w.check();
    const b = setup(a.store); b.env.use = { gb: 560, requests: 0 }; await b.w.check();
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
  });

  it("세 번 연속 못 읽으면 한 번, 다시 읽으면 한 번 알린다", async () => {
    const { sent, env, w } = setup();
    expect(w.takeDaily()).toBe("");
    env.use = new Error("CloudWatch 400 AccessDenied");
    for (let i = 0; i < 4; i++) await w.check();
    expect(sent).toHaveLength(1);
    env.use = { gb: 1.25, requests: 1234 }; await w.check();
    expect(sent).toHaveLength(2);
    expect(w.takeDaily()).toContain("1월 전송 1.3GB / 1,000GB · 요청 1,234건");
  });
});

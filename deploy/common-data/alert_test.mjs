import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, run } from "./alert.mjs";

const at = (iso) => new Date(iso);

test("실패 알림: KST 하루 1건, 복구 1건, 성공만 이어지면 조용히", () => {
  let s = {};
  let o = decide({ result: "success", state: s, now: at("2026-12-19T21:10:00Z") });
  assert.equal(o.text, null);

  o = decide({ result: "exit-code", reason: "error:http_500", state: o.state, now: at("2026-12-19T21:10:00Z") });
  assert.match(o.text, /^🔴 \[common-data\] .*\(error:http_500\)/);
  // 재시도(같은 KST 날짜)는 조용히
  o = decide({ result: "exit-code", reason: "error:http_500", state: o.state, now: at("2026-12-20T02:10:00Z") });
  assert.equal(o.text, null);
  // 다음 날도 실패면 다시 1건
  o = decide({ result: "exit-code", reason: "x y<z>", state: o.state, now: at("2026-12-20T21:10:00Z") });
  assert.match(o.text, /\(xyz\)/);
  o = decide({ result: "success", state: o.state, now: at("2026-12-20T22:10:00Z") });
  assert.match(o.text, /복구/);
  assert.equal(o.state.failing, false);
  assert.equal(decide({ result: "success", state: o.state }).text, null);
});

test("실패 알림 실행: 상태 파일·이유 파일을 쓰고, 슬랙 실패는 삼킨다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cd-alert-"));
  await writeFile(join(dir, "last-error"), "error:empty\n");
  const sent = [];
  const fetchImpl = async (u, o) => { sent.push(JSON.parse(o.body).text); return new Response("ok"); };
  const env = { STATE_DIR: dir, ALERT_WEBHOOK_URL: "https://hooks.example/x", SERVICE_RESULT: "exit-code" };
  await run({ env, fetchImpl, now: at("2026-12-19T21:10:00Z") });
  await run({ env, fetchImpl, now: at("2026-12-19T22:10:00Z") });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /error:empty/);
  assert.equal(JSON.parse(await readFile(join(dir, "alert.json"), "utf8")).failing, true);

  // 복구 알림을 못 보내면 실패 상태로 남겨 다음 성공 때 다시 보낸다
  await run({ env: { ...env, SERVICE_RESULT: "success" }, fetchImpl: async () => new Response("no", { status: 500 }) });
  assert.equal(JSON.parse(await readFile(join(dir, "alert.json"), "utf8")).failing, true);
  await run({ env: { ...env, SERVICE_RESULT: "success" }, fetchImpl });
  assert.match(sent.at(-1), /복구/);
  assert.equal(JSON.parse(await readFile(join(dir, "alert.json"), "utf8")).failing, false);

  // 실패 알림을 못 보내면 같은 날 다음 재시도 때 다시 보낸다
  const dir2 = await mkdtemp(join(tmpdir(), "cd-alert-"));
  const env2 = { ...env, STATE_DIR: dir2 };
  await run({ env: env2, fetchImpl: async () => new Response("no", { status: 500 }), now: at("2026-12-19T21:10:00Z") });
  const before = sent.length;
  await run({ env: env2, fetchImpl, now: at("2026-12-19T22:10:00Z") });
  assert.equal(sent.length, before + 1);

  // 손으로 돌리면 시험 알림
  await run({ env: { STATE_DIR: dir, ALERT_WEBHOOK_URL: "https://hooks.example/x" }, fetchImpl });
  assert.match(sent.at(-1), /시험/);
});

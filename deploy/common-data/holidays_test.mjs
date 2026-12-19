// TEST_DATABASE_URL 이 있으면 실제 Postgres 로, 없으면 파싱만 시험한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fetchHolidayYear, syncHolidays } from "./holidays.mjs";

const reply = (items, code = "00") => new Response(JSON.stringify({ response: { header: { resultCode: code }, body: { items: items === null ? "" : { item: items } } } }));

test("응답 파싱: 쉬는 날만, 하나짜리 응답, 오류 코드", async () => {
  const two = await fetchHolidayYear(2027, "k", async () => reply([{ locdate: 20270101, dateName: "1월1일", isHoliday: "Y" }, { locdate: 20270707, dateName: "제헌절", isHoliday: "N" }]));
  assert.deepEqual(two, [{ date: "2027-01-01", name: "1월1일" }]);
  const one = await fetchHolidayYear(2027, "k", async () => reply({ locdate: 20270301, dateName: "삼일절", isHoliday: "Y" }));
  assert.deepEqual(one, [{ date: "2027-03-01", name: "삼일절" }]);
  assert.deepEqual(await fetchHolidayYear(2028, "k", async () => reply(null)), []);
  await assert.rejects(fetchHolidayYear(2027, "k", async () => reply(null, "30")), /api_30/);
  await assert.rejects(fetchHolidayYear(2027, "k", async () => new Response("x", { status: 500 })), /http_500/);
});

test("DB 동기화: 연도 단위로 맞추고 오류·빈 응답이면 그대로", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    await pool.query("DROP TABLE IF EXISTS holidays");
    await pool.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
    const now = new Date("2026-12-31T16:00:00Z"); // KST 2027
    let data = { 2027: [{ locdate: 20270505, dateName: "어린이날", isHoliday: "Y" }, { locdate: 20270505, dateName: "부처님오신날", isHoliday: "Y" }], 2028: null };
    const fetchImpl = async (u) => {
      const y = new URL(u).searchParams.get("solYear");
      return data[y] === "error" ? new Response("x", { status: 500 }) : reply(data[y]);
    };
    assert.deepEqual(await syncHolidays(pool, { key: "k", fetchImpl, now }), { 2027: 2, 2028: "empty" });
    data[2027] = [{ locdate: 20270603, dateName: "임시공휴일", isHoliday: "Y" }];
    await syncHolidays(pool, { key: "k", fetchImpl, now });
    const names = async () => (await pool.query("SELECT name FROM holidays ORDER BY date, name")).rows.map((r) => r.name);
    assert.deepEqual(await names(), ["임시공휴일"]);
    data[2027] = "error";
    assert.equal((await syncHolidays(pool, { key: "k", fetchImpl, now }))[2027], "error:http_500");
    assert.deepEqual(await names(), ["임시공휴일"]);
  } finally {
    await pool.query("DROP TABLE IF EXISTS holidays").catch(() => {});
    await pool.end();
  }
});

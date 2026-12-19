// common-data.service 가 하루 한 번 실행한다. 표를 만들고(없으면) 공휴일을 맞춘다.
// 올해분이 실패하거나 빈 응답이면 종료 코드 1 → systemd 가 1시간 뒤 다시 실행(Restart=on-failure). 내년분 실패·빈 응답은 다음 날 다시.
// 실패 이유 코드는 STATE_DIR/last-error 에 남겨 alert.mjs(ExecStopPost)가 슬랙에 쓴다.
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { syncHolidays } from "./holidays.mjs";

const url = process.env.COMMON_DATABASE_URL;
const key = process.env.HOLIDAY_API_KEY;
const stateDir = process.env.STATE_DIR;
async function setError(code) {
  if (!stateDir) return;
  const f = join(stateDir, "last-error");
  await (code ? writeFile(f, code) : rm(f, { force: true })).catch(() => {});
}
if (!url) { console.error("COMMON_DATABASE_URL 이 없어요"); await setError("no_database_url"); process.exit(1); }
const pool = new pg.Pool({ connectionString: url, ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false }, max: 2 });
pool.on("error", (e) => console.error("[common-data] DB 연결 오류", e?.message));
try {
  await pool.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  if (!key) {
    console.log("[holidays] HOLIDAY_API_KEY 없음, 건너뜀");
  } else {
    const out = await syncHolidays(pool, { key });
    console.log("[holidays]", JSON.stringify(out));
    const thisYear = Object.keys(out)[0];
    const r = String(out[thisYear]);
    if (r.startsWith("error:") || r === "empty") { process.exitCode = 1; await setError(r === "empty" ? "empty" : r); }
    else await setError(null);
  }
} catch (e) {
  console.error("[common-data] 실패", e?.message);
  process.exitCode = 1;
  await setError(`db:${e?.code || "error"}`);
} finally {
  await pool.end();
}

// common-data.service 가 하루 한 번 실행한다. 표를 만들고(없으면) 공휴일을 맞춘다.
// 올해분이 실패하면 종료 코드 1 → systemd 가 1시간 뒤 다시 실행(Restart=on-failure). 내년분 실패·빈 응답은 다음 날 다시.
import { readFile } from "node:fs/promises";
import pg from "pg";
import { syncHolidays } from "./holidays.mjs";

const url = process.env.COMMON_DATABASE_URL;
const key = process.env.HOLIDAY_API_KEY;
if (!url) { console.error("COMMON_DATABASE_URL 이 없어요"); process.exit(1); }
const pool = new pg.Pool({ connectionString: url, ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false }, max: 2 });
try {
  await pool.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  if (!key) {
    console.log("[holidays] HOLIDAY_API_KEY 없음, 건너뜀");
  } else {
    const out = await syncHolidays(pool, { key });
    console.log("[holidays]", JSON.stringify(out));
    const thisYear = Object.keys(out)[0];
    if (String(out[thisYear]).startsWith("error:")) process.exitCode = 1;
  }
} catch (e) {
  console.error("[common-data] 실패", e?.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

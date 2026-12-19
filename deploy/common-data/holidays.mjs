// 공휴일: 공공데이터포털 한국천문연구원_특일 정보(getRestDeInfo) → app_common.holidays
// 올해·내년을 받아, 받은 해는 정부 데이터와 똑같이 맞춘다(추가·취소·이름 변경). 오류·빈 응답이면 그 해는 그대로 둔다.
const ENDPOINT = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo";

/** 한 해의 공휴일 [{ date: 'YYYY-MM-DD', name }]. 실패하면 throw */
export async function fetchHolidayYear(year, key, fetchImpl = fetch) {
  const qs = new URLSearchParams({ serviceKey: key, solYear: String(year), numOfRows: "100", pageNo: "1", _type: "json" });
  const res = await fetchImpl(`${ENDPOINT}?${qs}`);
  if (!res.ok) throw new Error(`http_${res.status}`);
  const data = await res.json().catch(() => null);
  const header = data?.response?.header;
  if (!header || header.resultCode !== "00") throw new Error(`api_${header?.resultCode ?? "bad_response"}`);
  const raw = data.response.body?.items?.item;
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return items
    .filter((i) => i.isHoliday === "Y" && /^\d{8}$/.test(String(i.locdate)) && typeof i.dateName === "string")
    .map((i) => {
      const d = String(i.locdate);
      return { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, name: i.dateName.trim().slice(0, 50) };
    });
}

/** pool: pg Pool. 반환 { [year]: 개수 | 'empty' | 'error:...' } */
export async function syncHolidays(pool, { key, fetchImpl = fetch, now = new Date() }) {
  const kstYear = new Date(now.getTime() + 9 * 3600_000).getUTCFullYear();
  const out = {};
  for (const year of [kstYear, kstYear + 1]) {
    try {
      const list = await fetchHolidayYear(year, key, fetchImpl);
      if (!list.length) { out[year] = "empty"; continue; } // 내년 데이터가 아직 없으면 그대로
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`DELETE FROM holidays WHERE date BETWEEN $1 AND $2`, [`${year}-01-01`, `${year}-12-31`]);
        for (const h of list) {
          await client.query(`INSERT INTO holidays (date, name) VALUES ($1, $2) ON CONFLICT (date, name) DO UPDATE SET fetched_at = now()`, [h.date, h.name]);
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      out[year] = list.length;
    } catch (e) {
      out[year] = `error:${e?.message ?? "unknown"}`;
    }
  }
  return out;
}

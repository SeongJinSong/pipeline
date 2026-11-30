// migrations/*.sql 을 파일 이름 순서대로 한 번씩 적용한다. 배포 스크립트가 재시작 전에 실행한다.
import { readdir, readFile } from "node:fs/promises";
import { pool } from "./db.mjs";

const dir = new URL("../migrations/", import.meta.url);
await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
const done = new Set((await pool.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(name)) continue;
  const sql = await readFile(new URL(name, dir), "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    await client.query("COMMIT");
    console.log(`migrated ${name}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
await pool.end();

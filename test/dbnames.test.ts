import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { appDbName } from "../src/util/template.js";

const run = (slug: string) => {
  const r = spawnSync("bash", ["-c", 'source deploy/db-names.sh; app_db_name "$1"', "_", slug], { encoding: "utf8" });
  return { ok: r.status === 0, name: r.stdout.trim() };
};

describe("앱 DB 이름 (deploy/db-names.sh)", () => {
  it.each(["ohusai", "run-crew", "2048", "order"])("%s: 봇과 서버 스크립트가 같은 이름을 만든다", (slug) => {
    expect(run(slug)).toEqual({ ok: true, name: appDbName(slug) });
  });
  it("접두사 없이 - 만 _ 로 바꾼다", () => expect(appDbName("run-crew")).toBe("run_crew"));
  it.each(["postgres", "silverclub", "mujuhoney", "earnandrich", "upbit-cc", "upbit-cdx", "rdsadmin", "dbadmin", "common", "common-data", "common-reader", "pg-x", "rds-x", "ohusai-ro", "Bad", "a;b", ""])(
    "%s: 겹치거나 못 쓰는 이름은 거절한다", (slug) => expect(run(slug)).toEqual({ ok: false, name: "" }));
});

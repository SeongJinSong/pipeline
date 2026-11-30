import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backendTarget, type Config } from "../src/config.js";
import { backendPort, deployEc2Backend, type Exec } from "../src/flows/appbackend.js";
import type { AppRecord } from "../src/store.js";

const config = {
  APPS_BACKEND: "ec2",
  APPS_DOMAIN: "earnandrich.co.kr",
  APPS_EC2_READY: true,
  APPS_DEPLOY_COMMAND: "sudo -n /usr/local/sbin/pipeline-app-deploy",
  APPS_PORT_BASE: 4100,
} as Config;
const app = { id: 7, slug: "pogni", backend_host: "ec2" } as AppRecord;

async function repoWithBackend() {
  const dir = await mkdtemp(join(tmpdir(), "be-"));
  await mkdir(join(dir, "backend"));
  await writeFile(join(dir, "backend/package.json"), "{}");
  return dir;
}

describe("앱 백엔드 (기존 EC2)", () => {
  it("백엔드 기본값은 EC2, lambda 는 AWS 설정이 있어야", () => {
    expect(backendTarget({ APPS_BACKEND: "ec2" } as Config)).toBe("ec2");
    expect(backendTarget({ APPS_BACKEND: "lambda" } as Config)).toBeNull();
    expect(
      backendTarget({ APPS_BACKEND: "lambda", AWS_DEPLOY_ROLE_ARN: "r", AWS_TF_STATE_BUCKET: "b" } as Config),
    ).toBe("lambda");
  });

  it("sudo 로 허용된 배포 스크립트 하나만 slug·포트·폴더 인자로 부른다", async () => {
    const dir = await repoWithBackend();
    const calls: Array<[string, string[]]> = [];
    const exec = (async (cmd: string, args: string[]) => {
      calls.push([cmd, args]);
      return { code: 0, stdout: "ok 20261130-221500 https://api-pogni.earnandrich.co.kr\n", stderr: "" };
    }) as Exec;
    const note = await deployEc2Backend(config, app, dir, exec);
    expect(backendPort(config, app)).toBe(4107);
    expect(calls).toEqual([["sudo", ["-n", "/usr/local/sbin/pipeline-app-deploy", "pogni", "4107", join(dir, "backend")]]]);
    expect(note).toContain("백엔드 배포 완료: https://api-pogni.earnandrich.co.kr");
  });

  it("서버 준비 전이면 건너뛰고 알려준다", async () => {
    const dir = await repoWithBackend();
    const exec = (async () => {
      throw new Error("불리면 안 됨");
    }) as unknown as Exec;
    const note = await deployEc2Backend({ ...config, APPS_EC2_READY: false }, app, dir, exec);
    expect(note).toContain("건너뛰었어요");
  });

  it("실패하면 이전 버전이 돈다고 알려준다", async () => {
    const dir = await repoWithBackend();
    const exec = (async () => {
      throw new Error("새 버전이 /health 에 답하지 않아 이전 버전으로 되돌렸어요");
    }) as unknown as Exec;
    const note = await deployEc2Backend(config, app, dir, exec);
    expect(note).toContain("백엔드 배포 실패");
    expect(note).toContain("/health");
  });

  it("EC2 앱이 아니거나 backend/ 가 없으면 아무것도 안 한다", async () => {
    const empty = await mkdtemp(join(tmpdir(), "be-"));
    expect(await deployEc2Backend(config, app, empty)).toBeNull();
    expect(await deployEc2Backend(config, { ...app, backend_host: "lambda" }, await repoWithBackend())).toBeNull();
  });
});

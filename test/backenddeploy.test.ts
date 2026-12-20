import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";
import { backendPort } from "../src/flows/appbackend.js";
import { isBackendDeployRequest, linkBackend, offerBackendDeploy, parseBackendLink, runBackendDeploy } from "../src/flows/backenddeploy.js";

function setup() {
  const store = new Store(":memory:");
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const notifier = {
    async post(_c: string, text: string, o: { threadTs?: string; blocks?: unknown[] } = {}) { posts.push({ text, ...o }); return `ts-${posts.length}`; },
    async update(_c: string, ts: string, text: string) { posts.push({ text: `[update ${ts}] ${text}` }); },
  } as unknown as Notifier;
  const octokit = { repos: { async listCommits() { return { data: [{ sha: "abcdef1234", commit: { message: "feat: 디데이" } }] }; } } };
  const config = { APPS_PORT_BASE: 4100, WORKSPACE_DIR: "/tmp/pipeline-test-ws", APPS_EC2_READY: false, APPS_DEPLOY_COMMAND: "true" };
  const github = {
    octokit,
    async clone(_repo: string, dir: string) {
      await mkdir(join(dir, "backend"), { recursive: true });
      await writeFile(join(dir, "backend", "package.json"), "{}");
    },
  };
  const deps = { store, notifier, github, config, queue: new SerialQueue() } as unknown as Deps;
  const app = store.createApp({ slug: "ohusai", name: "오후사이", idea: "i", repo: "me/ohusai", created_by: "U1", connected: true });
  store.updateApp(app.id, { slack_channel_id: "C1", status: "ready" });
  return { deps, posts, store, appId: app.id };
}

describe("운영(백엔드) 배포", () => {
  it("말 알아듣기", () => {
    for (const t of ["운영 배포해줘", "백엔드 배포", "서버에 반영해줘", "운영에 올려줘"]) expect(isBackendDeployRequest(t)).toBe(true);
    for (const t of ["배포해줘", "운영 배포 전에 문구 바꿔줘", "운영 배포 됐어?"]) expect(isBackendDeployRequest(t)).toBe(false);
    expect(parseBackendLink("백엔드 연결 4103")).toBe(4103);
    expect(parseBackendLink("백엔드 서버 연결 4103 해줘")).toBe(4103);
    expect(parseBackendLink("백엔드 연결해줘")).toBeNull();
  });

  it("연결 전에는 안내만, '백엔드 연결 4103' 뒤에는 포트를 그대로 쓰고 [운영 배포] 로 main 을 올린다", async () => {
    const { deps, posts, store, appId } = setup();
    await offerBackendDeploy(deps, store.getApp(appId)!, "T1");
    expect(posts.at(-1)!.text).toContain("백엔드 연결 <포트>");
    expect(posts.at(-1)!.blocks).toBeUndefined();

    await linkBackend(deps, store.getApp(appId)!, "T1", 4103);
    const app = store.getApp(appId)!;
    expect(app.backend_host).toBe("ec2");
    expect(backendPort(deps.config, app)).toBe(4103);

    await offerBackendDeploy(deps, app, "T1");
    const card = posts.at(-1)!;
    expect(JSON.stringify(card.blocks)).toContain("backend_deploy_run");
    expect(JSON.stringify(card.blocks)).toContain("4103");
    const id = JSON.stringify(card.blocks).match(/"value":"([^"]+)"/)![1];
    await runBackendDeploy(deps, id, "U1");
    // 테스트 설정은 APPS_EC2_READY=false 라 배포 스크립트 대신 안내가 나온다
    expect(posts.at(-1)!.text).toContain("APPS_EC2_READY");
    expect(posts.at(-1)!.threadTs).toBe("T1");
    await expect(runBackendDeploy(deps, id, "U1")).rejects.toThrow(/만료/);
  });

  it("다른 앱이 쓰는 포트는 막는다", async () => {
    const { deps, posts, store, appId } = setup();
    const other = store.createApp({ slug: "pogni", name: "포그니", idea: "i", repo: "me/p", created_by: "U1" });
    store.updateApp(other.id, { backend_host: "ec2" });
    await linkBackend(deps, store.getApp(appId)!, "T1", 4100 + other.id);
    expect(posts.at(-1)!.text).toContain("이미");
    expect(store.getApp(appId)!.backend_host).toBeNull();
  });
});

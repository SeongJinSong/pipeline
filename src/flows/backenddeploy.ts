import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AppRecord } from "../store.js";
import type { Deps } from "./context.js";
import { BACKEND_DEPLOYED, backendPort, deployEc2Backend } from "./appbackend.js";
import { backendDeployBlocks } from "../slack/blocks.js";
import { describeError } from "../util/errors.js";

/**
 * 백엔드 운영 배포를 Slack 에서 (docs/plans/0019).
 * - "백엔드 연결 4103": 서버(pipeline-bot)에 이미 돌던 앱 백엔드(app-<slug>)를 파피 배포 대상으로 묶는다 (관리자만).
 *   그 뒤로는 [배포](머지) 때 backend/ 도 같이 올라간다 (change.ts releaseEc2Backend).
 * - "운영 배포해줘"·"백엔드 배포해줘": main 의 backend/ 를 지금 올리는 [운영 배포] 버튼. 머지 없이 배포만 다시 할 때.
 * 배포 자체는 sudo pipeline-app-deploy (마이그레이션·재시작·/health·실패 시 되돌림) 가 한다.
 * 답을 기다리는 버튼은 메모리에만 둔다 (봇이 재시작되면 만료).
 */

const TTL_MS = 6 * 60 * 60 * 1000;
const pending = new Map<string, { appId: number; threadTs: string; messageTs: string; sha: string; createdAt: number }>();

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** "운영 배포해줘", "백엔드 배포", "서버 반영해줘" 같은 짧은 요청 */
export function isBackendDeployRequest(text: string): boolean {
  const t = clean(text);
  if (!t || t.length > 40) return false;
  if (/(하지\s*마|말고|취소|어떻게|전에|\?)/.test(t)) return false;
  return /(운영|백엔드|서버|backend)\s*(에\s*)?(배포|반영|올려|deploy)/i.test(t);
}

/** "백엔드 연결 4103" → 4103 */
export function parseBackendLink(text: string): number | null {
  const m = clean(text).match(/^백엔드\s*(서버\s*)?연결\s*(\d{4})\s*(해\s*줘|해줘)?$/);
  return m ? Number(m[2]) : null;
}

function split(repo: string) {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
}

/** 관리자가 "백엔드 연결 <포트>" 라고 하면 이 앱을 서버 백엔드 배포 대상으로 묶는다 */
export async function linkBackend(deps: Deps, app: AppRecord, threadTs: string, port: number): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  if (port < 4100 || port > 4999) {
    await say("포트는 4100~4999 사이여야 해요 (서버 배포 스크립트 규칙).");
    return;
  }
  const taken = deps.store.listApps().find((a) => a.id !== app.id && a.backend_host === "ec2" && backendPort(deps.config, a) === port);
  if (taken) {
    await say(`⚠️ 포트 ${port} 는 이미 *${taken.name}* 이 쓰고 있어요. 서버의 실제 포트를 확인해 주세요.`);
    return;
  }
  deps.store.updateApp(app.id, { backend_host: "ec2", backend_port: port });
  await say(
    [
      `🔗 이 채널 앱의 백엔드를 서버 \`app-${app.slug}\` (127.0.0.1:${port}) 에 연결했어요.`,
      "• 이제 [배포](머지)하면 `backend/` 도 같이 운영에 올라가요 (마이그레이션 → 재시작 → /health 확인, 실패하면 이전 버전으로 되돌림).",
      "• 머지 없이 지금 main 을 올리려면 `@파피 운영 배포해줘`.",
    ].join("\n"),
  );
}

/** "운영 배포해줘": main 최신 커밋을 보여 주고 [운영 배포] 버튼 */
export async function offerBackendDeploy(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  const say = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  if (app.backend_host !== "ec2") {
    await say(
      app.connected
        ? "이 앱은 파피가 배포하는 백엔드가 연결돼 있지 않아요. 서버(pipeline-bot)에 이미 `app-<이름>` 으로 돌고 있으면 `@파피 백엔드 연결 <포트>` 로 묶어 주세요 (관리자만). 웹은 main 에 머지되면 레포의 자동 배포로 올라가요."
        : "이 앱에는 파피가 배포하는 서버 백엔드가 없어요. 웹은 [배포](머지)로 올라가요.",
    );
    return;
  }
  const { data: commits } = await deps.github.octokit.repos.listCommits({ ...split(app.repo), sha: "main", per_page: 3 });
  if (!commits.length) {
    await say("main 에 커밋이 없어요.");
    return;
  }
  const now = Date.now();
  for (const [id, p] of pending) if (now - p.createdAt > TTL_MS) pending.delete(id);
  const id = randomUUID();
  const lines = commits.map((c) => `${c.sha.slice(0, 7)} ${c.commit.message.split("\n")[0].slice(0, 80)}`);
  const messageTs = await say(
    "백엔드를 운영에 배포할까요?",
    backendDeployBlocks(id, { repo: app.repo, slug: app.slug, port: backendPort(deps.config, app), commits: lines }),
  );
  pending.set(id, { appId: app.id, threadTs, messageTs, sha: commits[0].sha, createdAt: now });
}

function take(id: string) {
  const p = pending.get(id);
  pending.delete(id);
  if (!p || Date.now() - p.createdAt > TTL_MS) return undefined;
  return p;
}

export async function cancelBackendDeploy(deps: Deps, id: string, userId: string): Promise<void> {
  const p = take(id);
  if (!p) return;
  const app = deps.store.getApp(p.appId);
  if (app) await deps.notifier.update(app.slack_channel_id, p.messageTs, `<@${userId}> 님이 운영 배포를 취소했어요.`);
}

/** [운영 배포]: main 을 받아 backend/ 를 올린다. 머지와 겹치지 않게 앱 큐에서 */
export async function runBackendDeploy(deps: Deps, id: string, userId: string): Promise<void> {
  const p = take(id);
  if (!p) throw new Error("이 버튼은 만료됐어요. `@파피 운영 배포해줘` 로 다시 요청해 주세요.");
  const app = deps.store.getApp(p.appId);
  if (!app) return;
  await deps.queue.run(app.slug, async () => {
    await deps.notifier.update(app.slack_channel_id, p.messageTs, `🖥 <@${userId}> 님이 백엔드 운영 배포를 시작했어요 (main ${p.sha.slice(0, 7)})…`);
    const dir = join(deps.config.WORKSPACE_DIR, app.slug, `backend-manual-${Date.now()}`);
    try {
      await mkdir(dir, { recursive: true });
      await deps.github.clone(app.repo, dir);
      const note = await deployEc2Backend(deps.config, app, dir);
      if (note?.startsWith(BACKEND_DEPLOYED)) deps.store.updateApp(app.id, { deployed_sha: await deps.github.headSha(dir) });
      await deps.notifier.post(app.slack_channel_id, note ?? "⚠️ main 에 `backend/package.json` 이 없어서 올릴 게 없어요.", { threadTs: p.threadTs });
    } catch (err) {
      console.error(err);
      await deps.notifier.post(app.slack_channel_id, `⚠️ 백엔드 배포를 준비하지 못했어요.\n\`\`\`${describeError(err).slice(0, 800)}\`\`\``, { threadTs: p.threadTs });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

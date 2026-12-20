import { randomUUID } from "node:crypto";
import type { AppRecord } from "../store.js";
import type { Deps } from "./context.js";
import { iosBuildBlocks } from "../slack/blocks.js";

const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } });

/**
 * iOS 빌드 → TestFlight (docs/plans/0016).
 * 앱 채널에서 "iOS 빌드해줘" → 버전·최근 커밋을 보여 주고 [빌드] 버튼 → 누르면 앱 레포의
 * `.github/workflows/ios-build.yml` 을 main 에서 workflow_dispatch → 끝날 때까지 지켜보고 스레드에 결과.
 * 빌드는 Expo 클라우드(EAS)가 하고 토큰은 앱 레포 Secrets(EXPO_TOKEN)에만 있다. 파피는 실행·조회만 한다.
 * 답을 기다리는 요청은 메모리에만 둔다 (봇이 재시작되면 버튼이 만료된다).
 */

export const IOS_WORKFLOW = "ios-build.yml";
const TTL_MS = 6 * 60 * 60 * 1000;

interface PendingBuild {
  appId: number;
  repo: string;
  channel: string;
  threadTs: string;
  messageTs: string;
  createdAt: number;
}

const pending = new Map<string, PendingBuild>();

/** "iOS 빌드해줘", "testflight 올려줘", "아이폰 앱 빌드" 같은 짧은 요청 */
export function isIosBuildRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 40) return false;
  if (/(하지\s*마|말고|취소|어떻게|되나|될까|\?)/.test(t)) return false;
  const target = /(ios|아이폰|iphone|testflight|테스트\s*플라이트)/i.test(t);
  const verb = /(빌드|build|올려|배포|제출)/i.test(t);
  return target && verb;
}

interface Poll {
  /** 테스트에서 줄인다 */
  intervalMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function split(repo: string) {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
}

/** 이 앱 레포에 빌드 워크플로가 있는지 */
async function hasWorkflow(deps: Deps, repo: string): Promise<boolean> {
  try {
    await deps.github.octokit.repos.getContent({ ...split(repo), path: `.github/workflows/${IOS_WORKFLOW}`, ref: "main" });
    return true;
  } catch {
    return false;
  }
}

async function activeRun(deps: Deps, repo: string) {
  for (const status of ["in_progress", "queued"] as const) {
    const { data } = await deps.github.octokit.actions.listWorkflowRuns({ ...split(repo), workflow_id: IOS_WORKFLOW, status, per_page: 1 });
    if (data.workflow_runs[0]) return data.workflow_runs[0];
  }
  return undefined;
}

/** main 의 앱 버전(mobile/app.json)과 최근 커밋 3개 */
async function mainInfo(deps: Deps, repo: string): Promise<{ version?: string; commits: string[] }> {
  const gh = deps.github.octokit;
  let version: string | undefined;
  try {
    const { data } = await gh.repos.getContent({ ...split(repo), path: "mobile/app.json", ref: "main" });
    if (!Array.isArray(data) && "content" in data) version = JSON.parse(Buffer.from(data.content, "base64").toString("utf8"))?.expo?.version;
  } catch {
    // 앱 구조가 다르면 버전 없이
  }
  const { data: commits } = await gh.repos.listCommits({ ...split(repo), sha: "main", per_page: 3 });
  return { version, commits: commits.map((c) => `${c.sha.slice(0, 7)} ${c.commit.message.split("\n")[0].slice(0, 80)}`) };
}

/** 말로 요청하면 확인 버튼을 띄운다. 처리했으면 true */
export async function offerIosBuild(deps: Deps, app: AppRecord, threadTs: string, intro?: string): Promise<boolean> {
  const post = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  if (!(await hasWorkflow(deps, app.repo))) {
    await post(`이 앱 레포(${app.repo})에는 iOS 빌드 워크플로(\`.github/workflows/${IOS_WORKFLOW}\`)가 없어요. 지금은 빌드할 수 없어요.`);
    return true;
  }
  const running = await activeRun(deps, app.repo);
  if (running) {
    await post(`⏳ 이미 iOS 빌드가 돌고 있어요. 끝나면 다시 요청해 주세요: ${running.html_url}`);
    return true;
  }
  const info = await mainInfo(deps, app.repo);
  const now = Date.now();
  for (const [id, p] of pending) if (now - p.createdAt > TTL_MS) pending.delete(id);
  const id = randomUUID();
  const blocks = iosBuildBlocks(id, { repo: app.repo, ...info });
  const messageTs = await post(intro ?? "iOS 빌드를 시작할까요?", intro ? [section(intro), ...blocks] : blocks);
  pending.set(id, { appId: app.id, repo: app.repo, channel: app.slack_channel_id, threadTs, messageTs, createdAt: now });
  return true;
}

/** 앱(모바일) 코드가 바뀌었다고 볼 경로. 백엔드·문서만 바뀐 PR 은 앱을 다시 빌드할 필요가 없다 */
const APP_PATHS = /^(mobile|ios|android)\//;

/**
 * PR 이 머지된 뒤: 이 레포에 iOS 빌드 워크플로가 있고 PR 이 앱 코드를 바꿨으면 [빌드] 버튼을 띄운다 (docs/plans/0017).
 * 워크플로가 없거나 바뀐 파일을 못 읽으면 조용히 넘어간다 (머지 알림을 막지 않는다).
 */
export async function offerIosBuildAfterMerge(deps: Deps, app: AppRecord, threadTs: string, prNumber: number): Promise<boolean> {
  const gh = deps.github.octokit;
  if (!gh?.pulls || !(await hasWorkflow(deps, app.repo))) return false;
  const files = await gh.paginate(gh.pulls.listFiles, { ...split(app.repo), pull_number: prNumber, per_page: 100 }).catch(() => undefined);
  const touched = files?.filter((f) => APP_PATHS.test(f.filename)).length;
  if (files && !touched) return false;
  if (await activeRun(deps, app.repo).catch(() => undefined)) {
    await deps.notifier.post(app.slack_channel_id, "📱 앱 코드도 바뀌었는데, 이미 iOS 빌드가 돌고 있어요. 끝나면 `@파피 iOS 빌드해줘` 로 다시 올려 주세요.", { threadTs });
    return true;
  }
  return offerIosBuild(
    deps,
    app,
    threadTs,
    `📱 PR #${prNumber} 에 앱 코드 변경${touched ? `(${touched}개 파일)` : ""}이 있어요. 서버·웹은 머지로 반영되지만 휴대폰 앱은 새로 빌드해야 바뀌어요. 앱도 배포할까요?`,
  );
}

function take(id: string): PendingBuild | undefined {
  const p = pending.get(id);
  pending.delete(id);
  if (!p || Date.now() - p.createdAt > TTL_MS) return undefined;
  return p;
}

/** [취소] */
export async function cancelIosBuild(deps: Deps, id: string, userId: string): Promise<void> {
  const p = take(id);
  if (!p) return;
  await deps.notifier.update(p.channel, p.messageTs, `<@${userId}> 님이 iOS 빌드를 취소했어요.`);
}

/** [빌드]: 워크플로 실행 → 실행 찾기 → 끝날 때까지 지켜보고 결과 */
export async function runIosBuild(deps: Deps, id: string, userId: string, poll: Poll = {}): Promise<void> {
  const p = take(id);
  if (!p) throw new Error("이 버튼은 만료됐어요. 다시 요청해 주세요.");
  const gh = deps.github.octokit;
  const sleep = poll.sleep ?? defaultSleep;
  const interval = poll.intervalMs ?? 60_000;
  const maxWait = poll.maxWaitMs ?? 90 * 60_000;
  const say = (t: string) => deps.notifier.post(p.channel, t, { threadTs: p.threadTs });

  if (await activeRun(deps, p.repo)) {
    await deps.notifier.update(p.channel, p.messageTs, "⏳ 그 사이에 다른 iOS 빌드가 시작됐어요. 끝나면 다시 요청해 주세요.");
    return;
  }
  const since = Date.now() - 5_000;
  await gh.actions.createWorkflowDispatch({ ...split(p.repo), workflow_id: IOS_WORKFLOW, ref: "main", inputs: { requested_by: userId } });
  await deps.notifier.update(p.channel, p.messageTs, `🏗️ <@${userId}> 님이 iOS 빌드를 시작했어요. 보통 20~30분 걸려요.`);

  // 방금 만든 실행 찾기 (생기기까지 몇 초 걸린다)
  let run: { id: number; html_url: string } | undefined;
  for (let i = 0; i < 12 && !run; i++) {
    const { data } = await gh.actions.listWorkflowRuns({ ...split(p.repo), workflow_id: IOS_WORKFLOW, event: "workflow_dispatch", per_page: 5 });
    run = data.workflow_runs.find((r) => new Date(r.created_at).getTime() >= since);
    if (!run) await sleep(5_000);
  }
  if (!run) {
    await say(`실행은 요청했는데 Actions 에서 찾지 못했어요. https://github.com/${p.repo}/actions/workflows/${IOS_WORKFLOW} 에서 확인해 주세요.`);
    return;
  }
  await say(`진행 상황: ${run.html_url}`);

  const started = Date.now();
  while (Date.now() - started < maxWait) {
    await sleep(interval);
    const { data: r } = await gh.actions.getWorkflowRun({ ...split(p.repo), run_id: run.id });
    if (r.status !== "completed") continue;
    if (r.conclusion === "success") {
      await say(`✅ iOS 빌드가 끝나서 TestFlight 에 제출했어요. 애플 처리에 5~15분쯤 더 걸리고, 그다음 TestFlight 앱에서 업데이트하면 돼요. ${r.html_url}`);
      return;
    }
    const { data: jobs } = await gh.actions.listJobsForWorkflowRun({ ...split(p.repo), run_id: run.id });
    const step = jobs.jobs.flatMap((j) => j.steps ?? []).find((s) => s.conclusion === "failure")?.name;
    await say(`❌ iOS 빌드가 실패했어요${step ? ` (단계: ${step})` : ""}. ${r.html_url}`);
    return;
  }
  await say(`⌛ ${Math.round(maxWait / 60_000)}분이 지나도 끝나지 않아 지켜보기를 멈췄어요. ${run.html_url}`);
}

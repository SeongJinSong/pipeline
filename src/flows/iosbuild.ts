import { randomUUID } from "node:crypto";
import type { AppRecord } from "../store.js";
import type { Deps } from "./context.js";
import { needsFirstIosBuild, postFirstIosBuild } from "./appsetup.js";
import { iosBuildBlocks, type BuildChoice } from "../slack/blocks.js";
import { iosReviewState } from "./storereview.js";

const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } });

/**
 * 앱 빌드 → 테스트 배포 (docs/plans/0016, 0018).
 * 앱 채널에서 "iOS 빌드해줘"·"앱 빌드해줘" → 버전·최근 커밋과 고를 수 있는 대상(iOS·Android) 버튼 → 누른 대상의
 * 앱 레포 워크플로(`.github/workflows/<대상>-build.yml`)를 main 에서 workflow_dispatch → 끝날 때까지 지켜보고 스레드에 결과.
 * 빌드는 Expo 클라우드(EAS)가 하고 토큰은 앱 레포 Secrets(EXPO_TOKEN)에만 있다. 파피는 실행·조회만 한다.
 * 답을 기다리는 요청은 메모리에만 둔다 (봇이 재시작되면 버튼이 만료된다).
 */

export interface BuildTarget {
  key: string;
  workflow: string;
  label: string;
  /** 성공했을 때 덧붙일 안내 */
  done: string;
  /** 워크플로가 없을 때 안내 */
  missing: string;
  /** workflow_dispatch 입력 (requested_by 말고). 워크플로가 선언한 입력만 보낸다 */
  inputs?: Record<string, string>;
  /** 이 입력이 워크플로에 없으면 이 대상은 못 고른다 */
  requires?: string;
  /** 같은 워크플로를 쓰는 대상끼리 같은 값. [모두] 는 묶음마다 하나만 */
  group?: string;
  /** 빌드가 아니라 [모두] 에 넣지 않는다 */
  solo?: boolean;
  /** 버튼 확인 창 */
  confirm?: string;
  /** 걸리는 시간 안내 (기본 20~30분) */
  takes?: string;
  /** 같은 일을 하는 다른 워크플로 파일 이름 (앞의 것부터 찾는다) */
  alt?: string[];
}

export const BUILD_TARGETS: BuildTarget[] = [
  {
    key: "ios",
    workflow: "ios-build.yml",
    label: "🍎 iOS → TestFlight",
    done: "TestFlight 에 제출했어요. 애플 처리에 5~15분쯤 더 걸리고, 그다음 TestFlight 앱에서 업데이트하면 돼요.",
    missing: "레포에 `ios-build.yml` 이 없어요.",
  },
  {
    key: "android",
    workflow: "android-build.yml",
    label: "🤖 Android → Play 내부 테스트",
    done: "Play Console 내부 테스트에 올렸어요. 초안으로 올라갔으면 Play Console 에서 출시를 눌러야 테스터에게 보여요.",
    missing: "레포에 `android-build.yml` 이 아직 없어요. `@파피 앱 출시 준비해줘` 로 추가할 수 있어요.",
    inputs: { profile: "production" },
    group: "android",
  },
  {
    key: "apk",
    workflow: "android-build.yml",
    label: "📲 Android APK (폰 설치용)",
    done: "폰에서 아래 APK 링크를 열면 바로 설치돼요 (처음이면 '출처를 알 수 없는 앱' 허용).",
    missing: "레포에 `android-build.yml` 이 아직 없어요. `@파피 앱 출시 준비해줘` 로 추가할 수 있어요.",
    inputs: { profile: "preview" },
    requires: "profile",
    group: "android",
  },
  {
    key: "ota",
    workflow: "eas-update.yml",
    alt: ["app-update.yml"],
    label: "⚡ EAS 업데이트 → 깔린 앱",
    done: "이미 깔린 TestFlight·APK 앱을 껐다 켜면 새 코드로 바뀌어요 (한두 번 다시 열어야 할 수 있어요). 그대로면 권한·네이티브가 바뀐 변경이라 빌드가 필요해요.",
    missing: "이 앱은 아직 EAS 업데이트(`eas-update.yml`)를 쓰지 않아요.",
    solo: true,
    takes: "1~3분",
    confirm:
      "main 의 코드를 지금 깔린 앱(TestFlight·APK)에 바로 보내요. 스토어에 이미 출시된 앱이면 사용자 폰에도 다음 실행 때 반영돼요.",
  },
];

/** 예전 이름 (iOS 워크플로) */
export const IOS_WORKFLOW = BUILD_TARGETS[0].workflow;
/** templates/mobile/android-build.yml 의 제출 단계 이름 */
export const PLAY_SUBMIT_STEP = "Play 내부 테스트에 올리기";
const TTL_MS = 6 * 60 * 60 * 1000;

/** 빌드를 돌리고 결과를 알릴 곳 */
export interface BuildPlace {
  repo: string;
  channel: string;
  threadTs: string;
}

interface PendingBuild {
  appId: number;
  repo: string;
  channel: string;
  threadTs: string;
  messageTs: string;
  createdAt: number;
  /** 고를 수 있었던 대상 */
  keys: string[];
}

const pending = new Map<string, PendingBuild>();

/** "iOS 빌드해줘", "testflight 올려줘", "안드로이드 빌드", "앱 빌드해줘" 같은 짧은 요청 */
export function isIosBuildRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 40) return false;
  if (/(하지\s*마|말고|취소|어떻게|되나|될까|\?)/.test(t)) return false;
  if (/앱\s*(빌드|배포)/.test(t)) return true;
  if (/앱\s*업데이트\s*(를\s*)?(좀\s*)?(해\s*(줘|주세요|라)?|보내\S*|올려\S*|진행\S*)?[.!~]*$/.test(t)) return true;
  const target = /(ios|아이폰|iphone|testflight|테스트\s*플라이트|android|aos|안드로이드|플레이\s*스토어|apk|eas|ota)/i.test(t);
  const verb = /(빌드|build|올려|배포|제출|만들어|뽑아|업데이트|update)/i.test(t);
  return target && verb;
}

export interface Poll {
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

/** 워크플로 파일을 읽는다. 없으면 undefined, 내용을 못 읽으면 "" */
async function readWorkflow(deps: Deps, repo: string, workflow: string): Promise<string | undefined> {
  try {
    const { data } = await deps.github.octokit.repos.getContent({ ...split(repo), path: `.github/workflows/${workflow}`, ref: "main" });
    if (!Array.isArray(data) && data && "content" in data && typeof data.content === "string") return Buffer.from(data.content, "base64").toString("utf8");
    return "";
  } catch {
    return undefined;
  }
}

/** 대상의 워크플로 파일(이름 후보 중 처음 있는 것)과 내용. 없으면 undefined */
async function findWorkflow(deps: Deps, repo: string, t: BuildTarget): Promise<{ file: string; yaml: string } | undefined> {
  for (const file of [t.workflow, ...(t.alt ?? [])]) {
    const yaml = await readWorkflow(deps, repo, file);
    if (yaml !== undefined) return { file, yaml };
  }
  return undefined;
}

/**
 * workflow_dispatch 가 선언한 입력 이름. 선언하지 않은 입력을 보내면 GitHub 가 실행을 거절한다(422).
 * 못 읽으면 undefined (예전처럼 requested_by 만 보낸다).
 */
export function declaredInputs(yaml: string): Set<string> | undefined {
  if (!yaml) return undefined;
  const lines = yaml.split("\n");
  const at = lines.findIndex((l) => /^\s+inputs:\s*$/.test(l));
  if (at < 0) return new Set();
  const base = lines[at].match(/^\s*/)![0].length;
  const names = new Set<string>();
  let child: number | undefined;
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || l.trim().startsWith("#")) continue;
    const indent = l.match(/^\s*/)![0].length;
    if (indent <= base) break;
    child ??= indent;
    const m = indent === child && l.match(/^\s*([A-Za-z0-9_-]+):/);
    if (m) names.add(m[1]);
  }
  return names;
}

function dispatchInputs(t: BuildTarget, declared: Set<string> | undefined, userId: string): Record<string, string> {
  const all: Record<string, string> = { requested_by: userId, ...t.inputs };
  if (!declared) return { requested_by: userId };
  return Object.fromEntries(Object.entries(all).filter(([k]) => declared.has(k)));
}

async function activeRun(deps: Deps, repo: string, workflow: string) {
  for (const status of ["in_progress", "queued"] as const) {
    const { data } = await deps.github.octokit.actions.listWorkflowRuns({ ...split(repo), workflow_id: workflow, status, per_page: 1 });
    if (data.workflow_runs[0]) return data.workflow_runs[0];
  }
  return undefined;
}

/** 대상마다 고를 수 있는지 (워크플로 있음·빌드 중 아님) */
async function choicesFor(deps: Deps, repo: string): Promise<Array<BuildChoice & { exists: boolean; firstBuild?: boolean }>> {
  return Promise.all(
    BUILD_TARGETS.map(async (t) => {
      const found = await findWorkflow(deps, repo, t);
      const base = { key: t.key, label: t.label, group: t.group, solo: t.solo, confirm: t.confirm };
      if (!found) return { ...base, available: false, exists: false, note: t.missing };
      const yaml = found.yaml;
      if (t.requires && !declaredInputs(yaml)?.has(t.requires)) {
        return { ...base, available: false, exists: false, note: `\`${t.workflow}\` 에 \`${t.requires}\` 입력이 없어 만들 수 없어요.` };
      }
      if (t.key === "ios" && (await needsFirstIosBuild(deps, repo))) {
        return { key: t.key, label: t.label, available: false, exists: true, firstBuild: true, note: "첫 빌드는 맥에서 한 번 해야 해요 (아래 안내)." };
      }
      const run = await activeRun(deps, repo, found.file).catch(() => undefined);
      if (run) return { ...base, available: false, exists: true, note: `⏳ 이미 진행 중이에요: ${run.html_url}` };
      return { ...base, available: true, exists: true };
    }),
  );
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

/** 말로 요청하면 고르는 버튼을 띄운다. 처리했으면 true */
export async function offerIosBuild(deps: Deps, app: AppRecord, threadTs: string, intro?: string): Promise<boolean> {
  const post = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  const choices = await choicesFor(deps, app.repo);
  if (!choices.some((c) => c.exists)) {
    await post(`이 앱 레포(${app.repo})에는 앱 빌드 워크플로(\`.github/workflows/ios-build.yml\`·\`android-build.yml\`)가 없어요. 지금은 빌드할 수 없어요.`);
    return true;
  }
  const ready = choices.filter((c) => c.available);
  const firstIos = choices.some((c) => c.firstBuild);
  if (!ready.length && firstIos) {
    await postFirstIosBuild(deps, app, threadTs);
    return true;
  }
  if (!ready.length) {
    await post(`⏳ 고를 수 있는 빌드가 모두 진행 중이에요. 끝나면 다시 요청해 주세요.\n${choices.filter((c) => c.note && c.exists).map((c) => `${c.label}: ${c.note}`).join("\n")}`);
    return true;
  }
  const info = await mainInfo(deps, app.repo);
  const now = Date.now();
  for (const [id, p] of pending) if (now - p.createdAt > TTL_MS) pending.delete(id);
  const id = randomUUID();
  const blocks = iosBuildBlocks(id, { repo: app.repo, ...info, choices });
  const messageTs = await post(intro ?? "어떤 앱을 빌드할까요?", intro ? [section(intro), ...blocks] : blocks);
  pending.set(id, { appId: app.id, repo: app.repo, channel: app.slack_channel_id, threadTs, messageTs, createdAt: now, keys: allKeys(ready) });
  if (firstIos) await postFirstIosBuild(deps, app, threadTs);
  return true;
}

/** 앱(모바일) 코드가 바뀌었다고 볼 경로. 백엔드·문서만 바뀐 PR 은 앱을 다시 빌드할 필요가 없다 */
const APP_PATHS = /^(mobile|ios|android)\//;

/**
 * PR 이 머지된 뒤: 이 레포에 앱 빌드 워크플로가 있고 PR 이 앱 코드를 바꿨으면 고르는 버튼을 띄운다 (docs/plans/0017).
 * 워크플로가 없거나 바뀐 파일을 못 읽으면 조용히 넘어간다 (머지 알림을 막지 않는다).
 */
export async function offerIosBuildAfterMerge(deps: Deps, app: AppRecord, threadTs: string, prNumber: number): Promise<boolean> {
  const gh = deps.github.octokit;
  if (!gh?.pulls) return false;
  const exists = await Promise.all(BUILD_TARGETS.map(async (t) => (await findWorkflow(deps, app.repo, t)) !== undefined));
  if (!exists.some(Boolean)) return false;
  const files = await gh.paginate(gh.pulls.listFiles, { ...split(app.repo), pull_number: prNumber, per_page: 100 }).catch(() => undefined);
  const touched = files?.filter((f) => APP_PATHS.test(f.filename)).length;
  if (files && !touched) return false;
  const choices = await choicesFor(deps, app.repo);
  if (!choices.some((c) => c.available || c.firstBuild)) {
    await deps.notifier.post(app.slack_channel_id, "📱 앱 코드도 바뀌었는데, 이미 앱 빌드가 돌고 있어요. 끝나면 `@파피 앱 빌드해줘` 로 다시 올려 주세요.", { threadTs });
    return true;
  }
  return offerIosBuild(
    deps,
    app,
    threadTs,
    `📱 PR #${prNumber} 에 앱 코드 변경${touched ? `(${touched}개 파일)` : ""}이 있어요. 서버·웹은 머지로 반영되지만 휴대폰 앱은 따로 올려야 바뀌어요. 앱도 배포할까요?`,
  );
}

/** [모두] 로 실행할 대상: 같은 워크플로 묶음(group)에서는 앞의 것 하나만 (안드로이드 AAB 와 APK 를 같이 돌리지 않는다) */
export function allKeys(ready: Array<{ key: string; group?: string; solo?: boolean }>): string[] {
  const seen = new Set<string>();
  return ready.filter((c) => !c.solo && (c.group ? !seen.has(c.group) && seen.add(c.group) : true)).map((c) => c.key);
}

function take(id: string): PendingBuild | undefined {
  const p = pending.get(id);
  pending.delete(id);
  if (!p || Date.now() - p.createdAt > TTL_MS) return undefined;
  return p;
}

/** 버튼 값 `<id>:<대상|all>` 을 나눈다. 예전 버튼(값이 id 뿐)은 iOS */
function parseValue(value: string): { id: string; key: string } {
  const i = value.lastIndexOf(":");
  if (i < 0) return { id: value, key: "ios" };
  return { id: value.slice(0, i), key: value.slice(i + 1) };
}

/** [취소] */
export async function cancelIosBuild(deps: Deps, id: string, userId: string): Promise<void> {
  const p = take(id);
  if (!p) return;
  await deps.notifier.update(p.channel, p.messageTs, `<@${userId}> 님이 앱 빌드를 취소했어요.`);
}

/** 대상 버튼: 워크플로 실행 → 실행 찾기 → 끝날 때까지 지켜보고 결과. [모두] 면 고를 수 있던 대상을 함께 */
export async function runIosBuild(deps: Deps, value: string, userId: string, poll: Poll = {}): Promise<void> {
  const { id, key } = parseValue(value);
  const p = take(id);
  if (!p) throw new Error("이 버튼은 만료됐어요. 다시 요청해 주세요.");
  const keys = key === "all" ? p.keys : [key];
  const targets = BUILD_TARGETS.filter((t) => keys.includes(t.key));
  if (!targets.length) throw new Error("모르는 빌드 대상이에요. 다시 요청해 주세요.");
  if (key === "ota") {
    // 심사 중인 앱의 내용이 바뀌지 않게 (docs/plans/0033). 확인하지 못하면 누른 사람의 판단을 따른다
    const app = deps.store.getApp(p.appId);
    const review = app ? await iosReviewState(deps, app) : undefined;
    if (review?.state === "busy") {
      const why = `App Store ${review.note}이라 앱 업데이트를 보내지 않았어요. 심사가 끝난 뒤 다시 요청해 주세요.`;
      await deps.notifier.update(p.channel, p.messageTs, `📱 ${why}`);
      throw new Error(why);
    }
  }
  const names = targets.map((t) => t.label).join(", ");
  const takes = targets.every((t) => t.takes) ? targets[0].takes : "20~30분";
  await deps.notifier.update(p.channel, p.messageTs, `🏗️ <@${userId}> 님이 시작했어요: ${names}. 보통 ${takes} 걸려요.`);
  await Promise.all(targets.map((t) => runTarget(deps, p, t, userId, poll)));
}

/**
 * main 에 머지되기만 해도 앱 업데이트가 나가는 레포인지. android: 안드로이드에만, all: iOS 에도(또는 알 수 없음), none: 버튼으로만
 */
export async function updateOnPush(deps: Deps, repo: string): Promise<"none" | "android" | "all"> {
  const found = await findWorkflow(deps, repo, BUILD_TARGETS.find((t) => t.key === "ota")!);
  if (!found || (found.yaml && !/^ {2}push:/m.test(found.yaml))) return "none";
  return /github\.event_name == 'push' && 'android'/.test(found.yaml) ? "android" : "all";
}

/** 버튼 없이 EAS 업데이트를 보낸다 (자동 배포, docs/plans/0033). 워크플로가 없으면 null. platform 은 워크플로에 그 입력이 있을 때만 쓰인다 */
export async function runUpdateNow(deps: Deps, place: BuildPlace, userId: string, poll: Poll = {}, platform?: "android" | "all"): Promise<BuildResult | null> {
  const target = BUILD_TARGETS.find((t) => t.key === "ota")!;
  if (!(await findWorkflow(deps, place.repo, target))) return null;
  return runTarget(deps, place, platform ? { ...target, inputs: { platform } } : target, userId, poll);
}

/** 앱 업데이트 워크플로가 있는지, 안드로이드에만 보낼 수 있는지 (platform 입력) */
export async function updateWorkflow(deps: Deps, repo: string): Promise<{ exists: boolean; choosesPlatform: boolean }> {
  const found = await findWorkflow(deps, repo, BUILD_TARGETS.find((t) => t.key === "ota")!);
  return { exists: Boolean(found), choosesPlatform: Boolean(found && declaredInputs(found.yaml)?.has("platform")) };
}

/** 이 대상들의 워크플로가 main 에서 마지막으로 성공한 실행. 없으면 undefined */
export async function lastSuccess(deps: Deps, repo: string, keys: string[]): Promise<{ sha: string; at: string } | undefined> {
  const runs: Array<{ sha: string; at: string }> = [];
  for (const t of BUILD_TARGETS.filter((x) => keys.includes(x.key))) {
    const found = await findWorkflow(deps, repo, t);
    if (!found) continue;
    const { data } = await deps.github.octokit.actions.listWorkflowRuns({ ...split(repo), workflow_id: found.file, status: "success", branch: "main", per_page: 1 });
    const r = data.workflow_runs[0];
    if (r) runs.push({ sha: r.head_sha, at: r.created_at });
  }
  return runs.sort((a, b) => b.at.localeCompare(a.at))[0];
}

/** 머지로 시작된 앱 업데이트가 끝날 때까지 기다린다. 그 커밋의 실행 결과를 돌려준다 (못 찾거나 시간이 지나면 undefined) */
export async function waitPushUpdate(deps: Deps, repo: string, sha: string, poll: Poll = {}): Promise<string | undefined> {
  const found = await findWorkflow(deps, repo, BUILD_TARGETS.find((t) => t.key === "ota")!);
  if (!found) return undefined;
  const sleep = poll.sleep ?? defaultSleep;
  for (let i = 0; i < 80; i++) {
    await sleep(poll.intervalMs ?? 15_000);
    const { data } = await deps.github.octokit.actions.listWorkflowRuns({ ...split(repo), workflow_id: found.file, event: "push", head_sha: sha, per_page: 1 });
    const r = data.workflow_runs[0];
    if (r?.status === "completed") return r.conclusion ?? undefined;
    if (!r && i >= 12) return undefined;
  }
  return undefined;
}

export interface BuildResult {
  ok: boolean;
  /** 안드로이드 빌드 파일 링크 */
  file?: string;
  /** 워크플로가 Play 내부 테스트에 이미 올렸다 */
  played?: boolean;
}

/** "iOS 빌드해줘", "apk 뽑아줘", "앱 업데이트해줘" 처럼 대상이 하나로 정해진 말. 아니면 null (고르는 버튼) */
export function namedTarget(text: string): string | null {
  const hits = [
    /(ios|아이폰|iphone|testflight|테스트\s*플라이트)/i.test(text) ? "ios" : "",
    /apk/i.test(text) ? "apk" : /(android|aos|안드로이드|플레이\s*스토어)/i.test(text) ? "android" : "",
    /(업데이트|update|eas|ota)/i.test(text) ? "ota" : "",
  ].filter(Boolean);
  return hits.length === 1 ? hits[0] : null;
}

/** 관리자가 대상을 정해 말하면 버튼 없이 바로 돌린다 (docs/plans/0034). 지금 못 돌리면 고르는 버튼이 이유를 보여 준다 */
export async function startNamedBuild(deps: Deps, app: AppRecord, threadTs: string, key: string, userId: string, poll: Poll = {}): Promise<BuildResult> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  const target = BUILD_TARGETS.find((t) => t.key === key)!;
  const choice = (await choicesFor(deps, app.repo)).find((c) => c.key === key);
  if (!choice?.available) {
    if (choice?.note) await say(`${target.label} · ${choice.note}`);
    await offerIosBuild(deps, app, threadTs);
    return { ok: false };
  }
  if (key === "ota") {
    const review = await iosReviewState(deps, app, threadTs);
    if (review.state === "busy") {
      deps.store.updateApp(app.id, { update_pending: threadTs });
      await say(`📱 App Store ${review.note}이라 앱 업데이트는 미뤘어요. 심사가 끝나면 이어서 보낼게요.`);
      return { ok: false };
    }
    if (review.state === "unknown") {
      await say(`📱 App Store 심사 중인지 확인하지 못했어요 (${review.why}). 심사 중이 아니면 아래 버튼으로 보내 주세요.`);
      await offerIosBuild(deps, app, threadTs);
      return { ok: false };
    }
  }
  const { version, commits } = await mainInfo(deps, app.repo);
  await say(`🏗️ ${target.label} 시작할게요 (main${version ? `, 버전 ${version}` : ""}${commits[0] ? `, \`${commits[0].replace(/`/g, "'")}\`` : ""}). 보통 ${target.takes ?? "20~30분"} 걸려요.`);
  return runTarget(deps, { repo: app.repo, channel: app.slack_channel_id, threadTs }, target, userId, poll);
}

export async function runTarget(deps: Deps, p: BuildPlace, target: BuildTarget, userId: string, poll: Poll): Promise<BuildResult> {
  const gh = deps.github.octokit;
  const found = await findWorkflow(deps, p.repo, target);
  const t = { ...target, workflow: found?.file ?? target.workflow };
  const sleep = poll.sleep ?? defaultSleep;
  const interval = poll.intervalMs ?? (t.solo ? 20_000 : 60_000);
  const maxWait = poll.maxWaitMs ?? 90 * 60_000;
  const say = (text: string) => deps.notifier.post(p.channel, `${t.label} · ${text}`, { threadTs: p.threadTs });

  if (await activeRun(deps, p.repo, t.workflow)) {
    await say("⏳ 그 사이에 다른 빌드가 시작됐어요. 끝나면 다시 요청해 주세요.");
    return { ok: false };
  }
  const since = Date.now() - 5_000;
  const declared = declaredInputs(found?.yaml ?? "");
  await gh.actions.createWorkflowDispatch({ ...split(p.repo), workflow_id: t.workflow, ref: "main", inputs: dispatchInputs(t, declared, userId) });

  // 방금 만든 실행 찾기 (생기기까지 몇 초 걸린다)
  let run: { id: number; html_url: string } | undefined;
  for (let i = 0; i < 12 && !run; i++) {
    const { data } = await gh.actions.listWorkflowRuns({ ...split(p.repo), workflow_id: t.workflow, event: "workflow_dispatch", per_page: 5 });
    run = data.workflow_runs.find((r) => new Date(r.created_at).getTime() >= since);
    if (!run) await sleep(5_000);
  }
  if (!run) {
    await say(`실행은 요청했는데 Actions 에서 찾지 못했어요. https://github.com/${p.repo}/actions/workflows/${t.workflow} 에서 확인해 주세요.`);
    return { ok: false };
  }
  await say(`진행 상황: ${run.html_url}`);

  const started = Date.now();
  while (Date.now() - started < maxWait) {
    await sleep(interval);
    const { data: r } = await gh.actions.getWorkflowRun({ ...split(p.repo), run_id: run.id });
    if (r.status !== "completed") continue;
    const { data: jobs } = await gh.actions.listJobsForWorkflowRun({ ...split(p.repo), run_id: run.id });
    if (r.conclusion === "success") {
      if (t.solo) {
        await say(`✅ 업데이트를 올렸어요. ${t.done} ${r.html_url}`);
        return { ok: true };
      }
      if (t.group !== "android") {
        await say(`✅ 빌드가 끝났어요. ${t.done} ${r.html_url}`);
        return { ok: true };
      }
      const links = await buildLinks(deps, p.repo, jobs.jobs.map((j) => j.id));
      const played = jobs.jobs.flatMap((j) => j.steps ?? []).some((s) => s.name === PLAY_SUBMIT_STEP && s.conclusion === "success");
      const done =
        t.key === "android" && !played
          ? "AAB 를 만들었어요. 이 레포는 Play 업로드를 아직 하지 않아요: Play Console → 테스트 트랙 → 새 버전 만들기에서 아래 AAB 를 올려 주세요. (`@파피 비공개 테스트에 올려줘 <AAB 링크>` 로 맡길 수도 있어요)"
          : t.done;
      const extra = [links.file ? `파일: ${links.file}` : "", links.page ? `빌드 페이지(폰으로 열면 QR·설치): ${links.page}` : ""].filter(Boolean).join("\n");
      await say(`✅ 빌드가 끝났어요. ${done} ${r.html_url}${extra ? `\n${extra}` : "\n파일 링크는 실행 요약에 있어요."}`);
      return { ok: true, file: links.file, played };
    }
    const step = jobs.jobs.flatMap((j) => j.steps ?? []).find((s) => s.conclusion === "failure")?.name;
    const byHand =
      step === PLAY_SUBMIT_STEP
        ? "\n빌드는 됐는데 Play 가 업로드를 받지 않았어요. 이유는 실행 기록에, 빌드 파일(.aab) 링크는 실행 요약에 있어요. 앱의 첫 업로드라면 Play Console → 내부 테스트 → 새 버전 만들기에서 그 파일을 직접 올린 뒤 다시 빌드해 주세요."
        : "";
    await say(`❌ ${t.solo ? "업데이트" : "빌드"}가 실패했어요${step ? ` (단계: ${step})` : ""}. ${r.html_url}${byHand}`);
    return { ok: false };
  }
  await say(`⌛ ${Math.round(maxWait / 60_000)}분이 지나도 끝나지 않아 지켜보기를 멈췄어요. ${run.html_url}`);
  return { ok: false };
}

/** 실행 기록에서 EAS 빌드 파일(.apk·.aab)과 빌드 페이지 링크를 찾는다. 못 찾으면 빈 값 */
async function buildLinks(deps: Deps, repo: string, jobIds: number[]): Promise<{ file?: string; page?: string }> {
  const gh = deps.github.octokit;
  for (const job_id of jobIds) {
    try {
      const res = await gh.actions.downloadJobLogsForWorkflowRun({ ...split(repo), job_id });
      const log = typeof res.data === "string" ? res.data : String(res.data ?? "");
      const file = log.match(/https:\/\/expo\.dev\/artifacts\/eas\/[^\s"')]+\.(?:apk|aab)/)?.[0];
      const page = log.match(/https:\/\/expo\.dev\/accounts\/[^\s"')]+\/builds\/[0-9a-f-]+/)?.[0];
      if (file || page) return { file, page };
    } catch {
      // 로그를 못 읽어도 결과 알림은 보낸다
    }
  }
  return {};
}

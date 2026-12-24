import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../config.js";
import { ExpoClient } from "../integrations/expo.js";
import { commitAll } from "../integrations/github.js";
import { appSetupBlocks, changeBlocks, firstIosBuildBlocks, settledNote } from "../slack/blocks.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { exec } from "../util/exec.js";
import type { Deps } from "./context.js";
import { apiUrlFor, checkRelease, humanStepsText, postReleaseCheck, type ReleaseCheck } from "./release.js";
import { postStoreCheck } from "./store.js";

/**
 * 앱 출시 준비 (docs/plans/0022): "@파피 앱 출시 준비해줘" → 대상 고르기 → 레포 Secrets·Expo 프로젝트·설정 PR.
 * iOS 의 첫 인증서는 사람이 맥에서 애플 로그인으로 한 번 만든다 (EAS 가 자동 실행에서는 만들지 못함).
 * 어디까지 했는지는 레포 main 과 Expo 에서 다시 읽는다. 메모리·DB 에 따로 두지 않아 봇이 재시작돼도 이어진다.
 */
export type SetupTarget = "ios" | "android";
type ExpoApi = Pick<ExpoClient, "ensureProject" | "findAscAppId">;

const SETUP_BRANCH = /^pipeline\/\d+-app-setup$/;
const ANDROID_WORKFLOW = ".github/workflows/android-build.yml";
const IOS_WORKFLOW = ".github/workflows/ios-build.yml";
/** android-build.yml 이 제출 직전에 키를 쓰는 자리 (레포 밖) */
const PLAY_KEY_PATH = "/tmp/google-play-key.json";
const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "../../templates/mobile/android-build.yml");

/** "앱 출시 준비해줘", "앱 출시 설정", "포그니 앱 출시 준비 시작" 같은 짧은 요청 */
export function isAppSetupRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 40 || /(하지\s*마|말고|취소|어떻게|됐|되었|\?)/.test(t)) return false;
  return /앱\s*출시\s*(준비|설정)/.test(t);
}

const split = (repo: string) => {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
};

async function readMain(deps: Deps, repo: string, path: string): Promise<string | undefined> {
  try {
    const { data } = await deps.github.octokit.repos.getContent({ ...split(repo), path, ref: "main" });
    return !Array.isArray(data) && "content" in data ? Buffer.from(data.content, "base64").toString("utf8") : undefined;
  } catch (err) {
    if ((err as { status?: number }).status === 404) return undefined;
    throw err;
  }
}

interface MobileState {
  name: string;
  slug: string;
  owner?: string;
  projectId?: string;
  bundleId?: string;
  packageName?: string;
  ascAppId?: string;
  androidReady: boolean;
  /** 출시 준비를 시작할 수 없는 이유 */
  missing: string[];
}

async function readState(deps: Deps, repo: string): Promise<MobileState> {
  const [appJson, easJson, iosWorkflow, androidWorkflow] = await Promise.all(
    ["mobile/app.json", "mobile/eas.json", IOS_WORKFLOW, ANDROID_WORKFLOW].map((p) => readMain(deps, repo, p)),
  );
  const expo = appJson ? JSON.parse(appJson).expo : undefined;
  const submit = easJson ? JSON.parse(easJson).submit?.production : undefined;
  const missing: string[] = [];
  if (!expo?.slug) missing.push("`mobile/app.json` (Expo 앱 설정)");
  if (!easJson) missing.push("`mobile/eas.json` (빌드 설정)");
  return {
    name: expo?.name ?? "",
    slug: expo?.slug ?? "",
    owner: expo?.owner,
    projectId: expo?.extra?.eas?.projectId,
    bundleId: iosWorkflow !== undefined ? expo?.ios?.bundleIdentifier : undefined,
    packageName: expo?.android?.package,
    ascAppId: submit?.ios?.ascAppId,
    androidReady: androidWorkflow !== undefined && Boolean(submit?.android?.serviceAccountKeyPath),
    missing,
  };
}

/** 대상마다 시작할 수 없는 이유. 없으면 undefined */
function blocker(config: Config, s: MobileState, target: SetupTarget): string | undefined {
  if (target === "ios") return s.bundleId ? undefined : "`mobile/app.json` 의 `ios.bundleIdentifier` 나 `ios-build.yml` 이 없어요";
  if (!s.packageName) return "`mobile/app.json` 의 `android.package` 가 없어요";
  return config.GOOGLE_PLAY_KEY_FILE ? undefined : "서버에 `GOOGLE_PLAY_KEY_FILE` (구글 서비스 계정 키) 이 없어요";
}

/** 말로 요청하면 앱 정보와 대상 버튼을 보여 준다. 아직 아무것도 바꾸지 않는다 */
export async function offerAppSetup(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  const say = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  if (!deps.config.EXPO_TOKEN) {
    await say("서버 `.env` 에 `EXPO_TOKEN` 이 없어서 시작할 수 없어요. 관리자가 서버에 직접 넣어 주세요 (Slack 에 붙이지 마세요).");
    return;
  }
  const s = await readState(deps, app.repo);
  if (s.missing.length) {
    await say(`앱 출시를 준비하려면 먼저 필요해요: ${s.missing.join(", ")}. 휴대폰 앱이 아직 없으면 \`@파피 휴대폰 앱 만들어줘\` 로 시작해 주세요.`);
    return;
  }
  const targets = (["ios", "android"] as const).map((key) => ({ key, blocked: blocker(deps.config, s, key) }));
  await say(
    "앱 출시 준비를 시작할까요?",
    appSetupBlocks(app.id, {
      repo: app.repo,
      name: s.name,
      expo: `@${s.owner ?? deps.config.EXPO_ACCOUNT}/${s.slug}${s.projectId ? " (연결됨)" : " (새로 만들거나 연결)"}`,
      bundleId: s.bundleId,
      packageName: s.packageName,
      targets,
    }),
  );
  // 출시 필수 기능 점검 (docs/plans/0023): 경고만 하고 출시 준비는 막지 않는다
  await postReleaseCheck(deps, app, threadTs);
  // App Store 제출 준비 점검 (docs/plans/0024): 스토어 정보·라벨 답안·스크린샷. 이것도 막지 않는다
  await postStoreCheck(deps, app, threadTs, { quietIfNoMobile: true });
}

/** 버튼 값 `<앱 id>:<ios|android|all>` */
function parseValue(value: string): { appId: number; targets: SetupTarget[] } {
  const [id, key] = value.split(":");
  const targets: SetupTarget[] = key === "all" ? ["ios", "android"] : key === "ios" || key === "android" ? [key] : [];
  if (!Number(id) || !targets.length) throw new Error("모르는 버튼이에요. `@파피 앱 출시 준비해줘` 로 다시 요청해 주세요.");
  return { appId: Number(id), targets };
}

export interface Clicked {
  /** 버튼이 있던 메시지와 그 스레드 */
  ts: string;
  threadTs: string;
}

const expoOf = (config: Config): ExpoApi => new ExpoClient(config.EXPO_TOKEN!);

/** [준비 시작]: 비밀값 → Expo 프로젝트 → 설정 PR → 다음에 사람이 할 일 */
export async function runAppSetup(deps: Deps, value: string, userId: string, at: Clicked, expo?: ExpoApi): Promise<void> {
  const { appId, targets } = parseValue(value);
  const app = deps.store.getApp(appId);
  if (!app) throw new Error("이 앱을 찾지 못했어요.");
  const { config, github, notifier } = deps;
  const say = (t: string, blocks?: unknown[]) => notifier.post(app.slack_channel_id, t, { threadTs: at.threadTs, blocks });

  await deps.queue.run(app.slug, async () => {
    let playKey: string | undefined;
    try {
      if (!config.EXPO_TOKEN) throw new Error("서버 .env 에 EXPO_TOKEN 이 없어요.");
      // 버튼을 띄운 뒤 바뀌었을 수 있으니 다시 읽는다
      const s = await readState(deps, app.repo);
      if (s.missing.length) throw new Error(`먼저 필요해요: ${s.missing.join(", ")}`);
      const ready = targets.filter((t) => !blocker(config, s, t));
      const blocked = targets.filter((t) => !ready.includes(t)).map((t) => `⚠️ ${label(t)}: ${blocker(config, s, t)}`);
      if (!ready.length) throw new Error(blocked.join("\n"));
      if (ready.includes("android")) playKey = await readPlayKey(config.GOOGLE_PLAY_KEY_FILE!);

      await notifier.update(app.slack_channel_id, at.ts, `📦 <@${userId}> 님이 앱 출시 준비를 시작했어요: ${ready.map(label).join(", ")}`);
      await github.setSecret(app.repo, "EXPO_TOKEN", config.EXPO_TOKEN);
      if (playKey) await github.setSecret(app.repo, "GOOGLE_SERVICE_ACCOUNT_KEY", playKey);

      const owner = s.owner ?? config.EXPO_ACCOUNT;
      const projectId = s.projectId ?? (await (expo ?? expoOf(config)).ensureProject(owner, s.slug));

      let release: ReleaseCheck | undefined;
      const pr = await openSetupPr(deps, app, {
        threadTs: at.threadTs,
        userId,
        title: `chore: 앱 출시 설정 (${ready.map(label).join(", ")})`,
        summary: `앱 출시 설정이에요. Expo 프로젝트 \`@${owner}/${s.slug}\` 연결${ready.includes("android") ? ", 안드로이드 빌드 워크플로와 Play 내부 테스트 설정" : ""}. 비밀값은 들어 있지 않아요.`,
        edit: async (dir) => {
          await applySetup(dir, { owner, projectId, android: ready.includes("android") });
          release = await checkRelease(dir).catch(() => undefined);
        },
      });
      if (blocked.length) await say(blocked.join("\n"));
      if (pr === "busy") return;
      if (ready.includes("android")) await say(androidSteps(s));
      if (release) {
        await say(
          humanStepsText(release, { apiUrl: apiUrlFor(config, app, release), bundleId: s.bundleId, ios: ready.includes("ios"), android: ready.includes("android") }),
        );
      }
      if (pr === "nothing") {
        await say("설정은 이미 main 에 다 들어 있어요.");
        if (ready.includes("ios") && !s.ascAppId) await postFirstIosBuild(deps, app, at.threadTs);
      } else {
        await say("위 PR 을 머지하면 다음 단계를 이어서 알려 드릴게요.");
      }
    } catch (err) {
      const text = hide(describeError(err), [config.EXPO_TOKEN, playKey]);
      console.error(`[app-setup] ${text}`);
      await say(`❌ 앱 출시 준비가 멈췄어요. 고친 뒤 \`@파피 앱 출시 준비해줘\` 로 다시 하면 끝난 단계는 건너뛰어요.\n\`\`\`${text.slice(0, 1200)}\`\`\``);
    }
  });
}

/** 첫 iOS 빌드: 사람이 맥에서 한 번. 끝나면 [완료] */
export async function postFirstIosBuild(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  await deps.notifier.post(app.slack_channel_id, "첫 iOS 빌드는 맥에서 한 번 실행해야 해요.", {
    threadTs,
    blocks: firstIosBuildBlocks(app.id, firstIosCommands(app.repo)),
  });
}

/** 준비와 빌드를 나눈다. 한 줄로 길면 화면에서 `--pr…` 처럼 줄여 보인 것이 그대로 복사된 듯하다 (Evan, 2026-12-20) */
export const firstIosCommands = (repo: string): string[] => [
  ['cd "$(mktemp -d)" &&', `git clone --depth 1 https://github.com/${repo}.git app &&`, "cd app/mobile && npm ci"].join("\n"),
  "npx eas-cli@latest build -p ios --profile production --auto-submit",
];

/** [완료]: 맥에서 한 첫 제출에서 앱 번호(ascAppId)를 찾아 PR 로. 아직 없으면 버튼을 그대로 둔다 */
export async function finishFirstIosBuild(deps: Deps, value: string, userId: string, at: Clicked, expo?: ExpoApi): Promise<void> {
  const app = deps.store.getApp(Number(value));
  if (!app) throw new Error("이 앱을 찾지 못했어요.");
  const { config, notifier } = deps;
  const say = (t: string) => notifier.post(app.slack_channel_id, t, { threadTs: at.threadTs });
  await deps.queue.run(app.slug, async () => {
    try {
      if (!config.EXPO_TOKEN) throw new Error("서버 .env 에 EXPO_TOKEN 이 없어요.");
      const s = await readState(deps, app.repo);
      if (s.ascAppId) {
        await say("iOS 설정은 이미 끝났어요. `@파피 iOS 빌드해줘` 로 빌드할 수 있어요.");
        return;
      }
      if (!s.projectId) {
        await say("앱 출시 설정 PR 이 아직 main 에 없어요. 먼저 머지해 주세요.");
        return;
      }
      const ascAppId = await (expo ?? expoOf(config)).findAscAppId(s.projectId);
      if (!ascAppId) {
        await say("아직 끝난 TestFlight 제출이 안 보여요. 맥에서 실행한 명령이 제출까지 끝났는지 확인하고 [완료] 를 다시 눌러 주세요.");
        return;
      }
      const pr = await openSetupPr(deps, app, {
        threadTs: at.threadTs,
        userId,
        title: "chore: App Store Connect 앱 번호 넣기",
        summary: `첫 TestFlight 제출을 확인했어요. 앱 번호 \`${ascAppId}\` 를 \`mobile/eas.json\` 에 넣어요. 머지하면 다음 iOS 빌드부터 Slack 버튼으로 돼요.`,
        edit: (dir) => editJson(join(dir, "mobile/eas.json"), (j) => void (sub(sub(sub(j, "submit"), "production"), "ios").ascAppId = ascAppId)),
      });
      if (pr !== "busy") await notifier.update(app.slack_channel_id, at.ts, "첫 iOS 빌드 완료", settledNote(`✅ <@${userId}> 님이 첫 iOS 빌드를 마쳤어요.`));
    } catch (err) {
      const text = hide(describeError(err), [config.EXPO_TOKEN]);
      console.error(`[app-setup] ${text}`);
      await say(`❌ 확인하지 못했어요. [완료] 를 다시 눌러 주세요.\n\`\`\`${text.slice(0, 1200)}\`\`\``);
    }
  });
}

const label = (t: SetupTarget) => (t === "ios" ? "iOS" : "안드로이드");

/** 글·로그에 비밀값이 섞이면 가린다. JSON 키는 안의 private_key 줄도 */
export function hide(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    const parts = [s];
    try {
      const key = JSON.parse(s).private_key;
      if (typeof key === "string") parts.push(key, ...key.split("\n").filter((l) => l.length > 20 && !l.startsWith("-----")));
    } catch {
      // JSON 이 아니면 통째로만
    }
    for (const p of parts) out = out.split(p).join("***");
  }
  return out;
}

export async function readPlayKey(file: string): Promise<string> {
  let key: { type?: string; client_email?: string; private_key?: string };
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
    key = JSON.parse(raw);
  } catch {
    // JSON 오류 글에는 파일 내용 일부가 들어갈 수 있어 원래 오류를 넘기지 않는다
    throw new Error("GOOGLE_PLAY_KEY_FILE 을 읽지 못했어요. 파일 위치와 JSON 형식을 확인해 주세요.");
  }
  if (key.type !== "service_account" || !key.client_email || !key.private_key) throw new Error("GOOGLE_PLAY_KEY_FILE 이 구글 서비스 계정 키가 아니에요.");
  return raw;
}

function androidSteps(s: MobileState): string {
  return [
    "*안드로이드에서 사람이 할 일* (앱마다 한 번)",
    `1. <https://play.google.com/console|Play Console> 에서 앱 '${s.name}' 을 만들어요. 패키지 이름은 첫 업로드 때 \`${s.packageName}\` 로 정해져요.`,
    "2. 사용자 및 권한에서 서비스 계정 이메일을 초대하고 이 앱의 테스트 출시 권한을 줘요.",
    "3. PR 을 머지한 뒤 [🤖 Android] 를 눌러요. 내부 테스트에 초안으로 올라가니 Play Console 에서 출시를 눌러야 테스터에게 보여요.",
  ].join("\n");
}

type Json = Record<string, any>;
const sub = (o: Json, key: string): Json => (o[key] ??= {});

async function editJson(path: string, fn: (j: Json) => void): Promise<void> {
  const json = JSON.parse(await readFile(path, "utf8")) as Json;
  const before = JSON.stringify(json);
  fn(json);
  if (JSON.stringify(json) !== before) await writeFile(path, `${JSON.stringify(json, null, 2)}\n`);
}

/** 클론한 앱 레포에 출시 설정을 넣는다. 이미 있는 값은 바꾸지 않는다 */
export async function applySetup(dir: string, o: { owner: string; projectId: string; android: boolean }): Promise<void> {
  await editJson(join(dir, "mobile/app.json"), (j) => {
    const expo = sub(j, "expo");
    expo.owner ??= o.owner;
    sub(sub(expo, "extra"), "eas").projectId ??= o.projectId;
  });
  if (!o.android) return;
  await editJson(join(dir, "mobile/eas.json"), (j) => {
    const android = sub(sub(sub(j, "submit"), "production"), "android");
    android.serviceAccountKeyPath ??= PLAY_KEY_PATH;
    android.track ??= "internal";
    // 아직 공개한 적 없는 앱은 Play 가 초안 출시만 받는다
    android.releaseStatus ??= "draft";
  });
  const workflow = join(dir, ANDROID_WORKFLOW);
  await mkdir(dirname(workflow), { recursive: true });
  await writeFile(workflow, await readFile(TEMPLATE, "utf8"), { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EEXIST") throw err;
  });
}

/** 설정 PR 을 열고 이 스레드에 [배포 (머지)] 버튼을 띄운다. 자동으로 머지하지 않는다 */
async function openSetupPr(
  deps: Deps,
  app: AppRecord,
  o: { threadTs: string; userId: string; title: string; summary: string; edit: (dir: string) => Promise<void> },
): Promise<"opened" | "nothing" | "busy"> {
  const { store, github, notifier, config } = deps;
  const { data: open } = await github.octokit.pulls.list({ ...split(app.repo), state: "open", per_page: 100 });
  const dup = open.find((p) => SETUP_BRANCH.test(p.head.ref));
  const inThread = store.getOpenChangeByThread(app.id, o.threadTs);
  if (dup || inThread?.pr_number || inThread?.status === "running") {
    await notifier.post(
      app.slack_channel_id,
      dup
        ? `앱 출시 설정 PR 이 이미 열려 있어요: <${dup.html_url}|PR #${dup.number}>. 먼저 머지하거나 닫아 주세요.`
        : "이 스레드에 아직 머지하지 않은 작업이 있어요. 먼저 끝내거나 새 메시지에서 다시 요청해 주세요.",
      { threadTs: o.threadTs },
    );
    return "busy";
  }

  const dir = join(config.WORKSPACE_DIR, app.slug, `app-setup-${Date.now()}`);
  let changeId: number | undefined;
  try {
    await mkdir(dir, { recursive: true });
    await github.clone(app.repo, dir);
    await o.edit(dir);
    const dirty = (await exec("git", ["status", "--porcelain"], { cwd: dir })).stdout.trim();
    if (!dirty) return "nothing";

    const change = store.createChange({ app_id: app.id, slack_thread_ts: o.threadTs, requested_by: o.userId, request: o.title, branch: "pending" });
    changeId = change.id;
    const branch = `pipeline/${change.id}-app-setup`;
    store.updateChange(change.id, { branch });
    await exec("git", ["checkout", "-b", branch], { cwd: dir });
    await commitAll(dir, `${o.title}\n\nRequested in Slack by ${o.userId}`);
    await github.push(dir, branch);
    const prNumber = await github.openPr(app.repo, branch, o.title, `${o.summary}\n\n파피 \`앱 출시 준비\` 가 만든 PR 이에요. 머지는 Slack [배포] 버튼으로 사람이 결정합니다.`);
    store.updateChange(change.id, { pr_number: prNumber, status: "preview", summary: o.summary });
    await notifier.post(app.slack_channel_id, o.summary, {
      threadTs: o.threadTs,
      blocks: changeBlocks({
        change: store.getChange(change.id)!,
        summary: o.summary,
        prUrl: `https://github.com/${app.repo}/pull/${prNumber}`,
        previewUrl: null,
        previewState: "NONE",
        costUsd: 0,
      }),
    });
    return "opened";
  } catch (err) {
    if (changeId && !store.getChange(changeId)?.pr_number) store.updateChange(changeId, { status: "closed" });
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** main 에 iOS 첫 빌드가 아직 필요한지 (eas.json 은 있는데 ascAppId 가 없음). 못 읽으면 막지 않는다 */
export async function needsFirstIosBuild(deps: Deps, repo: string): Promise<boolean> {
  try {
    const raw = await readMain(deps, repo, "mobile/eas.json");
    return raw ? !JSON.parse(raw).submit?.production?.ios?.ascAppId : false;
  } catch {
    return false;
  }
}

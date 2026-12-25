import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { OpenPr } from "../integrations/github.js";
import { bundleBlocks, settledNote } from "../slack/blocks.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { BACKEND_DEPLOYED, deployEc2Backend } from "./appbackend.js";
import { isAdmin, reviewBlocksMerge, verify } from "./automerge.js";
import { releaseTossBundle } from "./change.js";
import { needsNewBuild, riskyFiles, touches, type PrFile } from "./changerisk.js";
import type { Deps } from "./context.js";
import { lastSuccess, runUpdateNow, startNamedBuild, updateOnPush, updateWorkflow, waitPushUpdate, type Poll } from "./iosbuild.js";
import { iosReviewState } from "./storereview.js";

/**
 * 여러 PR 을 묶어 한 번에 내기 (docs/plans/0040, Evan 2026-12-26).
 * 목록을 먼저 보여 주고(아무것도 바꾸지 않음), 관리자가 [이대로 내기] 를 누르면
 * 하나씩 검사·머지 → 서버 배포 한 번 → 앱 업데이트나 새 빌드 → docs/ops.md 기록 순서로 이어서 한다.
 */

/** "지금까지 한 거 내줘", "오늘 한 거 다 배포해줘", "PR 모아서 내줘", "출시 묶음" */
export function isBundleRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length > 45 || /(하지\s*마|말고|말아|어떻게|기능|화면|버튼|\?)/.test(t)) return false;
  const go = /(내\s*(줘|주세요|자|보내)|내보내|배포|출시|올려|머지)/;
  if (/^(출시|배포)\s*묶음/.test(t)) return true;
  if (!go.test(t)) return false;
  return (
    /(지금까지|여태|그동안|오늘)\s*(한|만든|작업한|고친|바꾼)\s*(거|것|작업|변경)/.test(t) ||
    /(한|만든|작업한|고친|바꾼)\s*(거|것)(들)?(을|를)?\s*(다|전부|모두|한\s*번에)/.test(t) ||
    /(PR|피알|변경)(들|을|를)*\s*(다|전부|모두)?\s*(묶어서?|모아서?|한\s*번에)/i.test(t)
  );
}

/** "145번은 보류해줘" → on, "145번 보류 풀어줘" → off. 번호가 없으면 numbers 가 비어 있다 */
export function parseHoldRequest(text: string): { on: boolean; numbers: number[] } | null {
  const t = text.replace(/\s+/g, " ").trim().replace(/[.!~]+$/, "");
  const m = t.match(/^((?:(?:PR|피알)?\s*#?\d{1,6}\s*번?\s*(?:PR|피알)?\s*(?:은|는|을|를|이랑|랑|하고|과|와|,)?\s*)*)(?:이\s*PR\s*(?:은|는)?\s*)?(?:일단\s*)?보류(?:를|는)?\s*(해|하자|해줘|해 줘|해 주세요|해주세요|시켜줘|풀어|풀어줘|풀어 줘|풀어 주세요|풀어주세요|해제|해제해줘|해제해 줘|취소해줘|취소해 줘)$/i);
  if (!m) return null;
  return { on: !/^(풀|해제|취소)/.test(m[2]), numbers: [...new Set((m[1].match(/\d+/g) ?? []).map(Number))] };
}

/**
 * 제목 앞 [ ] 표시로 지금 머지하면 안 되는 PR 인지. `[심사후 머지]`, `[보류]` 는 멈추고, `[머지 후 새 AAB 필요]` 는 넘긴다.
 */
export function holdMark(title: string): string | null {
  let rest = title.trim();
  for (let m = rest.match(/^\[([^\]]+)\]\s*/); m; m = rest.match(/^\[([^\]]+)\]\s*/)) {
    const tag = m[1].trim();
    rest = rest.slice(m[0].length);
    if (/^(머지|병합|배포)\s*(후|뒤|하고)/.test(tag)) continue;
    if (/(보류|금지|대기|wip|draft|hold|머지|병합|배포|merge)/i.test(tag) || /(심사|출시|승인|통과).*(후|뒤|끝|다음)/.test(tag)) return `[${tag}]`;
  }
  return null;
}

const HOLD = "[보류]";

export async function setHold(deps: Deps, app: AppRecord, threadTs: string, req: { on: boolean; numbers: number[] }): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  try {
    const open = await deps.github.listOpenPrs(app.repo);
    let numbers = req.numbers;
    if (!numbers.length) {
      const here = deps.store.getOpenChangeByThread(app.id, threadTs)?.pr_number;
      const held = open.filter((p) => p.title.trim().startsWith(HOLD));
      numbers = here ? [here] : !req.on && held.length === 1 ? [held[0].number] : [];
    }
    if (!numbers.length) return void (await say("몇 번 PR 인지 알려 주세요. 예: `@파피 145번 보류해줘`"));
    const lines: string[] = [];
    for (const n of numbers) {
      const pr = open.find((p) => p.number === n);
      if (!pr) {
        lines.push(`열린 PR 중에 #${n} 이 없어요.`);
        continue;
      }
      const has = pr.title.trim().startsWith(HOLD);
      if (has !== req.on) await deps.github.renamePr(app.repo, n, req.on ? `${HOLD} ${pr.title}` : pr.title.trim().slice(HOLD.length).trim());
      const other = req.on ? null : holdMark(pr.title.trim().slice(has ? HOLD.length : 0));
      lines.push(req.on ? `⏸ PR #${n} 을 보류했어요. 묶어서 낼 때 빠져요.` : `▶️ PR #${n} 의 보류를 풀었어요.${other ? ` 제목의 ${plain(other)} 표시는 그대로라 아직 묶음에서 빠져요.` : ""}`);
    }
    await say(lines.join("\n"));
  } catch (err) {
    console.error("[bundle]", err);
    await say(`⚠️ PR 제목을 바꾸지 못했어요: ${describeError(err).split("\n")[0].slice(0, 300)}`);
  }
}

const plain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "'");

interface BundlePr extends OpenPr {
  files: PrFile[];
  risks: string[];
}

/** 아직 안 나간 main 변경. base 를 모르면 undefined */
interface Unshipped {
  commits: string[];
  files: PrFile[];
  capped: boolean;
}

export interface Bundle {
  include: BundlePr[];
  exclude: Array<{ number: number; title: string; why: string }>;
  /** 마지막 서버 배포 뒤 */
  server?: Unshipped;
  /** 마지막 앱 빌드·업데이트 뒤 */
  app?: Unshipped;
  /** 마지막 앱 빌드 뒤 (새 빌드가 필요한지) */
  build?: Unshipped;
  onPush: "none" | "android" | "all";
  updates: { exists: boolean; choosesPlatform: boolean };
  review: Awaited<ReturnType<typeof iosReviewState>>;
}

export async function planBundle(deps: Deps, app: AppRecord): Promise<Bundle> {
  const since = async (sha: string | undefined | null): Promise<Unshipped | undefined> => (sha ? deps.github.changesSince(app.repo, sha).catch(() => undefined) : undefined);
  const [prs, build, shipped, onPush, updates, review] = await Promise.all([
    deps.github.listOpenPrs(app.repo),
    lastSuccess(deps, app.repo, ["ios", "android"]).catch(() => undefined),
    lastSuccess(deps, app.repo, ["ios", "android", "ota"]).catch(() => undefined),
    updateOnPush(deps, app.repo),
    updateWorkflow(deps, app.repo),
    iosReviewState(deps, app),
  ]);
  const include: BundlePr[] = [];
  const exclude: Bundle["exclude"] = [];
  for (const pr of prs) {
    const why = skipReason(deps, app, pr);
    if (why) {
      exclude.push({ number: pr.number, title: pr.title, why });
      continue;
    }
    const files = await deps.github.prFiles(app.repo, pr.number);
    if (onPush === "all" && review.state !== "clear" && touches(files, "mobile")) {
      exclude.push({ number: pr.number, title: pr.title, why: "이 레포는 머지하면 iOS 앱도 바로 바뀌는데, 심사 중이거나 심사 상태를 확인하지 못했어요" });
      continue;
    }
    include.push({ ...pr, files, risks: riskyFiles(files) });
  }
  return { include, exclude, server: await since(app.deployed_sha), app: await since(shipped?.sha), build: await since(build?.sha), onPush, updates, review };
}

function skipReason(deps: Deps, app: AppRecord, pr: OpenPr): string | null {
  const mark = holdMark(pr.title);
  if (mark) return `제목에 ${mark} 표시가 있어요`;
  if (pr.draft) return "초안 PR 이에요";
  if (pr.fork) return "다른 레포에서 온 PR 이에요";
  if (pr.base !== "main") return `main 이 아니라 \`${pr.base}\` 로 가는 PR 이에요`;
  if (deps.store.getChangeByPr(app.id, pr.number)?.status === "running") return "파피가 아직 고치는 중이에요";
  return null;
}

interface Steps {
  /** yes: 배포, unlinked: 바뀌었는데 파피가 못 올림, no: 바뀐 것 없음 */
  server: "yes" | "unlinked" | "no";
  app: "build" | "update" | "no";
}

/** 머지할(머지한) PR 과 아직 안 나간 변경으로 할 일을 정한다 */
export function stepsFor(app: Pick<AppRecord, "backend_host" | "deployed_sha">, b: Pick<Bundle, "server" | "app" | "build">, merged: PrFile[]): Steps {
  const has = (u: Unshipped | undefined, dir: string) => Boolean(u && (u.capped || touches(u.files, dir)));
  const backend = touches(merged, "backend") || has(b.server, "backend");
  const linked = app.backend_host === "ec2";
  const mobile = touches(merged, "mobile") || has(b.app, "mobile");
  // 앱 설정이 바뀐 뒤 새 빌드가 없었으면, 그 뒤의 업데이트는 깔린 앱에 닿지 않는다
  const native = needsNewBuild(merged) || Boolean(b.build && needsNewBuild(b.build.files));
  return {
    // 파피가 올린 기록이 없으면(처음) 무엇이 나갔는지 몰라 한 번 올린다
    server: linked ? (backend || !app.deployed_sha ? "yes" : "no") : backend ? "unlinked" : "no",
    app: mobile ? (native ? "build" : "update") : "no",
  };
}

function iosLine(b: Bundle): string {
  if (b.review.state === "busy") return `iOS 는 ${b.review.note}이라 보내지 않아요`;
  if (b.review.state === "unknown") return `iOS 는 심사 상태를 확인하지 못해 보내지 않아요 (${b.review.why})`;
  return "iOS 에도 보내요";
}

/** 목록 글. Slack 한 칸(2900자)에 맞게 나눈다 */
export function bundleText(app: AppRecord, b: Bundle): string[] {
  const link = (n: number) => `<https://github.com/${app.repo}/pull/${n}|#${n}>`;
  const s = stepsFor(app, b, b.include.flatMap((p) => p.files));
  const lines = [`📦 *${app.name}* 묶어서 내기`];
  lines.push("", `*넣을 PR ${b.include.length}개*`);
  for (const p of b.include) lines.push(`• ${link(p.number)} ${plain(p.title).slice(0, 120)}${p.risks.length ? `\n   ⚠️ ${p.risks.map((r) => plain(r)).join(", ").slice(0, 300)}` : ""}`);
  if (!b.include.length) lines.push("없어요.");
  if (b.exclude.length) {
    lines.push("", `*뺄 PR ${b.exclude.length}개*`);
    for (const p of b.exclude) lines.push(`• ${link(p.number)} ${plain(p.title).slice(0, 120)}\n   ${plain(p.why)}`);
  }
  const left = (label: string, u: Unshipped | undefined, dir: string, none: string) => {
    if (!u) return lines.push(`• ${label}: ${none}`);
    if (!u.capped && !touches(u.files, dir)) return lines.push(`• ${label}: 없어요`);
    lines.push(`• ${label}: 커밋 ${u.commits.length}개 뒤처져 있어요 (${u.commits.slice(-3).map((c) => plain(c).slice(0, 70)).join(" / ")}${u.commits.length > 3 ? " …" : ""})`);
  };
  lines.push("", "*머지됐지만 아직 안 나간 변경*");
  left("서버", b.server, "backend", app.backend_host === "ec2" ? "파피가 올린 기록이 없어 몰라요" : "파피가 배포하지 않는 서버라 몰라요");
  left("앱", b.app, "mobile", "앱을 올린 기록이 없어 몰라요");

  const steps: string[] = [];
  if (b.include.length) steps.push(`PR ${b.include.length}개를 하나씩 검사하고 머지해요. 검사에 떨어지거나 충돌하면 그 PR 만 빼고 계속해요.`);
  if (b.include.length && app.vercel_project_id) steps.push("웹은 머지하면 저절로 배포돼요.");
  if (s.server === "yes") steps.push("서버를 한 번 배포해요. 실패하면 거기서 멈춰요.");
  if (s.server === "unlinked") steps.push("서버 코드가 바뀌었는데 파피에 연결되지 않은 서버라 배포하지 못해요. 서버를 직접 올려야 하고, 그 전에는 앱도 보내지 않아요. (`@파피 백엔드 연결 <포트>` 를 한 번 하면 다음부터 돼요)");
  if (s.app === "update") {
    if (b.onPush !== "none") steps.push(`앱 업데이트는 머지하는 순간 서버보다 먼저 나가요 (${b.onPush === "android" ? "안드로이드" : "안드로이드, iOS"}).${b.onPush === "android" ? ` ${iosLine(b)}.` : ""}`);
    else if (!b.updates.exists) steps.push("앱 업데이트 워크플로가 없어 앱은 새 빌드로만 바꿀 수 있어요. `@파피 앱 빌드해줘` 로 따로 올려 주세요.");
    else if (b.review.state !== "clear" && !b.updates.choosesPlatform) steps.push(`앱 업데이트를 안드로이드에만 보낼 수 없는 레포라 미뤄요. ${iosLine(b)}.`);
    else steps.push(`앱 업데이트를 보내요: 안드로이드. ${iosLine(b)}.`);
  }
  if (s.app === "build") steps.push("권한이나 라이브러리가 바뀌어 업데이트 대신 안드로이드와 iOS 를 새로 빌드해요. 심사 대기 중이면 새 빌드가 준비된 뒤 바꿀지 따로 물어봐요.");
  steps.push("무엇이 나갔는지 `docs/ops.md` 에 적어요.");
  lines.push("", "*할 일 순서*", ...steps.map((x, i) => `${i + 1}. ${x}`));
  return chunk(lines);
}

function chunk(lines: string[]): string[] {
  const out: string[] = [];
  let cur = "";
  for (const l of lines) {
    if (cur && cur.length + l.length + 1 > 2800) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) out.push(cur);
  return out;
}

const TTL_MS = 6 * 60 * 60 * 1000;
/** 버튼을 기다리는 목록. 봇이 재시작되면 만료된다 */
const pending = new Map<string, { appId: number; bundle: Bundle; at: number }>();

/** 목록을 보여 준다. 읽기만 한다. 버튼은 관리자가 말했을 때만 */
export async function offerBundle(deps: Deps, app: AppRecord, threadTs: string, { admin }: { admin: boolean }): Promise<void> {
  const say = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  try {
    const bundle = await planBundle(deps, app);
    const s = stepsFor(app, bundle, bundle.include.flatMap((p) => p.files));
    const work = bundle.include.length > 0 || s.server === "yes" || (s.app !== "no" && s.server !== "unlinked");
    const parts = bundleText(app, bundle);
    if (!work) parts.push("지금 낼 것이 없어요.");
    else if (!admin) parts.push("내기는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
    let id: string | undefined;
    if (work && admin) {
      for (const [k, p] of pending) if (Date.now() - p.at > TTL_MS) pending.delete(k);
      pending.set((id = randomUUID()), { appId: app.id, bundle, at: Date.now() });
    }
    await say(`${app.name} 묶어서 내기: 넣을 PR ${bundle.include.length}개, 뺄 PR ${bundle.exclude.length}개`, bundleBlocks(parts, id));
  } catch (err) {
    console.error("[bundle]", err);
    await say(`⚠️ 낼 것을 정리하지 못했어요: ${describeError(err).split("\n")[0].slice(0, 300)}`);
  }
}

/** [이대로 내기] (관리자). 머지와 서버는 앱 작업 줄 안에서, 오래 걸리는 앱 업데이트·빌드는 밖에서 */
export async function runBundle(deps: Deps, id: string, userId: string, at: { ts: string; threadTs: string }, poll: Poll = {}): Promise<void> {
  if (!isAdmin(deps, userId)) throw new Error("묶어서 내기는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
  const p = pending.get(id);
  pending.delete(id);
  const app = p && deps.store.getApp(p.appId);
  if (!p || !app || Date.now() - p.at > TTL_MS) throw new Error("이 버튼은 만료됐어요. `@파피 지금까지 한 거 내줘` 로 다시 요청해 주세요.");
  const channel = app.slack_channel_id;
  const say = (t: string) => deps.notifier.post(channel, t, { threadTs: at.threadTs });
  await deps.notifier.update(channel, at.ts, "묶어서 내기", settledNote(`📦 <@${userId}> 님이 묶어서 내기를 시작했어요 (PR ${p.bundle.include.map((x) => `#${x.number}`).join(", ") || "없음"}).`));
  try {
    const merged = await deps.queue.run(app.slug, () => mergeAndDeploy(deps, app, p.bundle, userId, at.threadTs));
    if (!merged) return;
    const web = app.vercel_project_id && merged.sha ? await deps.vercel.waitForCommit(app.vercel_project_id, merged.sha).catch(() => null) : undefined;
    const done = [
      merged.prs.length ? `PR ${merged.prs.map((n) => `#${n}`).join(", ")} 머지` : "새로 머지한 PR 없음",
      ...(web !== undefined ? [web?.state === "READY" ? "웹 배포됨" : `웹 배포 확인 필요(${web?.state ?? "Vercel 에서 찾지 못함"})`] : []),
      merged.server,
      await shipApp(deps, app, p.bundle, merged, userId, at.threadTs, poll),
    ];
    const recorded = await recordOps(deps, app, done.join(". ")).then(
      (n) => `\`docs/ops.md\` 에 적었어요 (PR #${n}).`,
      (err: unknown) => (console.error("[bundle] 기록", err), `⚠️ \`docs/ops.md\` 에는 적지 못했어요: ${describeError(err).split("\n")[0].slice(0, 200)}`),
    );
    await say(`📦 <@${userId}> 묶어서 내기가 끝났어요.\n${[...done, ...merged.skipped].map((x) => `• ${x}`).join("\n")}\n${recorded}`);
  } catch (err) {
    console.error("[bundle]", err);
    await say(`⚠️ 묶어서 내다가 오류로 멈췄어요: ${describeError(err).split("\n")[0].slice(0, 300)}\n\`@파피 지금까지 한 거 내줘\` 라고 하면 남은 것부터 다시 보여 드려요.`);
  }
}

interface Merged {
  prs: number[];
  files: PrFile[];
  /** 마지막 머지 커밋 */
  sha?: string;
  /** 앱 코드를 바꾼 마지막 머지 커밋 */
  mobileSha?: string;
  skipped: string[];
  steps: Steps;
  server: string;
}

async function mergeAndDeploy(deps: Deps, app: AppRecord, bundle: Bundle, userId: string, threadTs: string): Promise<Merged | null> {
  const channel = app.slack_channel_id;
  const say = (t: string) => deps.notifier.post(channel, t, { threadTs });
  const out: Merged = { prs: [], files: [], skipped: [], steps: { server: "no", app: "no" }, server: "" };
  const total = bundle.include.length;
  const progress = total ? await say(`🧪 PR ${total}개를 하나씩 검사하고 머지할게요…`) : undefined;
  let last: { id: number; pr_number: number; request: string; slack_thread_ts: string } | undefined;
  for (const [i, pr] of bundle.include.entries()) {
    await deps.notifier.update(channel, progress!, `🧪 PR #${pr.number} 검사 중이에요 (${i + 1}/${total}). 머지한 PR: ${out.prs.map((n) => `#${n}`).join(", ") || "아직 없음"}`).catch(() => undefined);
    const why = await mergeOne(deps, app, pr).catch((err: unknown) => (console.error(`[bundle] #${pr.number}`, err), describeError(err).split("\n")[0].slice(0, 300)));
    if (typeof why === "string") {
      out.skipped.push(`PR #${pr.number} 은 뺐어요: ${why}`);
      await say(`⏭ PR #${pr.number} 은 빼고 계속할게요. ${why}`);
      continue;
    }
    // '되돌려줘' 가 이 머지를 찾을 수 있게 기록한다. 파피가 만들지 않은 PR 이면 기록을 새로 만든다
    let change = deps.store.getChangeByPr(app.id, pr.number);
    if (!change) {
      change = deps.store.createChange({ app_id: app.id, slack_thread_ts: threadTs, requested_by: userId, request: pr.title, branch: pr.branch });
      deps.store.updateChange(change.id, { pr_number: pr.number });
    }
    deps.store.markMerged(change.id, why.sha);
    last = { id: change.id, pr_number: pr.number, request: pr.title, slack_thread_ts: threadTs };
    out.prs.push(pr.number);
    out.files.push(...pr.files);
    out.sha = why.sha;
    if (touches(pr.files, "mobile")) out.mobileSha = why.sha;
  }
  if (progress) await deps.notifier.update(channel, progress, `✅ PR ${out.prs.length}/${total}개를 머지했어요${out.prs.length ? `: ${out.prs.map((n) => `#${n}`).join(", ")}` : ""}.`).catch(() => undefined);
  if (last && out.sha) await releaseTossBundle(deps, app, last, out.sha);

  out.steps = stepsFor(app, bundle, out.files);
  if (out.steps.server === "no") out.server = "서버는 바뀐 것 없음";
  if (out.steps.server === "unlinked") out.server = "서버는 배포하지 못함(파피에 연결 안 됨)";
  if (out.steps.server !== "yes") return out;
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `bundle-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    const sha = await deps.github.headSha(dir);
    const note = await deployEc2Backend(deps.config, app, dir);
    if (note) await say(note);
    if (note && !note.startsWith(BACKEND_DEPLOYED)) {
      await say(`⛔ 서버가 새 버전으로 바뀌지 않아 여기서 멈췄어요. 앱은 보내지 않았어요.${out.prs.length ? ` 머지는 끝났어요: ${out.prs.map((n) => `#${n}`).join(", ")}.` : ""}${out.mobileSha && bundle.onPush !== "none" ? " 다만 이 레포는 머지할 때 앱 업데이트가 이미 시작됐어요." : ""} 고친 뒤 \`@파피 지금까지 한 거 내줘\` 라고 하면 이어서 내요.`);
      return null;
    }
    deps.store.updateApp(app.id, { deployed_sha: sha });
    out.server = note ? `서버 배포됨(main ${sha.slice(0, 7)})` : "서버는 올릴 코드가 없음";
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 한 PR 을 지금 main 에 합쳐 검사하고 머지한다. 못 하면 이유 */
async function mergeOne(deps: Deps, app: AppRecord, pr: BundlePr): Promise<string | { sha: string }> {
  const now = await deps.github.getPr(app.repo, pr.number);
  if (now.state !== "open") return now.merged ? "이미 머지돼 있어요" : "이미 닫혀 있어요";
  if (now.headSha !== pr.headSha) return "목록을 본 뒤 새 커밋이 올라왔어요";
  const mark = now.draft ? "초안" : holdMark(now.title);
  if (mark) return `목록을 본 뒤 ${plain(mark)} 표시가 붙었어요`;
  const review = await reviewBlocksMerge(deps, app, pr.files);
  if (review) return review;
  const change = deps.store.getChangeByPr(app.id, pr.number);
  if (change?.status === "running") return "파피가 고치는 중이에요";
  const failed = await verify(deps, app, { id: change?.id ?? pr.number, branch: pr.branch, preview_url: change?.preview_url ?? null }, pr.headSha, pr.files);
  if (failed) return failed;
  // 검사하는 동안 새 커밋이 올라오면 GitHub 가 거절한다
  return { sha: await deps.github.mergePr(app.repo, pr.number, pr.headSha) };
}

/** 앱을 내보내고 결과를 한 줄로 */
async function shipApp(deps: Deps, app: AppRecord, bundle: Bundle, merged: Merged, userId: string, threadTs: string, poll: Poll): Promise<string> {
  if (merged.steps.app === "no") return "앱은 바뀐 것 없음";
  if (merged.steps.server === "unlinked") return bundle.onPush !== "none" && merged.mobileSha ? "앱 업데이트는 머지할 때 시작됨(서버보다 먼저)" : "앱은 서버를 올린 뒤에 보내야 해서 보내지 않음";
  const place = { repo: app.repo, channel: app.slack_channel_id, threadTs };
  // 심사 중이면 지켜보기도 시작해, 새 빌드가 준비되면 바꿀지 묻는다
  const review = await iosReviewState(deps, app, threadTs);
  if (merged.steps.app === "build") {
    const names = { android: "안드로이드", ios: "iOS" } as const;
    const results = await Promise.all((["android", "ios"] as const).map(async (key) => ({ key, ok: (await startNamedBuild(deps, app, threadTs, key, userId, poll)).ok })));
    return `새 빌드: ${results.map((r) => `${names[r.key]} ${r.ok ? "완료" : "못 함"}`).join(", ")}`;
  }
  const iosWhy = review.state === "busy" ? "iOS 는 심사 중이라 안 보냄" : review.state === "unknown" ? "iOS 는 심사 상태를 몰라 안 보냄" : "";
  let first = "";
  if (bundle.onPush !== "none" && merged.mobileSha) {
    const result = await waitPushUpdate(deps, app.repo, merged.mobileSha, poll);
    first = result === "success" ? "보냄" : `확인 필요(${result ?? "실행을 찾지 못함"})`;
    if (bundle.onPush === "all") return `앱 업데이트 ${first}`;
    if (iosWhy) return `안드로이드 앱 업데이트 ${first}, ${iosWhy}`;
  }
  const { exists, choosesPlatform } = bundle.updates;
  if (!exists) return "앱 업데이트 워크플로가 없어 앱은 보내지 않음";
  if (iosWhy && !choosesPlatform) {
    if (review.state === "busy") deps.store.updateApp(app.id, { update_pending: threadTs });
    return `앱 업데이트 미룸(${iosWhy}, 안드로이드에만 보낼 수 없는 레포)`;
  }
  const r = await runUpdateNow(deps, place, userId, poll, iosWhy ? "android" : "all");
  return `앱 업데이트(${iosWhy ? "안드로이드" : "안드로이드, iOS"}) ${r?.ok ? "보냄" : "확인 필요"}${iosWhy ? `, ${iosWhy}` : ""}`;
}

const OPS = "docs/ops.md";
const OPS_HEAD = "## 파피가 낸 기록";

/** 기록 줄을 맨 위에 넣고 최근 10개만 남긴다 */
export function addOpsLine(doc: string, line: string): string {
  const lines = doc.trimEnd().split("\n");
  const at = lines.findIndex((l) => l.trim() === OPS_HEAD);
  if (at < 0) return `${lines.join("\n")}\n\n${OPS_HEAD}\n\n${line}\n`;
  let end = lines.findIndex((l, i) => i > at && /^##? /.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(at + 1, end).filter((l) => l.trim());
  const rest = lines.slice(end);
  return `${[...lines.slice(0, at + 1), "", line, ...body.slice(0, 9), ...(rest.length ? ["", ...rest] : [])].join("\n")}\n`;
}

/** docs/ops.md 만 바꾸는 PR 을 만들어 바로 머지한다 (main 에 직접 push 하지 않는다) */
export async function recordOps(deps: Deps, app: AppRecord, what: string): Promise<number> {
  const [owner, repo] = app.repo.split("/");
  const gh = deps.github.octokit;
  const { data: ref } = await gh.git.getRef({ owner, repo, ref: "heads/main" });
  const file = await gh.repos.getContent({ owner, repo, path: OPS, ref: ref.object.sha }).then(
    ({ data }) => ("content" in data ? { sha: data.sha, text: Buffer.from(data.content, "base64").toString("utf8") } : undefined),
    (err: { status?: number }) => {
      if (err.status === 404) return undefined;
      throw err;
    },
  );
  const when = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
  const text = addOpsLine(file?.text ?? `# ${app.name} 운영 상태`, `- ${when} KST: ${what}.`);
  const branch = `pipeline/ops-${Date.now()}`;
  await gh.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha: ref.object.sha });
  const message = "docs: 파피가 낸 기록";
  const { data: put } = await gh.repos.createOrUpdateFileContents({ owner, repo, path: OPS, branch, message, content: Buffer.from(text).toString("base64"), sha: file?.sha });
  const n = await deps.github.openPr(app.repo, branch, message, `파피가 관리자 요청으로 낸 결과를 \`${OPS}\` 에 적습니다.\n\n${what}.`);
  await deps.github.mergePr(app.repo, n, put.commit.sha);
  return n;
}

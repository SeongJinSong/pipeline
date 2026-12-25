import { access, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AscClient, AscResource } from "../integrations/appstoreconnect.js";
import { appApiUrl } from "../config.js";
import { reviewStatusBlocks, reviewSwapBlocks, settledNote } from "../slack/blocks.js";
import type { AppRecord, StoreReviewRecord } from "../store.js";
import { isAdmin } from "./automerge.js";
import { recordOps } from "./bundle.js";
import type { Deps } from "./context.js";
import { checkStore, SHOTS_DIR, STORE_FILE, type StoreCheck } from "./store.js";
import { ascAppIdOf, ascError, ascPreflight, checkText, listSubmissions, listVersions, permissionProblems, sendSubmission, stateKo, versionState } from "./storereview.js";
import { keysClient, listBuilds, selectBuild, shotsState, syncScreenshots, syncStore, type BuildChoice, type Clicked } from "./storesync.js";

/**
 * 심사 대기 중인 빌드를 새 빌드로 바꾼다 (docs/plans/0040, Evan 2026-12-26).
 * 새 빌드·글·스크린샷을 먼저 보여 주고, 관리자가 [이 빌드로 심사 바꾸기] 를 누르면 취소 → 교체 → 다시 제출을 이어서 한다.
 * 애플이 심사를 시작했거나 승인했으면 바꾸지 않는다.
 */

/** "심사 빌드 바꿔줘", "심사 중인 빌드 새 걸로 교체해줘" */
export function isReviewSwapRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= 45 && /심사/.test(t) && /빌드/.test(t) && /(바꿔|바꾸자|교체|갈아)/.test(t) && !/(하지\s*마|말고|바꾸지|어떻게|\?)/.test(t);
}

const attr = (r: AscResource | undefined, k: string) => r?.attributes?.[k];
const one = (d: AscResource | AscResource[] | null | undefined) => (Array.isArray(d) ? d[0] : (d ?? undefined));
const plain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const exists = (p: string) => access(p).then(() => true, () => false);

async function attachedBuild(c: AscClient, versionId: string): Promise<string> {
  const b = one((await c.get(`/v1/appStoreVersions/${versionId}/build`)).data);
  return String(attr(b, "version") ?? "");
}

/** 붙어 있는 빌드보다 번호가 큰, 같은 버전의 최신 빌드 */
async function newerBuild(c: AscClient, ascAppId: string, version: string, current: string): Promise<BuildChoice | undefined> {
  return (await listBuilds(c, ascAppId))
    .filter((b) => b.version === version && Number(b.number) > Number(current || 0))
    .sort((a, b) => Number(b.number) - Number(a.number))[0];
}

/** 레포의 store/ 로 심사를 바꿀 수 있는지. 못 바꾸는 이유들 */
async function repoProblems(dir: string, check: StoreCheck): Promise<string[]> {
  const out: string[] = [];
  if (!check.info && (await exists(join(dir, STORE_FILE)))) out.push(`\`${STORE_FILE}\` 에 고칠 곳이 있어요 (\`@파피 스토어 제출 준비해줘\` 로 확인)`);
  for (const f of check.shots) if (f.bad.length) out.push(`\`${SHOTS_DIR}/${f.folder}\` 스크린샷 크기가 맞지 않아요: ${f.bad.join(", ")}`);
  out.push(...permissionProblems(JSON.parse(await readFile(join(dir, "mobile/app.json"), "utf8").catch(() => "{}"))));
  return out;
}

async function withRepo<T>(deps: Deps, app: AppRecord, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `review-swap-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 관리자가 말했을 때. 바꿀 수 없으면 이유를 알린다 */
export async function offerReviewSwap(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  try {
    const ascAppId = await ascAppIdOf(deps, app);
    if (!ascAppId) return void (await say("`mobile/eas.json` 에 App Store Connect 앱 번호가 없어 심사를 볼 수 없어요."));
    const c = await keysClient(deps, ascAppId);
    const versions = await listVersions(c, ascAppId);
    const v = versions.find((x) => versionState(x) === "WAITING_FOR_REVIEW");
    if (!v) return void (await say(`심사 대기 중인 빌드가 없어서 바꾸지 않았어요. 지금 상태: ${versions[0] ? stateKo(versionState(versions[0])) : "버전 없음"}.`));
    const current = await attachedBuild(c, v.id);
    const version = String(attr(v, "versionString") ?? "");
    const next = await newerBuild(c, ascAppId, version, current);
    if (!next) return void (await say(`심사 대기 중인 빌드 ${current} 보다 새 빌드가 아직 없어요. 방금 올렸으면 애플 처리가 끝난 뒤(보통 5~15분) 다시 말해 주세요.`));
    await postCard(deps, app, threadTs, { ascAppId, versionId: v.id, version, current, next });
  } catch (err) {
    console.error("[review-swap]", err);
    await say(`⚠️ 심사 빌드를 확인하지 못했어요: ${ascError(err)}`);
  }
}

/** 지켜보는 심사에 더 새 빌드가 올라왔으면 빌드마다 한 번만 카드를 띄운다 (pollStoreReviews 에서) */
export async function offerNewBuild(deps: Deps, c: AscClient, rec: StoreReviewRecord): Promise<void> {
  const app = deps.store.getApp(rec.app_id);
  if (!app) return;
  const current = await attachedBuild(c, rec.version_id);
  const next = await newerBuild(c, rec.asc_app_id, rec.version_string, current);
  if (!next || next.number === rec.offered_build) return;
  await postCard(deps, app, rec.thread_ts, { ascAppId: rec.asc_app_id, versionId: rec.version_id, version: rec.version_string, current, next });
  deps.store.updateStoreReview(rec.id, { offered_build: next.number });
}

async function postCard(
  deps: Deps,
  app: AppRecord,
  threadTs: string,
  o: { ascAppId: string; versionId: string; version: string; current: string; next: BuildChoice },
): Promise<void> {
  await withRepo(deps, app, async (dir) => {
    const check = await checkStore(dir);
    const problems = await repoProblems(dir, check);
    const sha = await deps.github.headSha(dir);
    const shots = check.shots.filter((f) => f.ok.length && !f.bad.length);
    const parts = [
      `🔁 *심사 빌드 바꾸기* · 버전 ${o.version}\n지금 심사 대기: 빌드 ${o.current || "?"}\n새 빌드: *${o.next.number}* (${o.next.uploaded} UTC 업로드)`,
      check.info
        ? `*심사 메모* (\`${STORE_FILE}\`)\n${plain(check.info.review.notes ?? "").slice(0, 2600) || "비어 있어요"}`
        : `레포에 \`${STORE_FILE}\` 이 없어서 설명과 심사 메모는 지금 App Store Connect 에 있는 것을 그대로 둬요.`,
      shots.length ? `*스크린샷*: ${shots.map((f) => `${f.folder} ${f.ok.length}장`).join(", ")} (레포 main 과 같게 맞춰요)` : "*스크린샷*: 레포에 없어 지금 것을 그대로 둬요.",
      problems.length
        ? `⛔ 먼저 고칠 것이 있어요.\n${problems.map((p) => `• ${p}`).join("\n")}`
        : "누르면 지금 제출을 취소하고, 빌드와 글, 스크린샷을 바꾼 뒤 다시 제출해요. 대기 순서는 처음부터예요. 개인정보 라벨과 연령 등급이 새 기능과 맞는지는 App Store Connect 에서 봐 주세요.",
    ];
    const first = shots[0];
    if (first && deps.notifier.upload) {
      const files = await Promise.all(first.ok.slice(0, 10).map(async (n) => ({ name: n, title: n, data: await readFile(join(dir, SHOTS_DIR, first.folder, n)) })));
      await deps.notifier.upload(app.slack_channel_id, threadTs, files, `새로 낼 스크린샷 (${first.folder})`).catch((err: unknown) => console.error("[review-swap] 스크린샷 올리기", err));
    }
    const value = problems.length ? undefined : [app.id, o.ascAppId, o.versionId, o.next.id, o.next.number, sha].join(":");
    await deps.notifier.post(app.slack_channel_id, `심사 빌드를 ${o.next.number} 로 바꿀까요?`, { threadTs, blocks: reviewSwapBlocks(parts, value) });
  });
}

const running = new Set<string>();
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** [이 빌드로 심사 바꾸기] (관리자, 확인 창). 중간에 멈췄을 때 다시 누르면 이어서 한다 */
export async function runReviewSwap(deps: Deps, value: string, userId: string, at: Clicked, sleep = defaultSleep): Promise<void> {
  if (!isAdmin(deps, userId)) throw new Error("심사 빌드 바꾸기는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
  const [id, ascAppId, versionId, buildId, number, sha] = value.split(":");
  const app = deps.store.getApp(Number(id));
  if (!app || !sha) throw new Error("모르는 버튼이에요. `@파피 심사 빌드 바꿔줘` 를 다시 해 주세요.");
  if (running.has(ascAppId)) throw new Error("이미 심사 빌드를 바꾸는 중이에요.");
  running.add(ascAppId);
  const say = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs: at.threadTs, blocks });
  let canceled = false;
  try {
    const c = await keysClient(deps, ascAppId);
    const read = async () => {
      const v = (await listVersions(c, ascAppId)).find((x) => x.id === versionId);
      return { v, ver: versionState(v), subs: await listSubmissions(c, ascAppId) };
    };
    await withRepo(deps, app, async (dir) => {
      // 취소하기 전에 확인할 수 있는 것은 모두 확인한다
      if ((await deps.github.headSha(dir)) !== sha) throw new Error("카드를 띄운 뒤 main 이 바뀌었어요. `@파피 심사 빌드 바꿔줘` 로 다시 확인해 주세요.");
      const check = await checkStore(dir);
      const problems = await repoProblems(dir, check);
      if (problems.length) throw new Error(problems.join("\n"));
      const build = (await listBuilds(c, ascAppId)).find((b) => b.id === buildId);
      if (!build) throw new Error(`빌드 ${number} 를 쓸 수 없어요 (만료됐거나 더 새 빌드가 많아요). \`@파피 심사 빌드 바꿔줘\` 로 다시 확인해 주세요.`);

      let now = await read();
      const resumable = now.ver === "DEVELOPER_REJECTED" || now.ver === "PREPARE_FOR_SUBMISSION";
      const state = (s: AscResource) => String(attr(s, "state") ?? "");
      if ((now.ver !== "WAITING_FOR_REVIEW" && !resumable) || now.subs.some((s) => state(s) === "IN_REVIEW")) {
        throw new Error(`지금은 바꾸지 않아요. 버전 상태가 '${stateKo(now.ver)}' 예요.`);
      }
      if (!resumable && (await attachedBuild(c, versionId)) === number) throw new Error(`빌드 ${number} 는 이미 심사에 올라가 있어요.`);
      await deps.notifier.update(app.slack_channel_id, at.ts, "심사 빌드 바꾸기", settledNote(`⏳ <@${userId}> 님이 심사 빌드를 ${number} 로 바꾸기 시작했어요.`));

      // 취소 알림이 끼어들지 않게 지켜보기를 먼저 닫는다
      for (const r of deps.store.listWatchedStoreReviews()) if (r.app_id === app.id && r.version_id === versionId) deps.store.updateStoreReview(r.id, { status: "closed" });
      canceled = resumable;
      for (const s of now.subs.filter((x) => state(x) === "WAITING_FOR_REVIEW")) {
        await c.patch(`/v1/reviewSubmissions/${s.id}`, { data: { type: "reviewSubmissions", id: s.id, attributes: { canceled: true } } });
        canceled = true;
      }
      for (let i = 0; ; i++) {
        now = await read();
        const settled = now.ver === "DEVELOPER_REJECTED" || now.ver === "PREPARE_FOR_SUBMISSION";
        if (settled && !now.subs.some((s) => ["WAITING_FOR_REVIEW", "IN_REVIEW", "CANCELING", "COMPLETING"].includes(state(s)))) break;
        if (i >= 40) throw new Error(`애플에서 제출 취소가 아직 끝나지 않았어요 (${stateKo(now.ver)}).`);
        await sleep(5_000);
      }

      const results = check.info
        ? await syncStore(c, {
            ascAppId,
            info: check.info,
            appVersion: check.appVersion,
            privacyPolicyUrl: check.hasBackend ? `${appApiUrl(deps.config, app.slug)}/privacy` : undefined,
            phone: deps.config.ASC_REVIEW_PHONE,
            keepRelease: true,
            dir,
            check,
          }).then((o) => (o.versionId === versionId ? o.results : [...o.results, { label: "버전", ok: false, note: o.stopped ?? "심사하던 버전이 아니에요" }]))
        : await syncScreenshots(c, versionId, dir, check);
      const failed = results.filter((r) => !r.ok);
      if (failed.length) throw new Error(`바꾸지 못한 것이 있어요: ${failed.map((r) => `${r.label}${r.note ? ` (${r.note})` : ""}`).join(", ")}`);
      await selectBuild(c, versionId, buildId);
      for (let i = 0; ; i++) {
        const s = await shotsState(c, versionId);
        if (s === "ready") break;
        if (s === "failed" || i >= 40) throw new Error("애플이 스크린샷 처리를 끝내지 못했어요.");
        await sleep(5_000);
      }

      const pre = await ascPreflight(c, ascAppId);
      const blocks = pre.lines.filter((l) => l.level === "block");
      if (blocks.length) throw new Error(checkText(blocks));
      if (pre.version?.id !== versionId || pre.buildNumber !== number) throw new Error(`버전에 붙은 빌드가 ${pre.buildNumber ?? "없음"} 이에요.`);
      const submissionId = await sendSubmission(c, ascAppId, versionId, pre.reuse?.id);
      const rec = deps.store.watchStoreReview({
        app_id: app.id,
        asc_app_id: ascAppId,
        submission_id: submissionId,
        version_id: versionId,
        version_string: pre.version.string,
        channel_id: app.slack_channel_id,
        thread_ts: at.threadTs,
        last_state: "WAITING_FOR_REVIEW/WAITING_FOR_REVIEW",
      });
      const text = `📮 버전 ${pre.version.string} 심사를 빌드 ${number} 로 바꿔 다시 제출했어요. 상태가 바뀌면 여기에 알려요.`;
      await say(text, reviewStatusBlocks(text, { cancel: String(rec.id) }));
      canceled = false;
      await recordOps(deps, app, `App Store ${pre.version.string} 심사를 빌드 ${number} 로 바꿔 다시 제출함`).catch(async (err: unknown) => {
        console.error("[review-swap] 기록", err);
        await say("⚠️ `docs/ops.md` 에는 적지 못했어요.");
      });
    });
  } catch (err) {
    if (!canceled) throw err;
    console.error("[review-swap]", err);
    const text = `⚠️ *지금은 심사가 취소된 상태예요.* 다시 제출하기 전에 멈췄어요: ${ascError(err)}\n아래 버튼을 다시 누르면 멈춘 곳부터 이어서 해요.`;
    await say(text, reviewSwapBlocks([text], value));
  } finally {
    running.delete(ascAppId);
  }
}

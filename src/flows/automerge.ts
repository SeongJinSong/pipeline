import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEnv } from "../integrations/appsintoss.js";
import type { AppRecord, ChangeRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { exec } from "../util/exec.js";
import { mergeChange } from "./change.js";
import { codeFiles, riskyFiles, touches, type PrFile } from "./changerisk.js";
import type { Deps } from "./context.js";
import { updateOnPush } from "./iosbuild.js";
import { iosReviewState } from "./storereview.js";

/**
 * 관리자가 요청한 변경을 검사·리뷰 통과 뒤 자동으로 머지·배포한다 (docs/plans/0033, Evan 2026-12-24).
 * 하나라도 어긋나면 머지하지 않고 이유를 돌려준다. 그러면 예전처럼 [배포] 버튼을 사람이 누른다.
 */

/** 관리자 목록이 비어 있으면 아무도 관리자로 보지 않는다 (누구나 자동 머지가 되지 않게) */
export function isAdmin(deps: Pick<Deps, "config">, userId: string): boolean {
  return (deps.config.SLACK_ALLOWED_USERS ?? []).includes(userId);
}

/** "PR만 올려줘", "머지는 하지 마", "배포 전에 보여줘": 관리자가 직접 보고 머지하겠다는 말 */
export function wantsHold(request: string): boolean {
  return /(머지|병합|배포|merge|deploy)\s*(은|는|를|을)?\s*(아직\s*)?(하지\s*(마|말)|말고|전에|나중에|내가|직접|보류)|(PR|피알|프리뷰|미리보기)\s*(까지)?만/i.test(request);
}

const EXEC_MS = 10 * 60 * 1000;
const exists = (p: string) => access(p).then(() => true, () => false);

/** 바뀐 폴더마다 돌릴 npm 스크립트. 돌릴 것이 없으면 이유(string) */
export async function planChecks(dir: string, files: PrFile[], previewReady: boolean): Promise<Array<{ dir: string; scripts: string[] }> | string> {
  const roots = new Set<string>();
  for (const f of codeFiles(files)) {
    const top = f.includes("/") ? f.slice(0, f.indexOf("/")) : "";
    roots.add(top && (await exists(join(dir, top, "package.json"))) ? top : "");
  }
  const out: Array<{ dir: string; scripts: string[] }> = [];
  for (const root of roots) {
    const raw = await readFile(join(dir, root, "package.json"), "utf8").catch(() => undefined);
    const has = raw ? ((JSON.parse(raw) as { scripts?: Record<string, string> }).scripts ?? {}) : {};
    let scripts = has.check ? ["check"] : ["typecheck", "test"].filter((s) => has[s] && !/no test specified/.test(has[s]));
    // 웹은 Vercel 프리뷰가 이미 빌드했다
    if (!scripts.length && has.build) scripts = previewReady ? [] : ["build"];
    else if (!scripts.length) return `\`${root || "레포 루트"}\` 에서 돌릴 검사가 없어요`;
    if (scripts.length) out.push({ dir: root, scripts });
  }
  return out;
}

/** PR 을 지금 main 에 합친 상태로 검사한다. 통과하면 null, 아니면 이유 */
export async function verify(deps: Deps, app: AppRecord, change: Pick<ChangeRecord, "id" | "branch" | "preview_url">, sha: string, files: PrFile[]): Promise<string | null> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `verify-${change.id}-${Date.now()}`);
  const home = await mkdtemp(join(tmpdir(), "verify-home-"));
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir, change.branch);
    if ((await deps.github.headSha(dir)) !== sha) return "리뷰한 뒤 브랜치에 새 커밋이 올라왔어요";
    await exec("git", ["fetch", "--depth", "500", "origin", "HEAD"], { cwd: dir });
    const merged = await exec("git", ["merge", "--no-edit", "FETCH_HEAD"], { cwd: dir, allowFail: true });
    if (merged.code !== 0) return "main 과 충돌해요. 이 스레드에서 `@파피 충돌 해결해줘` 라고 하면 이어서 고쳐요";
    // 검사는 레포 코드를 실행한다: .git/config 의 GitHub 토큰을 지우고, 봇 비밀값이 없는 환경에서 돌린다
    await exec("git", ["remote", "remove", "origin"], { cwd: dir });
    const checks = await planChecks(dir, files, Boolean(change.preview_url));
    if (typeof checks === "string") return checks;
    const env = buildEnv(home);
    for (const c of checks) {
      const cwd = join(dir, c.dir);
      const ci = (await exists(join(cwd, "package-lock.json"))) ? "ci" : "install";
      const steps = [[ci, "--no-audit", "--no-fund"], ...c.scripts.map((s) => ["run", s])];
      for (const args of steps) {
        const r = await exec("npm", args, { cwd, env, allowFail: true, timeoutMs: EXEC_MS });
        if (r.code !== 0) {
          const tail = `${r.stdout}\n${r.stderr}`.trim().slice(-900).replace(/`{3,}/g, "'''");
          return `\`${c.dir || "."}\` 의 \`npm ${args.slice(0, 2).join(" ")}\` 가 실패했어요\n\`\`\`${tail}\`\`\``;
        }
      }
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 머지만으로 심사 중인 iOS 앱이 바뀌는 레포인지 (main push 로 앱 업데이트가 도는 워크플로) */
export async function reviewBlocksMerge(deps: Deps, app: AppRecord, files: PrFile[]): Promise<string | null> {
  if (!touches(files, "mobile") || (await updateOnPush(deps, app.repo)) !== "all") return null;
  const review = await iosReviewState(deps, app);
  if (review.state === "clear") return null;
  return review.state === "busy"
    ? "App Store 심사 중인데, 이 레포는 머지하면 iOS 앱도 바로 바뀌어요"
    : `머지하면 iOS 앱도 바로 바뀌는데, 심사 중인지 확인하지 못했어요 (${review.why})`;
}

export type AutoMerge = { kind: "off" } | { kind: "merged" } | { kind: "held"; why: string };

/**
 * 앱 작업 줄 안에서 부른다. sha: 리비가 리뷰한 커밋 (그 커밋 그대로일 때만 머지).
 * off: 자동 머지 대상이 아니다 (꺼짐, 관리자 요청이 아님, 머지하지 말라고 함).
 */
export async function autoMerge(deps: Deps, app: AppRecord, changeId: number, sha: string): Promise<AutoMerge> {
  const change = deps.store.getChange(changeId);
  if (!deps.config.AUTO_MERGE || !change?.auto_ok || change.status !== "preview" || !change.pr_number) return { kind: "off" };
  const channel = app.slack_channel_id;
  const threadTs = change.slack_thread_ts;
  let statusTs: string | undefined;
  try {
    const files = await deps.github.prFiles(app.repo, change.pr_number);
    const risks = riskyFiles(files);
    if (risks.length) return { kind: "held", why: `확인이 필요한 변경이에요: ${risks.join(", ")}` };
    const review = await reviewBlocksMerge(deps, app, files);
    if (review) return { kind: "held", why: review };
    statusTs = await deps.notifier.post(channel, "🧪 검사를 한 번 더 돌리고, 통과하면 바로 머지할게요…", { threadTs });
    const failed = await verify(deps, app, change, sha, files);
    await deps.notifier.update(channel, statusTs, failed ? "🧪 검사를 통과하지 못해 머지하지 않았어요." : "🧪 검사를 통과했어요.").catch(() => undefined);
    if (failed) return { kind: "held", why: failed };
    return (await mergeChange(deps, app, changeId, change.requested_by, { sha, auto: true })) ? { kind: "merged" } : { kind: "held", why: "GitHub 가 머지를 받지 않았어요 (바로 위 메시지)" };
  } catch (err) {
    console.error("[automerge]", err);
    if (deps.store.getChange(changeId)?.status === "merged") {
      // 머지는 됐다: 다시 머지하라고 하지 않는다
      await deps.notifier.post(channel, `⚠️ 머지는 됐는데 그 뒤 배포를 확인하다 오류가 났어요. \`@파피 운영 배포해줘\` 로 다시 올릴 수 있어요.\n\`\`\`${describeError(err).slice(0, 600)}\`\`\``, { threadTs });
      return { kind: "merged" };
    }
    if (statusTs) await deps.notifier.update(channel, statusTs, "🧪 검사를 끝내지 못해 머지하지 않았어요.").catch(() => undefined);
    return { kind: "held", why: `확인하다 오류가 났어요: ${describeError(err).split("\n")[0].slice(0, 300)}` };
  }
}

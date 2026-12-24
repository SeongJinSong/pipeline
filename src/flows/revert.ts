import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { commitAll } from "../integrations/github.js";
import { deployOfferBlocks } from "../slack/blocks.js";
import type { AppRecord, ChangeRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { exec } from "../util/exec.js";
import { verify } from "./automerge.js";
import { mergeChange } from "./change.js";
import { riskyFiles } from "./changerisk.js";
import type { Deps } from "./context.js";
import { openRequestIssue } from "./tracking.js";

/** "되돌려줘", "방금 배포 롤백해줘". "버튼 색 되돌려줘" 처럼 무엇을 말한 것은 보통 요청이다 */
export function isRevertRequest(text: string): boolean {
  const t = text.replace(/[\s.!~]+/g, " ").trim();
  return /^((방금|직전|마지막|아까|이|그)\s*)?((거|것|머지|배포|PR|변경|수정)\s*(한\s*(거|것)\s*)?)?((을|를|은|는)\s*)?((좀|다시)\s*)?(되돌려|되돌리기|롤백|원복|revert)\s*(해|하자)?\s*(줘|주세요|줄래)?$/i.test(t);
}

/**
 * 머지된 변경을 되돌리는 PR → 검사 → 머지·배포 (docs/plans/0033). 관리자만 부른다 (app.ts).
 * 스레드에서 부르면 그 스레드의, 채널에서 부르면 이 앱의 마지막 머지를 되돌린다.
 * 이미 적용된 마이그레이션 파일과 계획 문서는 남긴다: DB 는 되돌아가지 않고, 지우면 기록과 어긋난다.
 */
export function revertLast(deps: Deps, app: AppRecord, args: { threadTs: string; inThread: boolean; userId: string }): Promise<void> {
  return deps.queue.run(app.slug, () => run(deps, app, args));
}

async function run(deps: Deps, app: AppRecord, { threadTs, inThread, userId }: { threadTs: string; inThread: boolean; userId: string }): Promise<void> {
  const { store, github, notifier, config } = deps;
  const channel = app.slack_channel_id;
  const say = (t: string, blocks?: unknown[]) => notifier.post(channel, t, { threadTs, blocks });
  const target = store.getLastMerged(app.id, inThread ? threadTs : undefined);
  if (!target?.pr_number) {
    await say(inThread ? "이 스레드에는 되돌릴 머지가 없어요. 채널에서 `@파피 되돌려줘` 라고 하면 이 앱의 마지막 머지를 되돌려요." : "파피가 머지한 기록이 없어서 되돌릴 것을 찾지 못했어요.");
    return;
  }
  if (store.getOpenChangeByThread(app.id, threadTs)?.pr_number) {
    await say("이 스레드에 아직 머지하지 않은 PR 이 있어요. 먼저 [배포]하거나 닫은 뒤 다시 말해 주세요.");
    return;
  }
  const pr = target.pr_number;
  const statusTs = await say(`↩️ PR #${pr} (${target.request.split("\n")[0].slice(0, 80)}) 을 되돌릴게요…`);
  const fail = (t: string) => notifier.update(channel, statusTs, t);
  const dir = join(config.WORKSPACE_DIR, app.slug, `revert-${target.id}-${Date.now()}`);
  let change: ChangeRecord | undefined;
  try {
    const sha = target.merge_sha ?? (await github.getPr(app.repo, pr)).mergeSha;
    if (!sha) throw new Error("머지 커밋을 찾지 못했어요.");
    await mkdir(dir, { recursive: true });
    await github.clone(app.repo, dir);
    // 얕은 클론에 그 커밋이나 바로 앞 커밋이 없을 때만 더 받는다
    if ((await exec("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: dir, allowFail: true })).code || (await exec("git", ["cat-file", "-e", `${sha}^1^{commit}`], { cwd: dir, allowFail: true })).code) {
      await exec("git", ["fetch", "--depth", "2", "origin", sha], { cwd: dir });
    }
    const parents = (await exec("git", ["rev-list", "--parents", "-n", "1", sha], { cwd: dir })).stdout.trim().split(" ").length - 1;
    const reverted = await exec("git", ["revert", "--no-commit", ...(parents > 1 ? ["-m", "1"] : []), sha], { cwd: dir, allowFail: true });
    if (reverted.code !== 0) {
      await fail(`⚠️ PR #${pr} 뒤에 같은 곳이 또 바뀌어서 자동으로 되돌리지 못했어요. 운영은 그대로예요. 이 스레드에서 무엇을 원래대로 할지 \`@파피 …\` 로 말해 주세요.`);
      return;
    }
    const touched = (await exec("git", ["diff", "--name-only", "--no-renames", "HEAD"], { cwd: dir })).stdout.split("\n").filter(Boolean);
    const kept = touched.filter((f) => /(^|\/)migrations?\//.test(f));
    // HEAD 에 있는 파일만 (이 PR 이 지웠던 파일을 되살리는 것은 그대로 둔다)
    for (const f of [...kept, ...touched.filter((x) => x.startsWith("docs/plans/"))]) {
      await exec("git", ["checkout", "HEAD", "--", f], { cwd: dir, allowFail: true });
    }
    await exec("git", ["revert", "--quit"], { cwd: dir, allowFail: true });
    if (!(await exec("git", ["status", "--porcelain"], { cwd: dir })).stdout.trim()) {
      await fail(`PR #${pr} 에는 되돌릴 코드가 없어요${kept.length ? " (DB 변경만 있었어요. DB 는 되돌리지 않아요)" : ""}.`);
      return;
    }

    const title = `PR #${pr} 되돌리기`;
    change = store.createChange({ app_id: app.id, slack_thread_ts: threadTs, requested_by: userId, request: title, branch: "pending" });
    const branch = `pipeline/${change.id}-revert-pr-${pr}`;
    store.updateChange(change.id, { branch, reverts: target.id });
    const issue = await openRequestIssue(deps, app, { request: title, userId, slackLink: await notifier.permalink?.(channel, threadTs).catch(() => undefined) });
    await exec("git", ["checkout", "-b", branch], { cwd: dir });
    const plan = `docs/plans/${issue ? `issue-${issue}` : `change-${change.id}`}-revert-pr-${pr}.md`;
    const dbNote = kept.length ? `이미 적용된 마이그레이션은 남긴다: ${kept.map((f) => `\`${f}\``).join(", ")}` : "마이그레이션 변경은 없었다.";
    await mkdir(join(dir, "docs/plans"), { recursive: true });
    await writeFile(
      join(dir, plan),
      [`# ${title}`, "", `- Issue: ${issue ? `#${issue}` : "(이슈 없음)"}`, `- 작성일: ${new Date().toISOString().slice(0, 10)}`, "", "## 문제와 근거", "", `관리자가 Slack 에서 PR #${pr} 을 되돌려 달라고 했다.`, "", "## 범위와 결정", "", `\`git revert ${sha.slice(0, 7)}\` 만 한다. ${dbNote}`, "", "## 검증", "", "머지 전에 파피가 바뀐 폴더의 검사를 돌린다. 결과는 Slack 스레드에 있다.", ""].join("\n"),
    );
    await commitAll(dir, `${title}\n\nRequested in Slack by ${userId}${issue ? `\n\nRefs #${issue}` : ""}`);
    await github.push(dir, branch);
    const number = await github.openPr(app.repo, branch, title, [issue ? `Closes #${issue}` : "", `PR #${pr} 을 되돌려요. ${dbNote}`, `계획 문서: \`${plan}\``].filter(Boolean).join("\n\n"));
    const head = await github.headSha(dir);
    let previewUrl: string | null = null;
    if (app.vercel_project_id) {
      const preview = await deps.vercel.waitForCommit(app.vercel_project_id, head);
      previewUrl = preview?.state === "READY" ? preview.url : null;
    }
    store.updateChange(change.id, { pr_number: number, issue_number: issue, status: "preview", preview_url: previewUrl });
    change = store.getChange(change.id)!;

    // 앞 상태로 돌아가는 기계적인 변경이라 리비 리뷰는 건너뛴다. 검사와 위험 판단은 똑같이 한다
    const files = await github.prFiles(app.repo, number);
    const risks = riskyFiles(files);
    const held = !config.AUTO_MERGE
      ? "자동 머지가 꺼져 있어요"
      : risks.length
        ? `확인이 필요한 변경이에요: ${risks.join(", ")}`
        : await verify(deps, app, change, head, files);
    const db = kept.length ? "\n🗄️ DB 변경은 되돌아가지 않아요. 새로 생긴 표·칸은 그대로 남아요." : "";
    if (held) {
      const prUrl = `https://github.com/${app.repo}/pull/${number}`;
      await fail(`↩️ 되돌리는 PR #${number} 을 만들었어요. 아직 운영에는 반영되지 않았어요.${db}`);
      await say(`바로 머지하지 않은 이유: ${held}\n괜찮으면 [배포] 를 눌러 주세요.`);
      await say(`PR #${number} 배포`, deployOfferBlocks({ change, prUrl, previewUrl }));
      return;
    }
    await fail(`↩️ 되돌리는 PR #${number} 이 검사를 통과했어요.${db}`);
    await mergeChange(deps, app, change.id, userId, { sha: head, auto: true });
  } catch (err) {
    console.error("[revert]", err);
    if (change && store.getChange(change.id)?.status === "running") store.updateChange(change.id, { status: "failed" });
    await say(`❌ 되돌리는 중에 오류가 났어요.\n\`\`\`${describeError(err).slice(0, 800)}\`\`\``);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

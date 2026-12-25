import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { commitAll, type PrInfo } from "../integrations/github.js";
import type { AppRecord, ChangeRecord } from "../store.js";
import { exec } from "../util/exec.js";
import { imageFiles, type SlackFileLike } from "../integrations/slackimages.js";
import type { Shot } from "../integrations/browser.js";
import { branchName } from "../util/names.js";
import { changeBlocks, deployOfferBlocks } from "../slack/blocks.js";
import type { Deps } from "./context.js";
import { describeError } from "../util/errors.js";
import { uploadTossBundle } from "./toss.js";
import { BACKEND_DEPLOYED, deployEc2Backend } from "./appbackend.js";
import { appAfterMerge } from "./appupdate.js";
import { isAdmin, wantsHold } from "./automerge.js";
import { offerIosBuildAfterMerge } from "./iosbuild.js";
import { offerBackendDeploy } from "./backenddeploy.js";
import { watchAppPreview } from "./apppreview.js";
import { addToBoard, assessRisk, openRequestIssue, planPrompt, prBody, preparePlanDoc, recordAgentSummary } from "./tracking.js";
import { saveMockups, type Mockup } from "./mockup.js";
import { announceLoopEnd, reviewEnabled, scheduleReview } from "./review.js";

export interface ChangeArgs {
  threadTs: string;
  userId: string;
  request: string;
  /** human: Slack 에서 사람이 요청. review: 리뷰어 지적을 파피가 반영 (같은 PR 에 이어서) */
  source?: "human" | "review";
  /** source=review 일 때 반영하는 리뷰 */
  reviewId?: number;
  /** 요청 메시지에 붙인 이미지(스크린샷). 에이전트가 slack_read_image 로 연다 */
  images?: SlackFileLike[];
  /** 사람이 확정한 화면 시안. 에이전트가 보고 만든다 (docs/plans/0038) */
  mockups?: Mockup[];
}

/**
 * Slack 요구사항 1건 → GitHub 이슈 → 브랜치 + 계획 문서(docs/plans) → Claude 에이전트 코드 수정
 * → PR(Closes #이슈) → Vercel 프리뷰 → 승인 버튼.
 * 같은 스레드에 다시 말하면 같은 브랜치/PR에 이어서 수정한다.
 * 리뷰어가 켜져 있으면 push 할 때마다 리뷰어가 같은 스레드에서 리뷰한다 (review.ts).
 */
export function requestChange(deps: Deps, app: AppRecord, args: ChangeArgs): Promise<void> {
  return deps.queue.run(app.slug, () => runChange(deps, app, args));
}

async function runChange(deps: Deps, app: AppRecord, args: ChangeArgs): Promise<void> {
  const { threadTs, userId, request } = args;
  const { store, github, vercel, notifier, config } = deps;
  const channel = app.slack_channel_id;
  const fromReview = args.source === "review";

  let change = store.getOpenChangeByThread(app.id, threadTs);
  // PR 이 [배포] 버튼이 아니라 GitHub 에서 머지·닫혔으면: 기록을 맞추고(머지면 배포 마무리) 새 PR 로 이어 간다 (docs/plans/0012)
  let followUp: { pr: number; branch: string; headSha: string; merged: boolean } | undefined;
  if (change?.pr_number) {
    const pr = await github.getPr(app.repo, change.pr_number).catch(() => undefined);
    if (pr?.state === "closed") {
      await settleOutsideClose(deps, app, change, pr);
      if (fromReview) return;
      followUp = { pr: change.pr_number, branch: change.branch, headSha: pr.headSha, merged: pr.merged };
      change = undefined;
    }
  }
  const continuing = Boolean(change?.pr_number);
  if (fromReview && (!change || !continuing || change.status !== "preview")) {
    // 그사이 사람이 머지·닫기·새 요청을 했으면 리뷰 반영은 건너뛴다
    return;
  }
  const reviewRound = fromReview && change ? change.review_rounds : 0;
  if (!change) {
    change = store.createChange({
      app_id: app.id,
      slack_thread_ts: threadTs,
      requested_by: userId,
      request,
      branch: "pending",
    });
    const branch = branchName(change.id, request);
    // 관리자가 요청(또는 추천안 확정)했고 직접 보고 머지하겠다는 말이 없으면 자동 머지 후보 (docs/plans/0033)
    const auto_ok = isAdmin(deps, userId) && !wantsHold(request) ? 1 : 0;
    store.updateChange(change.id, { branch, auto_ok });
    change = { ...change, branch, auto_ok };
  } else if (fromReview) {
    store.updateChange(change.id, { status: "running" });
  } else {
    // 사람이 새로 요청하면 리뷰 왕복도 처음부터
    store.updateChange(change.id, {
      status: "running",
      request: `${change.request}\n\n[추가 요청]\n${request}`,
      review_rounds: 0,
      // 한 번이라도 관리자가 아닌 사람이 보탰거나 머지하지 말라고 했으면 버튼으로만 머지한다
      ...(isAdmin(deps, userId) && !wantsHold(request) ? {} : { auto_ok: 0 }),
    });
  }

  // 요청을 이슈로 남긴다 (처음 한 번). 이어서 온 요청은 이슈에 댓글로 덧붙인다
  const slackLink = await notifier.permalink?.(channel, threadTs).catch(() => undefined);
  if (fromReview) {
    // 리뷰 반영은 PR 댓글로 남긴다 (아래)
  } else if (!change.issue_number) {
    const issue = await openRequestIssue(deps, app, { request: change.request, userId, slackLink });
    if (issue) {
      store.updateChange(change.id, { issue_number: issue });
      change = { ...change, issue_number: issue };
    }
  } else if (change.request !== request) {
    await github
      .commentIssue(app.repo, change.issue_number, `Slack 추가 요청 (\`${userId}\`):\n\n> ${request.replace(/\n/g, "\n> ")}`)
      .catch(() => undefined);
  }

  const statusTs = await notifier.post(
    channel,
    fromReview
      ? `🛠️ 리비 ${reviewRound}차 리뷰 지적 반영할게요. 동의하지 않는 건 이유를 남길게요…`
      : continuing
        ? "🛠️ 같은 PR에 이어서 수정할게요…"
        : followUp
          ? `🛠️ PR #${followUp.pr} 은 이미 ${followUp.merged ? "머지" : "닫힘"}돼서, main 에서 후속 PR 로 이어서 할게요…`
        : assessRisk(change.request).level === "red"
          ? "🛠️ 작업 시작할게요. 진행 상황은 이 스레드에 남길게요.\n🔴 DB·로그인·결제·비밀값·외부 발송·삭제에 닿는 변경으로 보여요. [배포] 전에 PR의 계획 문서(기대 결과 표)와 프리뷰를 꼭 확인해 주세요."
          : "🛠️ 작업 시작할게요. 진행 상황은 이 스레드에 남길게요.",
    { threadTs },
  );

  const dir = join(config.WORKSPACE_DIR, app.slug, `change-${change.id}-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  try {
    if (continuing) {
      await github.clone(app.repo, dir, change.branch);
    } else {
      await github.clone(app.repo, dir);
      await exec("git", ["checkout", "-b", change.branch], { cwd: dir });
    }
    // 이전 PR 이 머지된 뒤 같은 브랜치에 올라간(= main 에 없는) 커밋을 새 브랜치로 옮긴다
    const carried = followUp?.merged ? await carryCommits(dir, followUp.branch, followUp.headSha) : undefined;
    if (carried?.count) {
      // 앞 PR 뒤에 누가 보탠 커밋인지 여기서는 모른다: 사람이 보고 머지한다
      store.updateChange(change.id, { auto_ok: 0 });
      await notifier.post(
        channel,
        carried.failed
          ? `⚠️ PR #${followUp!.pr} 머지 뒤에 올린 수정 ${carried.count}개를 새 브랜치로 옮기다 충돌이 났어요. 옮기지 않고 main 에서 시작해요. 필요한 수정은 다시 말해 주세요.`
          : `↪️ PR #${followUp!.pr} 머지 뒤에 올렸지만 main 에 없던 수정 ${carried.count}개를 새 PR 로 옮겼어요.`,
        { threadTs },
      );
    }

    const plan = await preparePlanDoc(dir, { app, change, request, userId, slackLink: slackLink ?? undefined });

    const progress: string[] = [];
    let lastUpdate = 0;
    // Slack·이 레포 이슈를 에이전트가 직접 읽게 한다. 도구 서버가 안 뜨면 도구 없이 진행
    const tools = await deps.agentTools
      ?.grant({ repo: app.repo, channel, threadTs })
      .catch((err: unknown) => console.warn(`[change] 읽기 도구 서버 실패: ${describeError(err).split("\n")[0]}`));
    const result = await deps.runAgent({
      cwd: dir,
      model: config.CLAUDE_MODEL,
      maxBudgetUsd: config.AGENT_MAX_BUDGET_USD,
      runner: config.AGENT_RUNNER,
      claudeBin: config.CLAUDE_BIN,
      parallel: config.AGENT_PARALLEL,
      prompt:
        (fromReview ? buildReviewFixPrompt(app, change, request, reviewRound) : buildPrompt(app, change, request, continuing)) +
        (followUp ? followUpPrompt(followUp, carried) : "") +
        (tools ? whereaboutsPrompt(channel, threadTs, change.issue_number) + imagesPrompt(args.images) : "") +
        (await saveMockups(dir, args.mockups)) +
        planPrompt(plan),
      mcpServers: tools ? tools.servers : undefined,
      onProgress: (line) => {
        progress.push(line);
        if (Date.now() - lastUpdate > 5000) {
          lastUpdate = Date.now();
          void notifier
            .update(channel, statusTs, `🛠️ 작업 중…\n${progress.slice(-6).join("\n")}`)
            .catch(() => undefined);
        }
      },
    }).finally(() => tools?.revoke());
    // 에이전트가 찍은 휴대폰 화면: 결과를 알린 뒤 스레드에 올린다 (docs/plans/0011)
    const shots = tools ? (deps.shots?.take(tools.id) ?? []) : [];

    const cost = (change.cost_usd ?? 0) + result.costUsd;
    store.updateChange(change.id, { cost_usd: cost, summary: result.summary });

    await recordAgentSummary(dir, plan, result.summary);
    // 계획 문서만 바뀌었으면(= 에이전트가 코드를 안 고침) 커밋하지 않는다
    const changedPaths = (await exec("git", ["status", "--porcelain", "-uall"], { cwd: dir })).stdout
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3));
    const refs = change.issue_number ? `\n\nRefs #${change.issue_number}` : "";
    const committed =
      changedPaths.some((p) => p !== plan) &&
      (await commitAll(dir, `${firstLine(request)}\n\nRequested in Slack by ${userId}${refs}`));
    if (!committed) {
      store.updateChange(change.id, { status: change.pr_number ? "preview" : "failed" });
      if (fromReview) {
        // 반영할 코드가 없다고 판단: 왕복을 여기서 끝낸다 (다시 리뷰하지 않음)
        // 계획 문서의 확인 기록은 버리지 않고 PR 에 남긴다
        const recorded =
          changedPaths.includes(plan) &&
          (await commitAll(dir, `docs: 리비 ${reviewRound}차 리뷰 확인 기록 (코드 변경 없음)${refs}`));
        if (recorded) await github.push(dir, change.branch);
        await notifier.update(
          channel,
          statusTs,
          `🙆 리비 ${reviewRound}차 지적을 확인했어요. 코드는 바꾸지 않았어요${recorded ? " (확인 기록만 계획 문서에 남김)" : ""}.\n\n${result.summary}`,
        );
        await recordReviewFix(deps, app, change, args.reviewId, reviewRound, result.summary, null);
        await announceLoopEnd(deps, app, change, { kind: "no_change" });
        return;
      }
      await notifier.update(channel, statusTs, `🤔 코드 변경 없이 끝났어요.\n\n${result.summary}`);
      await postShots(deps, channel, threadTs, shots);
      return;
    }

    await github.push(dir, change.branch);
    let prNumber = change.pr_number;
    if (!prNumber) {
      prNumber = await github.openPr(
        app.repo,
        change.branch,
        firstLine(request).slice(0, 72),
        prBody({
          repo: app.repo,
          branch: change.branch,
          issue: change.issue_number,
          plan,
          userId,
          request,
          summary: result.summary,
        }),
      );
      store.updateChange(change.id, { pr_number: prNumber });
      await addToBoard(deps, app, prNumber, "In Progress");
    }

    if (app.vercel_project_id) {
      await notifier.update(channel, statusTs, "⏳ 코드 수정 완료. Vercel 프리뷰 배포를 기다리는 중…");
    }
    const sha = await github.headSha(dir);
    if (fromReview) await recordReviewFix(deps, app, change, args.reviewId, reviewRound, result.summary, sha);
    const preview = app.vercel_project_id ? await vercel.waitForCommit(app.vercel_project_id, sha) : null;
    const previewUrl = preview?.state === "READY" ? preview.url : null;
    store.updateChange(change.id, { status: "preview", preview_url: previewUrl });

    const prUrl = `https://github.com/${app.repo}/pull/${prNumber}`;
    const fresh = store.getChange(change.id)!;
    await notifier.update(
      channel,
      statusTs,
      result.summary,
      changeBlocks({
        change: fresh,
        summary: result.summary,
        prUrl,
        previewUrl,
        previewState: app.vercel_project_id ? (preview?.state ?? "TIMEOUT") : "NONE",
        costUsd: cost,
      }),
    );

    // 앱인토스 미니앱이면 이 브랜치 번들을 테스트용으로 올려 토스 앱 테스트 링크를 남긴다 (출시는 아님)
    const toss = await uploadTossBundle(deps, app, dir, {
      stage: "preview",
      memo: `PR #${prNumber} ${firstLine(request).slice(0, 80)} (${sha.slice(0, 7)})`,
    });
    if (toss) await notifier.post(channel, toss, { threadTs });
    // 리비가 리뷰할 때 이 스크린샷도 보게, 리뷰 예약 전에 올린다
    await postShots(deps, channel, threadTs, shots);

    // 휴대폰 앱이면 EAS Update 미리보기(앱 레포 preview.yml)가 끝나는 대로 QR 을 스레드에 (docs/plans/0021)
    void watchAppPreview(deps, app, { prNumber, sha, threadTs }).catch((err: unknown) => console.error("[app-preview]", err));

    // 리뷰어가 같은 스레드에서 이 push 를 리뷰한다 (작업 줄 뒤에 세우고 기다리지 않는다)
    if (reviewEnabled(deps)) {
      void scheduleReview(deps, app, change.id).catch((err: unknown) => console.error("[review]", err));
    }
  } catch (err) {
    console.error(err);
    store.updateChange(change.id, { status: "failed" });
    await notifier.update(channel, statusTs, `❌ 작업 중 오류가 났어요.\n\`\`\`${describeError(err).slice(0, 1500)}\`\`\``);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 에이전트가 찍은 화면을 스레드에 올린다. 실패해도 작업 결과는 그대로 둔다 */
export async function postShots(deps: Deps, channel: string, threadTs: string, shots: Shot[]): Promise<void> {
  if (!shots.length) return;
  const comment = `📱 파피가 작업 서버 브라우저로 찍은 화면 ${shots.length}장 (${shots.map((s) => s.label).join(", ")})`;
  if (!deps.notifier.upload) return;
  try {
    await deps.notifier.upload(
      channel,
      threadTs,
      shots.map((s, i) => ({ name: `screen-${i + 1}.jpg`, data: s.data, title: s.label })),
      comment,
    );
  } catch (err) {
    const msg = describeError(err);
    console.warn(`[change] 스크린샷 올리기 실패: ${msg.split("\n")[0]}`);
    await deps.notifier
      .post(
        channel,
        msg.includes("missing_scope")
          ? "📱 화면을 찍었지만 Slack 에 올리지 못했어요. 파피 Slack 앱에 files:write 권한을 추가하고 다시 설치해 주세요 (deploy/README.md '브라우저')."
          : `📱 화면을 찍었지만 Slack 에 올리지 못했어요: ${msg.split("\n")[0].slice(0, 200)}`,
        { threadTs },
      )
      .catch(() => undefined);
  }
}

/** "배포해줘", "머지해 줘", "배포해서 보고싶어" 같은 짧은 배포 요청인지 (코드 수정 요청과 섞인 긴 글은 아님) */
export function isDeployRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 40) return false;
  if (/(하지\s*마|말고|취소|전에|before)/.test(t)) return false;
  return /(배포|머지|merge|deploy|운영에\s*(올려|반영))/i.test(t);
}

/**
 * 말로 배포를 요청하면 [배포] 버튼을 다시 띄운다.
 * 처리했으면 true. 이 스레드에 열린 PR 이 없으면 false (보통 요청으로 넘긴다).
 */
export function offerDeploy(deps: Deps, app: AppRecord, threadTs: string): Promise<boolean> {
  return deps.queue.run(app.slug, async () => {
    const change = deps.store.getOpenChangeByThread(app.id, threadTs);
    // 열린 작업이 없거나, PR 없이 끝난 작업(코드 변경 없음)뿐이면 이 스레드의 마지막 PR 을 본다 (docs/plans/0020)
    if (!change || (!change.pr_number && change.status !== "running")) {
      // "머지 됐어?" 처럼 이미 끝난 PR 을 물으면 새 작업을 시작하지 않고 상태만 답한다 (docs/plans/0017)
      const last = deps.store.getLatestChangeByThread(app.id, threadTs);
      if (!last?.pr_number || (last.status !== "merged" && last.status !== "closed")) return false;
      const prUrl = `https://github.com/${app.repo}/pull/${last.pr_number}`;
      await deps.notifier.post(
        app.slack_channel_id,
        last.status === "merged"
          ? `✅ <${prUrl}|PR #${last.pr_number}> 은 이미 main 에 머지됐어요. 더 고칠 게 있으면 이 스레드에서 \`@파피 …\` 로 말해 주세요.`
          : `🗑️ <${prUrl}|PR #${last.pr_number}> 은 닫혔어요. 다시 하려면 이 스레드에서 \`@파피 …\` 로 요청해 주세요.`,
        { threadTs },
      );
      if (last.status === "merged") await offerNextSteps(deps, app, last);
      return true;
    }
    if (!change.pr_number || change.status === "running") return false;
    const pr = await deps.github.getPr(app.repo, change.pr_number).catch(() => undefined);
    if (pr?.state === "closed") {
      await settleOutsideClose(deps, app, change, pr);
      if (pr.merged) await noteLeftBehind(deps, app, change, pr);
      return true;
    }
    if (change.status !== "preview") return false;
    const prUrl = `https://github.com/${app.repo}/pull/${change.pr_number}`;
    await deps.notifier.post(app.slack_channel_id, `PR #${change.pr_number} 은 아직 머지 전이에요. 배포하려면 아래 [배포] 를 눌러 주세요.`, {
      threadTs,
      blocks: deployOfferBlocks({ change, prUrl, previewUrl: change.preview_url }),
    });
    return true;
  });
}

/** 누른 [배포] 버튼 메시지. 머지 뒤 버튼을 걷어 내 결과가 보이게 한다 (docs/plans/0017) */
export interface ClickedMessage {
  ts: string;
  blocks?: unknown[];
}

/** 버튼(actions) 줄을 빼고 결과 한 줄을 붙인다 */
export function settledBlocks(blocks: unknown[] | undefined, note: string): unknown[] {
  const kept = (blocks ?? []).filter((b) => (b as { type?: string }).type !== "actions");
  return [...kept, { type: "context", elements: [{ type: "mrkdwn", text: note }] }];
}

/** 승인 버튼. 앱 작업 줄에 세운다 */
export function approveChange(deps: Deps, changeId: number, userId: string, clicked?: ClickedMessage): Promise<void> {
  const change = deps.store.getChange(changeId);
  if (!change) return Promise.resolve();
  const app = deps.store.getApp(change.app_id)!;
  return deps.queue.run(app.slug, async () => void (await mergeChange(deps, app, changeId, userId, { clicked })));
}

/**
 * PR 머지 → Vercel 프로덕션 배포 확인 → 백엔드 → 휴대폰 앱. 앱 작업 줄 안에서 부른다. 머지했으면 true.
 * sha: 이 커밋일 때만 머지. auto: 버튼 없이 파피가 머지 (docs/plans/0033)
 */
export async function mergeChange(
  deps: Deps,
  app: AppRecord,
  changeId: number,
  userId: string,
  { clicked, sha: expected, auto }: { clicked?: ClickedMessage; sha?: string; auto?: boolean } = {},
): Promise<boolean> {
  const { store, github, vercel, notifier } = deps;
  const current = store.getChange(changeId)!;
  if (current.status !== "preview" || !current.pr_number) {
    if (clicked && (current.status === "merged" || current.status === "closed")) {
      const note = current.status === "merged" ? "✅ 이미 머지된 PR 이에요" : "🗑️ 닫힌 PR 이에요";
      await notifier.update(app.slack_channel_id, clicked.ts, note, settledBlocks(clicked.blocks, note)).catch(() => undefined);
    }
    await notifier.post(app.slack_channel_id, "이미 처리된 요청이에요.", { threadTs: current.slack_thread_ts });
    return false;
  }
  let sha: string;
  let outside: PrInfo | undefined;
  try {
    sha = await github.mergePr(app.repo, current.pr_number, expected);
  } catch (err) {
    // GitHub 에서 이미 머지됐으면 실패가 아니라 배포 마무리 (docs/plans/0012)
    const pr = await github.getPr(app.repo, current.pr_number).catch(() => undefined);
    if (!pr?.merged || !pr.mergeSha) {
      // 충돌·필수 체크 실패 등: 머지하지 않고 프리뷰 상태 유지
      console.error(err);
      await notifier.post(
        app.slack_channel_id,
        `⚠️ 머지하지 못했어요. 운영에는 반영되지 않았어요.\n\`\`\`${describeError(err).slice(0, 800)}\`\`\`\n이 스레드에서 \`@봇 충돌 해결해줘\` 처럼 요청하면 이어서 고쳐요.`,
        { threadTs: current.slack_thread_ts },
      );
      return false;
    }
    sha = pr.mergeSha;
    outside = pr;
  }
  store.markMerged(changeId, sha);
  const pr = `PR #${current.pr_number}`;
  // 누른 버튼은 걷어 낸다. 남아 있으면 아무 일도 없었던 것처럼 보인다 (Evan, 2026-12-20)
  if (clicked) {
    await notifier
      .update(app.slack_channel_id, clicked.ts, `${pr} 머지됨`, settledBlocks(clicked.blocks, `✅ <@${userId}> 님이 배포(머지)했어요 · ${pr}`))
      .catch((err: unknown) => console.error(err));
  }
  const ts = await notifier.post(
    app.slack_channel_id,
    outside
      ? `🚀 <@${userId}> ${pr} 은 GitHub 에서 이미 머지돼 있었어요. 배포를 마저 확인할게요…`
      : auto
        ? `🤖 <@${userId}> ${pr} 을 자동으로 머지했어요. 프로덕션 배포 중… 문제가 있으면 \`@파피 되돌려줘\` 라고 해 주세요.`
        : `🚀 <@${userId}> ${pr} 머지 완료. 프로덕션 배포 중…`,
    { threadTs: current.slack_thread_ts },
  );
  // 결과로 바꿀 때도 누가·어느 PR 인지 남긴다 (바뀐 글은 알림이 다시 가지 않는다)
  if (!app.vercel_project_id) {
    await notifier.update(
      app.slack_channel_id,
      ts,
      app.backend_host === "ec2"
        ? `✅ <@${userId}> ${pr} 을 \`${app.repo}\` main 에 머지했어요. 백엔드는 이어서 운영 서버에 올릴게요.`
        : `✅ <@${userId}> ${pr} 을 \`${app.repo}\` main 에 머지했어요. 이 레포의 자동 배포(Cloudflare 등)로 몇 분 안에 반영돼요.${app.production_url ? ` ${app.production_url}` : ""}`,
    );
  } else {
    const prod = await vercel.waitForCommit(app.vercel_project_id, sha);
    const url = app.production_url ?? prod?.url;
    await notifier.update(
      app.slack_channel_id,
      ts,
      prod?.state === "READY"
        ? `✅ <@${userId}> ${pr} 머지 · 프로덕션 배포 완료: ${url}`
        : `⚠️ ${pr} 머지는 됐지만 배포 상태가 ${prod?.state ?? "확인 불가"}예요. Vercel 대시보드를 확인해 주세요.`,
    );
  }
  await releaseTossBundle(deps, app, current, sha);
  const backendOk = await releaseEc2Backend(deps, app, current);
  if (deps.config.AUTO_MERGE) await appAfterMerge(deps, app, current, { userId, backendOk });
  else await offerAppBuild(deps, app, current);
  if (outside) await noteLeftBehind(deps, app, current, outside);
  return true;
}

/**
 * PR 이 봇 밖에서 머지·닫힌 것을 늦게 알았을 때: 기록을 맞추고, 머지됐으면 [배포] 버튼이 하던 배포(토스·백엔드)를 마저 한다.
 * Vercel 프로덕션은 GitHub 연동으로 이미 배포된다.
 */
async function settleOutsideClose(deps: Deps, app: AppRecord, change: ChangeRecord, pr: PrInfo): Promise<void> {
  const threadTs = change.slack_thread_ts;
  if (!pr.merged) {
    deps.store.updateChange(change.id, { status: "closed" });
    await deps.notifier.post(app.slack_channel_id, `ℹ️ PR #${change.pr_number} 은 GitHub 에서 닫혀 있어요.`, { threadTs });
    return;
  }
  deps.store.markMerged(change.id, pr.mergeSha);
  await deps.notifier.post(
    app.slack_channel_id,
    `ℹ️ PR #${change.pr_number} 은 [배포] 버튼이 아니라 GitHub 에서 직접 머지돼 있었어요. 머지 뒤 배포(백엔드 등)를 마저 할게요.`,
    { threadTs },
  );
  if (pr.mergeSha) await releaseTossBundle(deps, app, change, pr.mergeSha);
  await releaseEc2Backend(deps, app, change);
  await offerAppBuild(deps, app, change);
}

/**
 * 머지가 끝난 스레드에서 사람이 바로 누를 수 있는 다음 단계를 띄운다 (docs/plans/0020).
 * 백엔드가 연결된 앱은 [운영 배포], 연결 안 된 연결 앱은 연결 방법, 앱 코드가 바뀌었으면 앱 빌드 고르기.
 */
async function offerNextSteps(deps: Deps, app: AppRecord, change: ChangeRecord): Promise<void> {
  const threadTs = change.slack_thread_ts;
  if (app.backend_host === "ec2") {
    await offerBackendDeploy(deps, app, threadTs).catch((err: unknown) => console.error(err));
  } else if (app.connected) {
    await deps.notifier.post(
      app.slack_channel_id,
      "🖥 이 앱의 백엔드는 아직 파피 배포 대상이 아니에요. 서버(pipeline-bot)에 `app-" + app.slug + "` 로 돌고 있으면 관리자가 `@파피 백엔드 연결 <포트>` 를 한 번 하면, 그다음부터 여기서 [운영 배포] 버튼으로 올릴 수 있어요.",
      { threadTs },
    );
  }
  await offerAppBuild(deps, app, change);
}

/** 머지된 PR 이 휴대폰 앱 코드를 바꿨으면 앱 배포(iOS 빌드) 버튼을 띄운다. 실패해도 머지 결과에는 영향 없음 */
export async function offerAppBuild(deps: Deps, app: AppRecord, change: ChangeRecord): Promise<void> {
  if (!change.pr_number) return;
  await offerIosBuildAfterMerge(deps, app, change.slack_thread_ts, change.pr_number).catch((err: unknown) => console.error(err));
}

/** 머지 뒤 같은 브랜치에 올라간 커밋이 있으면 알린다 (그건 main 에 없다) */
async function noteLeftBehind(deps: Deps, app: AppRecord, change: ChangeRecord, pr: PrInfo): Promise<void> {
  const ahead = await deps.github.commitsAhead(app.repo, pr.headSha, change.branch);
  if (!ahead) return;
  await deps.notifier.post(
    app.slack_channel_id,
    `⚠️ PR #${change.pr_number} 이 머지된 뒤 같은 브랜치에 올린 수정 ${ahead}개는 main 에 없어서 배포되지 않았어요. 이 스레드에서 \`@파피 후속 PR 올려줘\` 라고 하면 새 PR 로 옮겨요.`,
    { threadTs: change.slack_thread_ts },
  );
}

/** oldBranch 에서 after 뒤에 쌓인 커밋을 지금 브랜치(main 에서 새로 딴 것)로 cherry-pick. 충돌이면 되돌린다 */
export async function carryCommits(dir: string, oldBranch: string, after: string): Promise<{ count: number; failed: boolean }> {
  try {
    await exec("git", ["fetch", "--depth", "100", "origin", oldBranch], { cwd: dir });
  } catch {
    return { count: 0, failed: false }; // 브랜치가 지워졌으면 옮길 것도 없다
  }
  const list = await exec("git", ["rev-list", "--reverse", "--no-merges", `${after}..FETCH_HEAD`], { cwd: dir })
    .then((r) => r.stdout.split("\n").filter(Boolean))
    .catch(() => [] as string[]);
  if (!list.length) return { count: 0, failed: false };
  try {
    await exec("git", ["cherry-pick", "-x", ...list], { cwd: dir });
    return { count: list.length, failed: false };
  } catch {
    await exec("git", ["cherry-pick", "--abort"], { cwd: dir }).catch(() => undefined);
    return { count: list.length, failed: true };
  }
}

function followUpPrompt(f: { pr: number; merged: boolean }, carried?: { count: number; failed: boolean }): string {
  const lines = [
    "",
    "",
    "[후속 작업]",
    `이 Slack 스레드의 이전 PR #${f.pr} 은 이미 ${f.merged ? "main 에 머지" : "닫힘"}됐다. 이번 작업은 main 에서 새로 딴 브랜치의 후속 PR 이다. 이전 대화는 slack_read_thread 로 읽어라.`,
  ];
  if (carried?.count && !carried.failed) {
    lines.push(`PR #${f.pr} 머지 뒤 같은 스레드에서 고쳤지만 main 에 없던 커밋 ${carried.count}개를 이 브랜치에 이미 옮겨 두었다 (git log 로 확인). 이번 PR 에 함께 들어간다.`);
  }
  return lines.join("\n");
}

/** 백엔드를 기존 EC2 에 올리는 앱이면 머지된 기본 브랜치의 backend/ 를 배포한다 (docs/plans/0008). 운영 서버가 main 과 같아졌으면 true */
async function releaseEc2Backend(deps: Deps, app: AppRecord, change: ChangeRecord): Promise<boolean> {
  if (app.backend_host !== "ec2") return false;
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `backend-${change.id}-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    const note = await deployEc2Backend(deps.config, app, dir);
    if (note?.startsWith(BACKEND_DEPLOYED)) deps.store.updateApp(app.id, { deployed_sha: await deps.github.headSha(dir) });
    if (note) await deps.notifier.post(app.slack_channel_id, note, { threadTs: change.slack_thread_ts });
    return !note || note.startsWith(BACKEND_DEPLOYED);
  } catch (err) {
    console.error(err);
    await deps.notifier.post(
      app.slack_channel_id,
      `⚠️ 백엔드 배포를 준비하지 못했어요.\n\`\`\`${describeError(err).slice(0, 800)}\`\`\``,
      { threadTs: change.slack_thread_ts },
    );
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 머지된 기본 브랜치가 앱인토스 미니앱이면 번들을 올린다. 사용자 공개(출시)는 콘솔에서 사람이 한다 */
export async function releaseTossBundle(deps: Deps, app: AppRecord, change: Pick<ChangeRecord, "id" | "pr_number" | "request" | "slack_thread_ts">, sha: string): Promise<void> {
  if (!deps.toss) return;
  try {
    const memo = `main ${sha.slice(0, 7)} · PR #${change.pr_number} ${firstLine(change.request).slice(0, 80)}`;
    const dir = join(deps.config.WORKSPACE_DIR, app.slug, `release-${change.id}-${Date.now()}`);
    try {
      await mkdir(dir, { recursive: true });
      await deps.github.clone(app.repo, dir);
      const toss = await uploadTossBundle(deps, app, dir, { stage: "release", memo });
      if (toss) await deps.notifier.post(app.slack_channel_id, toss, { threadTs: change.slack_thread_ts });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (err) {
    console.error(err);
    await deps.notifier.post(
      app.slack_channel_id,
      `⚠️ 앱인토스 번들을 준비하지 못했어요.\n\`\`\`${describeError(err).slice(0, 800)}\`\`\``,
      { threadTs: change.slack_thread_ts },
    );
  }
}

export function rejectChange(deps: Deps, changeId: number, userId: string): Promise<void> {
  const change = deps.store.getChange(changeId);
  if (!change) return Promise.resolve();
  const app = deps.store.getApp(change.app_id)!;
  return deps.queue.run(app.slug, async () => {
    if (change.pr_number) await deps.github.closePr(app.repo, change.pr_number);
    if (change.issue_number) {
      await deps.github.closeIssue(app.repo, change.issue_number, "not_planned").catch(() => undefined);
    }
    deps.store.updateChange(changeId, { status: "closed" });
    await deps.notifier.post(app.slack_channel_id, `🗑️ <@${userId}> 님이 이 변경을 닫았어요.`, {
      threadTs: change.slack_thread_ts,
    });
  });
}

/** 사람은 Slack 에서만 일한다: 배포·빌드는 파피 버튼으로 안내하게 한다 (Evan, 2026-12-20, docs/plans/0020) */
const DEPLOY_GUIDE =
  "[배포 안내] 이 앱을 쓰는 사람은 Slack 으로만 일한다. 맥·터미널·README 의 수동 배포 절차(rsync, eas build 등)를 사람에게 시키지 마라. " +
  "배포·빌드가 필요하면 이렇게 안내해라: 웹·백엔드 반영은 이 스레드의 [배포](머지) 버튼, 머지된 main 의 백엔드만 다시 올리기는 `@파피 운영 배포해줘`, " +
  "휴대폰 앱은 `@파피 앱 빌드해줘` (iOS → TestFlight, Android → Play 내부 테스트). 백엔드가 아직 파피 배포 대상이 아니면 관리자가 `@파피 백엔드 연결 <포트>` 를 한 번 하면 된다.";

function buildPrompt(app: AppRecord, change: ChangeRecord, request: string, continuing: boolean): string {
  const spec = app.spec_json && app.spec_json !== "{}" ? `\n\n[앱 스펙]\n${app.spec_json}` : "";
  const intro = app.connected
    ? `운영 중인 기존 서비스 "${app.name}" (${app.repo}) 레포다. CLAUDE.md·AGENTS.md 등 레포 규칙을 먼저 읽고 따르고, package.json 의 검사(check/test/build)를 통과시켜라. 머지하면 바로 운영에 배포된다.\n\n${DEPLOY_GUIDE}\n\n`
    : "";
  if (continuing) {
    return `${intro}이 브랜치에는 이미 아래 요청에 대한 작업이 있다:\n${change.request}\n\n이어서 다음 추가 요청을 반영해라:\n${request}${spec}`;
  }
  return `${intro}앱 "${app.name}" 에 대한 Slack 요구사항:\n${request}${spec}`;
}

/** 에이전트가 Slack·이슈 도구를 쓸 때 "여기"가 어디인지 */
function whereaboutsPrompt(channel: string, threadTs: string, issue?: number | null): string {
  return [
    "",
    "",
    "[Slack 위치]",
    `이 요청은 Slack 채널 ${channel} 의 스레드 ts=${threadTs} 에서 왔다. 인자 없이 slack_read_thread / slack_read_channel 을 부르면 여기를 읽는다.`,
    issue ? `이 요청의 GitHub 이슈는 #${issue} 다 (github_read_issue).` : "",
  ]
    .filter((l, i) => i < 2 || l)
    .join("\n");
}

/** 요청 메시지에 붙은 이미지: 에이전트가 먼저 열어 보게 file_id 를 알려 준다 */
export function imagesPrompt(files?: SlackFileLike[]): string {
  const list = imageFiles(files).filter((f) => f.id);
  if (!list.length) return "";
  return [
    "",
    "",
    "[첨부 이미지]",
    `요청 메시지에 이미지(스크린샷) ${list.length}장이 붙어 있다. 코드를 고치기 전에 slack_read_image 로 모두 열어 보고, 화면에 보이는 문제·요구사항을 반영해라:`,
    ...list.map((f) => `- ${f.name || f.title || "image"} (file_id=${f.id})`),
  ].join("\n");
}

function buildReviewFixPrompt(app: AppRecord, change: ChangeRecord, review: string, round: number): string {
  const spec = app.spec_json && app.spec_json !== "{}" ? `\n\n[앱 스펙]\n${app.spec_json}` : "";
  return [
    `앱 "${app.name}" (${app.repo}) 의 이 브랜치는 아래 요청을 구현한 PR 이다:`,
    change.request,
    "",
    `코드 리뷰어(다른 AI, 읽기 전용)가 ${round}차 리뷰를 남겼다:`,
    review,
    "",
    "각 지적을 직접 확인해서 타당한 것만 고쳐라. 틀렸거나 범위 밖인 지적은 고치지 말고, 마지막 응답에 지적 번호별로 '반영함 / 반영 안 함 + 이유'를 한 줄씩 적어라.",
    "리뷰어 말이라고 무조건 따르지 않는다. 원래 요구사항과 레포 규칙이 우선이다.",
  ].join("\n") + spec;
}

/** 파피의 리뷰 반영 결과를 리뷰 기록(다음 리뷰 맥락)과 PR 댓글에 남긴다 */
async function recordReviewFix(
  deps: Deps,
  app: AppRecord,
  change: ChangeRecord,
  reviewId: number | undefined,
  round: number,
  summary: string,
  sha: string | null,
): Promise<void> {
  if (reviewId) deps.store.setReviewFix(reviewId, summary || "(요약 없음)");
  if (!change.pr_number) return;
  const head = sha ? `커밋 ${sha.slice(0, 7)}` : "코드 변경 없음";
  await deps.github
    .commentIssue(app.repo, change.pr_number, [`### 🛠️ 파피 · ${round}차 리뷰 반영 · ${head}`, "", summary || "(요약 없음)"].join("\n"))
    .catch((err: unknown) => console.warn(`[review] PR 댓글 실패: ${describeError(err).split("\n")[0]}`));
}

function firstLine(s: string): string {
  return s.split("\n")[0].trim() || "Slack 요청";
}

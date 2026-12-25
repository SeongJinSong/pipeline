import bolt from "@slack/bolt";
import { blocksToSlackMrkdwn, toSlackMrkdwn } from "../util/mrkdwn.js";
import type { WebClient } from "@slack/web-api";
import { approveChange, isDeployRequest, offerDeploy, rejectChange } from "../flows/change.js";
import { cancelBackendDeploy, isBackendDeployRequest, linkBackend, offerBackendDeploy, parseBackendLink, runBackendDeploy } from "../flows/backenddeploy.js";
import { isAdmin } from "../flows/automerge.js";
import { isBundleRequest, offerBundle, parseHoldRequest, runBundle, setHold } from "../flows/bundle.js";
import { isReviewSwapRequest, offerReviewSwap, runReviewSwap } from "../flows/reviewswap.js";
import { isRevertRequest, revertLast } from "../flows/revert.js";
import { isPlayUploadRequest, uploadToClosedTest } from "../flows/playtest.js";
import { parseSettingRequest, runSetting } from "../flows/appsettings.js";
import { handleTodo, parseTodo } from "../flows/todo.js";
import { inviteTester, isTesterRequest } from "../flows/testers.js";
import { describeError } from "../util/errors.js";
import { isStatsRequest, parseLogRequest, showLogs, showStats } from "../flows/appstatus.js";
import { cancelIosBuild, isIosBuildRequest, namedTarget, offerIosBuild, runIosBuild, startNamedBuild } from "../flows/iosbuild.js";
import { finishFirstIosBuild, isAppSetupRequest, offerAppSetup, runAppSetup } from "../flows/appsetup.js";
import { startReleaseFix } from "../flows/release.js";
import { isStoreSubmitRequest, offerStoreSubmit, startStoreDraft } from "../flows/store.js";
import { runStoreBuild, runStoreSync } from "../flows/storesync.js";
import {
  isReviewStatusRequest,
  isReviewSubmitRequest,
  offerReviewStatus,
  offerReviewSubmit,
  runReviewCancel,
  runReviewRelease,
  runReviewSubmit,
  startReviewPoller,
} from "../flows/storereview.js";
import type { Deps, Notifier } from "../flows/context.js";
import { connectRepo } from "../flows/connect.js";
import { deleteApp, findApp } from "../flows/delete.js";
import { cancelDraft, launchDraft, reviseDraft, showDraft, startDraft } from "../flows/draft.js";
import { askBeforeDraft, confirmIdea, declineIdea } from "../flows/intent.js";
import { approveProposal, declineProposal, handleAppRequest } from "../flows/propose.js";
import { handleReviewerMention } from "../flows/review.js";
import { handleDesignMessage } from "../flows/design.js";
import { githubTools, SlackReader, slackTools } from "../integrations/agenttools.js";
import { AgentToolServer } from "../integrations/toolserver.js";
import { browserTools, Screenshotter, ShotCollector } from "../integrations/browser.js";
import { imageFiles, type SlackFileLike } from "../integrations/slackimages.js";
import { cancelConsoleOp, handleConsoleRequest, parseConsoleRequest, runConsoleOp } from "../flows/tossops.js";
import {
  ACTION_APP_SETUP,
  ACTION_RELEASE_FIX,
  ACTION_STORE_DRAFT,
  ACTION_STORE_SYNC,
  ACTION_STORE_BUILD,
  ACTION_REVIEW_SUBMIT,
  ACTION_REVIEW_CANCEL,
  ACTION_REVIEW_RELEASE,
  ACTION_REVIEW_SWAP,
  ACTION_BUNDLE_GO,
  ACTION_APP_SETUP_CANCEL,
  ACTION_APPROVE,
  ACTION_DELETE,
  ACTION_DRAFT_CANCEL,
  ACTION_DRAFT_LAUNCH,
  ACTION_DRAFT_SHOW,
  ACTION_IDEA_CONFIRM,
  ACTION_IDEA_DECLINE,
  ACTION_FIRST_IOS_DONE,
  ACTION_PROPOSAL_GO,
  ACTION_PROPOSAL_STOP,
  ACTION_REJECT,
  ACTION_TOSS_CANCEL,
  ACTION_IOS_BUILD,
  ACTION_IOS_BUILD_CANCEL,
  ACTION_BACKEND_DEPLOY,
  ACTION_BACKEND_DEPLOY_CANCEL,
  ACTION_TOSS_RUN,
  deleteConfirmBlocks,
} from "./blocks.js";

const { App } = bolt;

/**
 * 메시지가 봇의 한글 호출 이름(`@파피 …`, `파피야 …`, `파피, …`)으로 시작하면 나머지 요청을, 아니면 null.
 * Slack 자동완성으로 고른 진짜 멘션이 아니라 그냥 글자로 쓴 경우다.
 */
export function parseCallName(text: string, names: string[]): string | null {
  const t = text.trim();
  for (const name of names) {
    if (!name) continue;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = t.match(new RegExp(`^@?${esc}(?:야|아)?(?:[\\s,:!~.]+([\\s\\S]*)|$)`));
    if (m) return (m[1] ?? "").trim();
  }
  return null;
}

export function slackNotifier(client: WebClient): Notifier {
  const postOnce = async (channel: string, text: string, opts: { threadTs?: string; blocks?: unknown[] }) => {
    // 에이전트가 쓴 **굵게**·[링크](url) 를 Slack 형식으로 (docs/plans/0018)
    const res = await client.chat.postMessage({
      channel,
      text: toSlackMrkdwn(text),
      thread_ts: opts.threadTs,
      blocks: blocksToSlackMrkdwn(opts.blocks) as never,
      unfurl_links: false,
    });
    return res.ts!;
  };
  return {
    async post(channel, text, opts = {}) {
      try {
        return await postOnce(channel, text, opts);
      } catch (err) {
        // 리뷰어처럼 채널에 아직 안 들어간 봇: 공개 채널이면 들어가서 다시 올린다
        if (!String(err).includes("not_in_channel")) throw err;
        await client.conversations.join({ channel });
        return postOnce(channel, text, opts);
      }
    },
    async update(channel, ts, text, blocks) {
      await client.chat.update({ channel, ts, text: toSlackMrkdwn(text), blocks: (blocksToSlackMrkdwn(blocks) ?? []) as never });
    },
    async createChannel(name, purpose) {
      const res = await client.conversations.create({ name, is_private: false });
      const id = res.channel!.id!;
      await client.conversations.setPurpose({ channel: id, purpose }).catch(() => undefined);
      return id;
    },
    async invite(channel, userIds) {
      if (!userIds.length) return;
      await client.conversations.invite({ channel, users: userIds.join(",") }).catch((e: unknown) => {
        // already_in_channel 등은 무시
        if (!String(e).includes("already_in_channel")) throw e;
      });
    },
    async archiveChannel(channel) {
      await client.conversations.join({ channel }).catch(() => undefined);
      const info = await client.conversations.info({ channel });
      if (info.channel?.is_archived) return;
      // 같은 이름으로 새 앱을 다시 만들 수 있게 이름을 비켜준다
      const name = `${info.channel?.name ?? "app"}`.slice(0, 60);
      await client.conversations
        .rename({ channel, name: `${name}-deleted-${Date.now().toString(36)}` })
        .catch(() => undefined);
      await client.conversations.archive({ channel });
    },
    async download(url) {
      // 봇 토큰을 붙이므로 Slack 파일 주소에만 보낸다
      if (new URL(url).hostname !== "files.slack.com") throw new Error("Slack 파일 주소가 아니에요.");
      const res = await fetch(url, { headers: { Authorization: `Bearer ${client.token}` } });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || type.includes("text/html")) {
        throw new Error(`Slack 파일을 받지 못했어요 (HTTP ${res.status}). Slack 앱에 files:read 권한이 있는지 확인해 주세요.`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async upload(channel, threadTs, files, comment) {
      await client.files.uploadV2({
        channel_id: channel,
        thread_ts: threadTs,
        initial_comment: comment,
        file_uploads: files.map((f) => ({ file: f.data, filename: f.name, title: f.title })),
      });
    },
    async permalink(channel, ts) {
      const res = await client.chat.getPermalink({ channel, message_ts: ts });
      return res.permalink;
    },
  };
}

export function createSlackApp(
  deps: Omit<Deps, "notifier" | "reviewerNotifier" | "designerNotifier">,
  opts: {
    botToken: string;
    appToken: string;
    launchChannel?: string;
    /** 두 번째 Slack 앱(리뷰어) 토큰. 있으면 같은 프로세스에서 같이 돈다 */
    reviewer?: { botToken: string; appToken: string };
    /** 세 번째 Slack 앱(디피, 상세페이지) 토큰. 있으면 같은 프로세스에서 같이 돈다 (docs/DESIGNER.md) */
    designer?: { botToken: string; appToken: string };
  },
) {
  const app = new App({ token: opts.botToken, appToken: opts.appToken, socketMode: true });
  const notifier = slackNotifier(app.client);
  const reviewerApp =
    opts.reviewer && deps.runReview
      ? new App({ token: opts.reviewer.botToken, appToken: opts.reviewer.appToken, socketMode: true })
      : undefined;
  const reviewerNotifier = reviewerApp ? slackNotifier(reviewerApp.client) : undefined;
  const designerApp = opts.designer
    ? new App({ token: opts.designer.botToken, appToken: opts.designer.appToken, socketMode: true })
    : undefined;
  const designerNotifier = designerApp ? slackNotifier(designerApp.client) : undefined;
  const screenshotter = new Screenshotter({ executablePath: deps.config.BROWSER_EXECUTABLE });
  // 코드 수정 에이전트용 읽기 전용 도구 (파피 봇 토큰으로 Slack, 봇 GitHub 토큰으로 이 레포 이슈)
  // + 헤드리스 Chromium 스크린샷 (docs/plans/0011). 찍은 화면은 shots 에 모였다가 스레드에 올라간다
  const shots = deps.shots ?? new ShotCollector();
  const agentTools =
    deps.agentTools ??
    new AgentToolServer([
      ...slackTools(new SlackReader(app.client, notifier.download!.bind(notifier))),
      ...githubTools(deps.github.octokit),
      ...browserTools(screenshotter, shots),
    ]);
  const full: Deps = {
    ...deps,
    notifier,
    reviewerNotifier,
    designerNotifier,
    renderHtml: deps.renderHtml ?? ((html, o) => screenshotter.renderHtml(html, o)),
    agentTools,
    shots,
  };
  const allowed = new Set(deps.config.SLACK_ALLOWED_USERS);
  const isAllowed = (userId: string) => allowed.size === 0 || allowed.has(userId);
  // SLACK_OPEN_ACCESS=true: 워크스페이스 누구나 앱 만들기·요청 가능. 배포·레포 연결/삭제는 SLACK_ALLOWED_USERS(관리자)만.
  const canUse = (userId: string) => deps.config.SLACK_OPEN_ACCESS || isAllowed(userId);

  const fail = (where: string) => (err: unknown) => app.logger.error(`[${where}]`, err);

  // /newapp <아이디어> → 입력한 채널에 메시지를 올리고, 그 스레드에서 PRD를 같이 다듬는다
  app.command("/newapp", async ({ command, ack, respond }) => {
    await ack();
    if (!canUse(command.user_id)) {
      await respond({ response_type: "ephemeral", text: "앱을 만들 권한이 없어요. 관리자에게 SLACK_ALLOWED_USERS 추가를 요청하세요." });
      return;
    }
    const idea = command.text.trim();
    if (!idea) {
      await respond({ response_type: "ephemeral", text: "사용법: `/newapp 동네 러닝 크루 모집하는 앱`" });
      return;
    }
    const rootText = `💡 <@${command.user_id}> 새 앱 아이디어\n> ${idea.replace(/\n/g, "\n> ")}`;
    // 입력한 채널에 남긴다. 봇이 못 들어가는 곳(남의 DM 등)이면 설정된 채널이나 봇 DM으로.
    let channel = opts.launchChannel ?? command.channel_id;
    let rootTs: string;
    try {
      await app.client.conversations.join({ channel }).catch(() => undefined);
      rootTs = await notifier.post(channel, rootText);
    } catch {
      const dm = await app.client.conversations.open({ users: command.user_id });
      channel = dm.channel!.id!;
      rootTs = await notifier.post(channel, rootText);
    }
    void startDraft(full, { idea, userId: command.user_id, channel, rootTs }).catch(fail("draft"));
  });

  // /myapps → 만든 앱 목록 (/apps 는 Slack 예약어)
  app.command("/myapps", async ({ ack, respond }) => {
    await ack();
    const apps = deps.store.listApps();
    const text = apps.length
      ? apps
          .map((a) => `• *${a.name}* \`${a.slug}\` (${a.status}) ${a.slack_channel_id ? `<#${a.slack_channel_id}>` : "채널 없음"} · ${a.production_url ?? "-"} · github.com/${a.repo}`)
          .join("\n")
      : "아직 만든 앱이 없어요. `/newapp 아이디어` 로 시작하세요.";
    await respond({ response_type: "ephemeral", text });
  });

  // /connectapp <레포> → 이 채널을 이미 있는 GitHub 레포에 연결 (봇이 만들지 않은 서비스도 Slack에서 수정·배포)
  app.command("/connectapp", async ({ command, ack, respond }) => {
    await ack();
    if (!isAllowed(command.user_id)) {
      await respond({ response_type: "ephemeral", text: "레포 연결은 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요." });
      return;
    }
    if (!command.text.trim()) {
      await respond({ response_type: "ephemeral", text: "사용법: 연결할 채널에서 `/connectapp mujuhoney` 또는 `/connectapp SeongJinSong/mujuhoney`" });
      return;
    }
    await app.client.conversations.join({ channel: command.channel_id }).catch(() => undefined);
    const result = await connectRepo(deps, { repoArg: command.text, channelId: command.channel_id, userId: command.user_id });
    if (!result.ok) {
      await respond({ response_type: "ephemeral", text: result.message });
      return;
    }
    const a = result.app;
    await notifier.post(
      command.channel_id,
      [
        `🔗 <@${command.user_id}> 님이 이 채널을 \`${a.repo}\` 에 연결했어요.`,
        `• 사용법: 이 채널에서 \`@봇 요구사항\` → 코드 수정 → PR${result.vercel ? " + 프리뷰" : ""} → [🚀 배포] 버튼으로 반영`,
        `• 배포: ${result.vercel ? `Vercel (${a.production_url ?? "프로젝트 연결됨"})` : "main 머지 시 레포의 자동 배포(Cloudflare 등)로 반영"}`,
        `• 같은 스레드에서 다시 멘션하면 같은 PR에 이어서 고쳐요.`,
      ].join("\n"),
    );
  });

  // /deleteapp <앱 이름|슬러그|#채널> → 확인 버튼 → 레포·Vercel 삭제, 채널 보관
  app.command("/deleteapp", async ({ command, ack, respond }) => {
    await ack();
    if (!isAllowed(command.user_id)) {
      await respond({ response_type: "ephemeral", text: "앱을 지울 권한이 없어요." });
      return;
    }
    const query = command.text.trim();
    const target = query ? findApp(deps, query) : deps.store.getAppByChannel(command.channel_id);
    if (!target) {
      const names = deps.store.listApps().map((a) => `\`${a.slug}\``).join(", ") || "없음";
      await respond({ response_type: "ephemeral", text: `어떤 앱인지 못 찾았어요. 사용법: \`/deleteapp knit-counter\`\n지금 있는 앱: ${names}` });
      return;
    }
    await respond({ response_type: "ephemeral", text: `${target.name} 삭제 확인`, blocks: deleteConfirmBlocks(target) as never });
  });

  app.action(ACTION_DELETE, async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "앱을 지울 권한이 없어요." });
      return;
    }
    const appId = Number((action as { value?: string }).value);
    await respond({ replace_original: true, text: "🗑 지우는 중…" });
    try {
      const result = await deleteApp(full, appId);
      await respond({ replace_original: true, text: result.lines.join("\n") });
    } catch (err) {
      fail("delete")(err);
      await respond({ replace_original: true, text: `❌ 삭제 중 오류: ${String(err).slice(0, 500)}` });
    }
  });

  const stripMentions = (text: string) => text.replace(/<@[A-Z0-9]+>/g, "").trim();

  // 같은 PRD 스레드의 작업은 한 줄로 (동시에 두 번 고치지 않게)
  const onDraftMessage = (draftId: number, userId: string, message: string, files?: SlackFileLike[]) =>
    deps.queue.run(`draft-${draftId}`, () => reviseDraft(full, draftId, { userId, message, files })).catch(fail("revise"));

  /**
   * @파피 멘션
   * - PRD 스레드 안: PRD 수정
   * - 앱 채널: 요구사항 → 코드 수정 (그 메시지 아래 스레드, 같은 스레드면 같은 PR)
   * - 그 밖의 채널: 새 앱 아이디어로 PRD 를 만들지 먼저 묻는다 → [PRD 만들기]를 누르면 그 스레드에서 PRD 시작
   * - 어디서든 `콘솔 …` 으로 시작하면: 앱인토스 콘솔 작업 (관리자만. 토스 계정 권한으로 콘솔을 바꾼다)
   */
  type SlackFile = SlackFileLike;
  const onMention = async (event: { channel: string; ts: string; thread_ts?: string; user?: string; text: string; files?: SlackFile[] }) => {
    const client = app.client;
    const threadTs = event.thread_ts ?? event.ts;
    const user = event.user ?? "";
    const text = stripMentions(event.text);
    const reply = (t: string) => client.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text: t });

    if (!canUse(user)) {
      await reply("요청은 기록해 둘게요. 앱 만들기·코드 수정은 승인된 멤버만 할 수 있어요.");
      return;
    }

    const consoleRequest = parseConsoleRequest(text);
    if (consoleRequest !== null) {
      if (!isAllowed(user)) {
        await reply("앱인토스 콘솔 작업은 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
        return;
      }
      await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
      const appRecord = deps.store.getAppByChannel(event.channel);
      void handleConsoleRequest(full, {
        channel: event.channel,
        threadTs,
        userId: user,
        request: consoleRequest,
        app: appRecord,
        images: (event.files ?? [])
          .filter((f) => f.url_private && f.mimetype?.startsWith("image/"))
          .map((f) => ({ url: f.url_private!, mimetype: f.mimetype!, name: f.name ?? "image" })),
      }).catch(
        fail("toss-console"),
      );
      return;
    }

    // 스크린샷만 붙이고 글을 안 쓴 경우도 받는다
    const images = imageFiles(event.files);
    const draft = event.thread_ts ? deps.store.getDraftByThread(event.channel, event.thread_ts) : undefined;
    if (draft) {
      if (!text && !images.length) return;
      await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
      void onDraftMessage(draft.id, user, text, images);
      return;
    }

    const target = deps.store.getAppByChannel(event.channel);
    if (target) {
      if (!text && !images.length) return;
      // "할 일: …", "할 일 보여줘", "할 일 12번 끝" (docs/plans/0039)
      const todo = images.length ? null : parseTodo(text);
      if (todo) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void handleTodo(full, target, { threadTs, userId: user, command: todo }).catch(fail("todo"));
        return;
      }
      // "지금까지 한 거 내줘": 묶어서 낼 목록. 버튼은 관리자에게만 (docs/plans/0040)
      if (!images.length && isBundleRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void offerBundle(full, target, threadTs, { admin: isAdmin(deps, user) }).catch(fail("bundle"));
        return;
      }
      // "145번은 보류해줘" / "심사 빌드 바꿔줘": 관리자만
      const hold = images.length ? null : parseHoldRequest(text);
      const swap = !images.length && isReviewSwapRequest(text);
      if (hold || swap) {
        if (!isAdmin(deps, user)) {
          await reply("PR 보류와 심사 빌드 바꾸기는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
          return;
        }
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void (hold ? setHold(full, target, threadTs, hold) : offerReviewSwap(full, target, threadTs)).catch(fail("bundle"));
        return;
      }
      // "앱 출시 준비해줘": 대상 버튼. 시작은 관리자만 (docs/plans/0022)
      if (!images.length && isAppSetupRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void offerAppSetup(full, target, threadTs).catch(fail("app-setup-offer"));
        return;
      }
      // "스토어 제출 준비해줘": 레포 store/ 점검표와 [스토어 정보 초안 만들기] (docs/plans/0024). 읽기만 해서 누구나
      if (!images.length && isStoreSubmitRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void offerStoreSubmit(full, target, threadTs).catch(fail("store-offer"));
        return;
      }
      // "심사 제출해줘" / "심사 상태": 제출 전 검사와 [심사 제출], 심사 결과 알림 (docs/plans/0027). 읽기만 해서 누구나
      if (!images.length && isReviewSubmitRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void offerReviewSubmit(full, target, threadTs).catch(fail("review-offer"));
        return;
      }
      if (!images.length && isReviewStatusRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void offerReviewStatus(full, target, threadTs).catch(fail("review-status"));
        return;
      }
      // "되돌려줘": 마지막 머지를 되돌리는 PR 과 배포 (관리자만, docs/plans/0033)
      if (!images.length && isRevertRequest(text)) {
        if (!isAdmin(deps, user)) {
          await reply("되돌리기는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
          return;
        }
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void revertLast(full, target, { threadTs, inThread: Boolean(event.thread_ts), userId: user }).catch(fail("revert"));
        return;
      }
      // "가입자 몇 명이야?" / "서버 로그 보여줘": 읽기만 하지만 운영 정보라 관리자만 (docs/plans/0032)
      const logMinutes = images.length ? null : parseLogRequest(text);
      if (!images.length && (logMinutes !== null || isStatsRequest(text))) {
        if (!isAllowed(user)) {
          await reply("가입자 수와 서버 로그는 관리자(SLACK_ALLOWED_USERS)만 볼 수 있어요.");
          return;
        }
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        void (logMinutes !== null ? showLogs(full, target, threadTs, logMinutes) : showStats(full, target, threadTs)).catch(fail("app-status"));
        return;
      }
      // 관리자가 말하면 버튼 없이 바로: 테스터 초대, 서버 설정, Play 비공개 테스트 (docs/plans/0034)
      const setting = images.length ? null : parseSettingRequest(text);
      const tester = !images.length && isTesterRequest(text);
      const play = !images.length && isPlayUploadRequest(text);
      if (setting || tester || play) {
        if (!isAdmin(deps, user)) {
          await reply("테스터 초대, 서버 설정, Play 업로드는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요.");
          return;
        }
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        const work = setting ? runSetting(full, target, threadTs, setting) : tester ? inviteTester(full, target, threadTs, text) : uploadToClosedTest(full, target, threadTs, text, user);
        void work.catch(fail("app-ops"));
        return;
      }
      // "iOS 빌드해줘" 는 코드 수정이 아니라 앱 빌드 (docs/plans/0016). 관리자가 대상을 정해 말하면 바로, 아니면 고르는 버튼
      if (!images.length && isIosBuildRequest(text)) {
        await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
        const named = isAdmin(deps, user) ? namedTarget(text) : null;
        if (named) {
          void startNamedBuild(full, target, threadTs, named, user).catch(async (err: unknown) => {
            fail("ios-build")(err);
            await reply(`❌ 빌드를 시작하거나 지켜보다 오류가 났어요: ${describeError(err).split("\n")[0].slice(0, 300)}`);
          });
          return;
        }
        void offerIosBuild(full, target, threadTs).catch(fail("ios-build-offer"));
        return;
      }
      // "백엔드 연결 4103": 서버에 이미 돌던 백엔드를 배포 대상으로 (관리자만, docs/plans/0019)
      const linkPort = images.length ? null : parseBackendLink(text);
      if (linkPort) {
        if (!isAllowed(user)) {
          await client.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text: "백엔드 연결은 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요." });
          return;
        }
        void linkBackend(full, target, threadTs, linkPort).catch(fail("backend-link"));
        return;
      }
      // "운영 배포해줘": 이 스레드에 머지 전 PR 이 있으면 그 [배포](머지) 버튼, 아니면 main 백엔드 [운영 배포] 버튼
      if (!images.length && isBackendDeployRequest(text)) {
        const open = event.thread_ts ? deps.store.getOpenChangeByThread(target.id, threadTs) : undefined;
        if (open?.status === "preview") {
          void offerDeploy(full, target, threadTs).catch(fail("deploy-offer"));
        } else {
          await client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
          void offerBackendDeploy(full, target, threadTs).catch(fail("backend-deploy-offer"));
        }
        return;
      }
      // "배포해줘" 는 코드 수정이 아니라 [배포] 버튼을 다시 띄운다 (말만으로 머지하지 않음, docs/plans/0012)
      if (event.thread_ts && !images.length && isDeployRequest(text)) {
        const offered = await offerDeploy(full, target, threadTs).catch((err: unknown) => {
          fail("deploy-offer")(err);
          return true;
        });
        if (offered) return;
      }
      const name = deps.queue.pending(target.slug) ? "hourglass_flowing_sand" : "eyes";
      await client.reactions.add({ channel: event.channel, timestamp: event.ts, name }).catch(() => undefined);
      void handleAppRequest(full, target, {
        threadTs,
        userId: user,
        request: text || "첨부한 스크린샷을 보고 문제를 찾아 고쳐줘",
        images,
      }).catch(fail("change"));
      return;
    }

    if (!text) {
      await reply("새 앱 아이디어를 같이 적어주세요. 예: `@파피 동네 러닝 크루 모집 앱`");
      return;
    }
    // 바로 PRD 를 만들지 않고 먼저 묻는다 (서버·콘솔 확인 같은 다른 요청이 PRD 로 빠지지 않게)
    void askBeforeDraft(full, { idea: text, userId: user, channel: event.channel, threadTs, files: images }).catch(
      fail("ask-draft"),
    );
  };

  app.event("app_mention", async ({ event }) => {
    await onMention(event);
  });

  /** 사람이 리뷰어를 부름: 이 스레드 PR 을 다시 리뷰 (리뷰어는 읽기만, 고치는 건 파피) */
  const onReviewerCall = async (event: { channel: string; ts: string; thread_ts?: string; user?: string; text: string }) => {
    if (!reviewerApp) return;
    const user = event.user ?? "";
    const threadTs = event.thread_ts ?? event.ts;
    if (!canUse(user)) {
      await reviewerApp.client.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text: "리뷰 요청은 승인된 멤버만 할 수 있어요." });
      return;
    }
    await reviewerApp.client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
    void handleReviewerMention(full, { channel: event.channel, threadTs, userId: user, text: stripMentions(event.text) }).catch(
      fail("reviewer"),
    );
  };

  reviewerApp?.event("app_mention", async ({ event }) => {
    await onReviewerCall(event);
  });

  /** 디피: 스토리 → 상세페이지 초안. 같은 스레드 일은 한 줄로 */
  const onDesignerCall = async (event: { channel: string; ts: string; thread_ts?: string; user?: string; text: string; files?: SlackFile[] }) => {
    if (!designerApp) return;
    const user = event.user ?? "";
    const threadTs = event.thread_ts ?? event.ts;
    if (!canUse(user)) {
      await designerApp.client.chat.postMessage({ channel: event.channel, thread_ts: threadTs, text: "디피는 승인된 멤버만 부를 수 있어요." });
      return;
    }
    await designerApp.client.reactions.add({ channel: event.channel, timestamp: event.ts, name: "eyes" }).catch(() => undefined);
    void deps.queue
      .run(`design-${event.channel}-${threadTs}`, () =>
        handleDesignMessage(full, { channel: event.channel, threadTs, userId: user, text: stripMentions(event.text), files: event.files }),
      )
      .catch(fail("designer"));
  };

  designerApp?.event("app_mention", async ({ event }) => {
    await onDesignerCall(event as typeof event & { files?: SlackFile[] });
  });

  // 디피 스레드에서는 멘션 없이 답해도 고친다. `디피야 …` 로 시작하면 멘션처럼
  designerApp?.message(async ({ message, context }) => {
    const m = message as { subtype?: string; bot_id?: string; thread_ts?: string; ts: string; text?: string; user?: string; channel: string; files?: SlackFile[] };
    if ((m.subtype && m.subtype !== "file_share") || m.bot_id || !m.user) return;
    const text = m.text ?? "";
    if (!text && !imageFiles(m.files).length) return;
    if (context.botUserId && text.includes(`<@${context.botUserId}>`)) return; // app_mention 이 처리
    const called = parseCallName(text, deps.config.DESIGNER_CALL_NAMES ?? []);
    if (called !== null) {
      await onDesignerCall({ ...m, text: called });
      return;
    }
    if (m.thread_ts && deps.store.getDesignByThread(m.channel, m.thread_ts)) {
      // 다른 봇을 부른 글(`@파피 …`, `리비야 …`)은 디피 일이 아니다
      const others = [...(deps.config.BOT_CALL_NAMES ?? []), ...(deps.config.REVIEWER_CALL_NAMES ?? [])];
      if (parseCallName(text, others) !== null || /<@[A-Z0-9]+>/.test(text)) return;
      await onDesignerCall({ ...m, text });
    }
  });

  // PRD 스레드에서는 멘션 없이 답해도 PRD를 고친다 (message.channels 이벤트 구독 필요)
  app.message(async ({ message, context }) => {
    const m = message as {
      subtype?: string;
      bot_id?: string;
      thread_ts?: string;
      ts: string;
      text?: string;
      user?: string;
      channel: string;
      files?: SlackFile[];
    };
    // file_share: 이미지(스크린샷)를 붙인 메시지. 글 없이 이미지만 올린 PRD 스레드 답도 받는다
    if ((m.subtype && m.subtype !== "file_share") || m.bot_id || !m.user) return;
    if (!m.text && !imageFiles(m.files).length) return;
    m.text ??= "";
    if (context.botUserId && m.text.includes(`<@${context.botUserId}>`)) return; // app_mention 이 처리
    // `리뷰어야 …` 로 부르면 리뷰어에게 (리뷰어 앱은 메시지 구독 없이 멘션만 받는다)
    if (reviewerApp) {
      const forReviewer = parseCallName(m.text, deps.config.REVIEWER_CALL_NAMES ?? []);
      if (forReviewer !== null) {
        await onReviewerCall({ channel: m.channel, ts: m.ts, thread_ts: m.thread_ts, user: m.user, text: forReviewer });
        return;
      }
    }
    // `@파피 …` / `파피야 …` 처럼 한글 이름으로 부르면 멘션처럼 처리 (Slack 봇 표시 이름은 한글을 못 쓴다)
    const called = parseCallName(m.text, deps.config.BOT_CALL_NAMES ?? []);
    if (called !== null) {
      await onMention({ channel: m.channel, ts: m.ts, thread_ts: m.thread_ts, user: m.user, text: called, files: m.files });
      return;
    }
    if (!m.thread_ts) return;
    // 추천안에 답을 기다리는 스레드도 멘션 없이 받는다. 다른 사람·봇을 부른 글은 아니다 (docs/plans/0029)
    const target = deps.store.getAppByChannel(m.channel);
    if (target && deps.store.getOpenProposal(target.id, m.thread_ts)) {
      const images = imageFiles(m.files);
      if (!canUse(m.user) || /<@[A-Z0-9]+>/.test(m.text) || parseCallName(m.text, deps.config.DESIGNER_CALL_NAMES ?? []) !== null) return;
      if (!m.text.trim() && !images.length) return;
      await app.client.reactions.add({ channel: m.channel, timestamp: m.ts, name: "eyes" }).catch(() => undefined);
      void handleAppRequest(full, target, {
        threadTs: m.thread_ts,
        userId: m.user,
        request: m.text.trim() || "첨부한 스크린샷을 추천안에 반영해줘",
        images,
      }).catch(fail("proposal"));
      return;
    }
    const draft = deps.store.getDraftByThread(m.channel, m.thread_ts);
    if (!draft || draft.status !== "drafting" || !canUse(m.user)) return;
    const text = stripMentions(m.text);
    const images = imageFiles(m.files);
    if (!text && !images.length) return;
    await app.client.reactions.add({ channel: m.channel, timestamp: m.ts, name: "eyes" }).catch(() => undefined);
    void onDraftMessage(draft.id, m.user, text, images);
  });

  app.action(ACTION_DRAFT_LAUNCH, async ({ ack, body, action, respond }) => {
    await ack();
    if (!canUse(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "출시 권한이 없어요." });
      return;
    }
    const draftId = Number((action as { value?: string }).value);
    void deps.queue.run(`draft-${draftId}`, () => launchDraft(full, draftId, body.user.id)).catch(fail("launch"));
  });

  app.action(ACTION_DRAFT_SHOW, async ({ ack, action }) => {
    await ack();
    void showDraft(full, Number((action as { value?: string }).value)).catch(fail("show"));
  });

  app.action(ACTION_DRAFT_CANCEL, async ({ ack, body, action, respond }) => {
    await ack();
    if (!canUse(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "권한이 없어요." });
      return;
    }
    void cancelDraft(full, Number((action as { value?: string }).value), body.user.id).catch(fail("cancel"));
  });

  app.action(ACTION_APPROVE, async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "배포는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요." });
      return;
    }
    const changeId = Number((action as { value?: string }).value);
    // 누른 버튼 메시지: 머지 뒤 버튼을 걷어 내고 결과를 붙인다 (docs/plans/0017)
    const msg = (body as { message?: { ts?: string; blocks?: unknown[] } }).message;
    const clicked = msg?.ts ? { ts: msg.ts, blocks: msg.blocks } : undefined;
    void approveChange(full, changeId, body.user.id, clicked).catch(fail("approve"));
  });

  app.action(ACTION_REJECT, async ({ ack, body, action, respond }) => {
    await ack();
    if (!canUse(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "권한이 없어요." });
      return;
    }
    const changeId = Number((action as { value?: string }).value);
    void rejectChange(full, changeId, body.user.id).catch(fail("reject"));
  });

  for (const [id, run] of [
    [ACTION_PROPOSAL_GO, approveProposal],
    [ACTION_PROPOSAL_STOP, declineProposal],
  ] as const) {
    app.action(id, async ({ ack, body, action, respond }) => {
      await ack();
      if (!canUse(body.user.id)) {
        await respond({ response_type: "ephemeral", replace_original: false, text: "개발을 시작할 권한이 없어요." });
        return;
      }
      const msg = (body as { message?: { ts?: string } }).message;
      void run(full, Number((action as { value?: string }).value), body.user.id, msg?.ts ? { ts: msg.ts } : undefined).catch(async (err: unknown) => {
        await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) }).catch(() => undefined);
        fail("proposal")(err);
      });
    });
  }

  app.action(ACTION_IDEA_CONFIRM, async ({ ack, body, action, respond }) => {
    await ack();
    if (!canUse(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "앱을 만들 권한이 없어요." });
      return;
    }
    await confirmIdea(full, String((action as { value?: string }).value), body.user.id).catch(async (err: unknown) => {
      await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) });
    });
  });

  app.action(ACTION_IDEA_DECLINE, async ({ ack, action }) => {
    await ack();
    void declineIdea(full, String((action as { value?: string }).value)).catch(fail("idea-decline"));
  });

  app.action(ACTION_TOSS_RUN, async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "앱인토스 콘솔 작업은 관리자만 실행할 수 있어요." });
      return;
    }
    await runConsoleOp(full, String((action as { value?: string }).value), body.user.id).catch(async (err: unknown) => {
      await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) });
    });
  });

  app.action(ACTION_TOSS_CANCEL, async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "권한이 없어요." });
      return;
    }
    void cancelConsoleOp(full, String((action as { value?: string }).value), body.user.id).catch(fail("toss-cancel"));
  });

  // 대상마다 버튼이 있어 action_id 가 `ios_build_run:<대상>` (docs/plans/0018). 예전 버튼은 `ios_build_run`
  app.action(new RegExp(`^${ACTION_IOS_BUILD}(:|$)`), async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "앱 빌드는 관리자(SLACK_ALLOWED_USERS)만 시작할 수 있어요." });
      return;
    }
    void runIosBuild(full, String((action as { value?: string }).value), body.user.id).catch(async (err: unknown) => {
      await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) }).catch(() => undefined);
      fail("ios-build")(err);
    });
  });

  for (const [id, run] of [
    [new RegExp(`^${ACTION_APP_SETUP}:`), runAppSetup],
    [ACTION_FIRST_IOS_DONE, finishFirstIosBuild],
    [ACTION_RELEASE_FIX, startReleaseFix],
    [ACTION_STORE_DRAFT, startStoreDraft],
    [ACTION_STORE_SYNC, runStoreSync],
    [new RegExp(`^${ACTION_STORE_BUILD}:`), runStoreBuild],
    [ACTION_REVIEW_SUBMIT, runReviewSubmit],
    [ACTION_REVIEW_CANCEL, runReviewCancel],
    [ACTION_REVIEW_RELEASE, runReviewRelease],
    [ACTION_REVIEW_SWAP, runReviewSwap],
    [ACTION_BUNDLE_GO, runBundle],
  ] as const) {
    app.action(id, async ({ ack, body, action, respond }) => {
      await ack();
      if (!isAllowed(body.user.id)) {
        await respond({ response_type: "ephemeral", replace_original: false, text: "앱 출시 준비는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요." });
        return;
      }
      const msg = (body as { message?: { ts: string; thread_ts?: string } }).message;
      if (!msg) return;
      void run(full, String((action as { value?: string }).value), body.user.id, { ts: msg.ts, threadTs: msg.thread_ts ?? msg.ts }).catch(async (err: unknown) => {
        await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) }).catch(() => undefined);
        fail("app-setup")(err);
      });
    });
  }

  app.action(ACTION_APP_SETUP_CANCEL, async ({ ack, body, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) return;
    await respond({ replace_original: true, text: `<@${body.user.id}> 님이 앱 출시 준비를 취소했어요.` });
  });

  app.action(ACTION_BACKEND_DEPLOY, async ({ ack, body, action, respond }) => {
    await ack();
    if (!isAllowed(body.user.id)) {
      await respond({ response_type: "ephemeral", replace_original: false, text: "운영 배포는 관리자(SLACK_ALLOWED_USERS)만 할 수 있어요." });
      return;
    }
    void runBackendDeploy(full, String((action as { value?: string }).value), body.user.id).catch(async (err: unknown) => {
      await respond({ response_type: "ephemeral", replace_original: false, text: String((err as Error).message ?? err) }).catch(() => undefined);
      fail("backend-deploy")(err);
    });
  });

  app.action(ACTION_BACKEND_DEPLOY_CANCEL, async ({ ack, body, action }) => {
    await ack();
    if (!isAllowed(body.user.id)) return;
    void cancelBackendDeploy(full, String((action as { value?: string }).value), body.user.id).catch(fail("backend-deploy-cancel"));
  });

  app.action(ACTION_IOS_BUILD_CANCEL, async ({ ack, body, action }) => {
    await ack();
    if (!isAllowed(body.user.id)) return;
    void cancelIosBuild(full, String((action as { value?: string }).value), body.user.id).catch(fail("ios-build-cancel"));
  });

  return {
    /** 파피 Bolt 앱 (테스트·로그용) */
    app,
    reviewerApp,
    designerApp,
    async start() {
      await app.start();
      startReviewPoller(full);
      if (reviewerApp) await reviewerApp.start();
      if (designerApp) await designerApp.start();
    },
  };
}

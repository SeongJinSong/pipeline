import { randomUUID } from "node:crypto";
import { APPS_IN_TOSS_CONSOLE_URL } from "../integrations/appsintoss.js";
import type { ConsoleAction } from "../integrations/tossconsole.js";
import { tossOpBlocks } from "../slack/blocks.js";
import { describeError } from "../util/errors.js";
import type { AppRecord } from "../store.js";
import type { Deps } from "./context.js";
import { uploadDefaultBranch } from "./toss.js";

/**
 * Slack `@pipeline 콘솔 …` → 앱인토스 콘솔 MCP 작업.
 * 조회는 바로 답하고, 바뀌는 작업은 계획을 보여 준 뒤 [실행] 버튼을 눌러야 한다.
 * 확인 대기 중인 작업은 메모리에만 둔다 (봇이 재시작되면 버튼이 만료된다).
 */

export interface TossOp {
  id: string;
  channel: string;
  threadTs: string;
  userId: string;
  request: string;
  context: string;
  actions: ConsoleAction[];
  status: "pending" | "running" | "done" | "cancelled";
  messageTs: string;
  createdAt: number;
}

const OP_TTL_MS = 24 * 60 * 60 * 1000;
const ops = new Map<string, TossOp>();
const QUEUE_KEY = "toss-console";

/** `콘솔 …`, `토스 콘솔 …`, `앱인토스 콘솔 …`, `toss console …` 이면 나머지 요청을, 아니면 null */
export function parseConsoleRequest(text: string): string | null {
  const m = text.trim().match(/^(?:(?:앱인토스|토스|toss)\s*)?(?:콘솔|console)(?:[\s:,]+([\s\S]*))?$/i);
  if (!m) return null;
  return (m[1] ?? "").trim();
}

/** "번들 올려줘", "main 업로드" 처럼 번들 업로드를 바라는 요청 */
export function isBundleUploadRequest(request: string): boolean {
  return /(번들|빌드|main|메인|최신\s*버전).*(올려|업로드|배포)|^(업로드|올려)/i.test(request) && !/(검토|심사|롤백|출시)/.test(request);
}

function contextFor(app: AppRecord | undefined): string {
  const lines = [`앱인토스 콘솔: ${APPS_IN_TOSS_CONSOLE_URL}`];
  if (app) {
    lines.push(
      `이 Slack 채널은 앱 "${app.name}" 의 채널이다. 요청에 앱 이름이 없으면 이 앱을 말한다.`,
      `이 앱의 appName 은 보통 \`${app.slug}\` 이다 (레포 apps-in-toss.config 의 appName). 콘솔 목록에서 맞는 앱을 확인한다.`,
    );
  }
  return lines.join("\n");
}

export async function handleConsoleRequest(
  deps: Deps,
  args: {
    channel: string;
    threadTs: string;
    userId: string;
    request: string;
    app?: AppRecord;
    /** 요청 메시지에 붙인 이미지 (앱 로고 등) */
    images?: Array<{ url: string; mimetype: string; name: string }>;
  },
): Promise<void> {
  const { channel, threadTs } = args;
  const console_ = deps.tossConsole;
  if (!console_?.enabled) {
    await deps.notifier.post(
      channel,
      "앱인토스 콘솔 MCP 가 봇 서버에서 꺼져 있어요. pipeline deploy/README 의 '앱인토스 콘솔 MCP' 를 따라 등록·로그인한 뒤 `TOSS_CONSOLE_MCP=true` 로 켜 주세요.",
      { threadTs },
    );
    return;
  }
  if (!args.request) {
    await deps.notifier.post(
      channel,
      "예: `@파피 콘솔 앱 상태 알려줘`, `@파피 콘솔 번들 올려줘`(앱 채널), `@파피 콘솔 카페인 아웃 최신 번들 검토 요청해줘`, 로고 이미지를 붙여 `@파피 콘솔 ○○ 앱 만들어줘`",
      { threadTs },
    );
    return;
  }
  // 번들 올리기는 봇이 직접 한다 (빌드가 필요해서 콘솔 에이전트가 할 수 없다)
  if (isBundleUploadRequest(args.request)) {
    if (!args.app) {
      await deps.notifier.post(
        channel,
        "번들은 앱 채널에서 올려 주세요. 그 채널에 연결된 레포의 main 을 빌드해서 올려요. 연결이 안 돼 있으면 `/connectapp 레포` 로 먼저 연결해 주세요.",
        { threadTs },
      );
      return;
    }
    const app = args.app;
    const ts = await deps.notifier.post(channel, `📦 \`${app.repo}\` main 을 빌드해서 앱인토스에 올리고 있어요… (2~4분)`, { threadTs });
    await deps.queue.run(app.slug, async () => {
      try {
        const text = await uploadDefaultBranch(deps, app, `main · Slack 요청 (${args.request.slice(0, 80)})`);
        await deps.notifier.update(channel, ts, text);
      } catch (err) {
        console.error(err);
        await deps.notifier.update(channel, ts, `⚠️ 번들을 올리지 못했어요.\n\`\`\`${describeError(err).slice(0, 1200)}\`\`\``);
      }
    });
    return;
  }

  const ts = await deps.notifier.post(channel, "🔎 앱인토스 콘솔을 확인하고 있어요…", { threadTs });
  let context = contextFor(args.app);
  await deps.queue.run(QUEUE_KEY, async () => {
    try {
      // 붙인 이미지는 먼저 콘솔에 올려 두고 (콘솔 화면은 안 바뀜) 그 업로드 값을 계획에 넘긴다
      const images = args.images ?? [];
      if (images.length) {
        if (!deps.notifier.download || !console_.uploadImage) throw new Error("이미지 첨부를 처리할 수 없어요.");
        const lines: string[] = [];
        for (const img of images.slice(0, 3)) {
          const data = await deps.notifier.download(img.url);
          const up = await console_.uploadImage({ data, mimetype: img.mimetype, name: img.name });
          lines.push(`- "${img.name}": uploadId ${up.uploadId}${up.uri ? `, uri ${up.uri}` : ""}`);
        }
        context += `\n요청에 붙인 이미지를 콘솔에 미리 올려 두었다. 앱 아이콘(로고) 등이 필요하면 이 값을 쓴다 (iconUploadId 또는 iconUri):\n${lines.join("\n")}`;
      }
      const plan = await console_.plan(args.request, context);
      if (!plan.actions.length) {
        await deps.notifier.update(channel, ts, plan.answer || "확인했어요.", [
          { type: "section", text: { type: "mrkdwn", text: (plan.answer || "확인했어요.").slice(0, 2900) } },
        ]);
        return;
      }
      prune();
      const op: TossOp = {
        id: randomUUID(),
        channel,
        threadTs,
        userId: args.userId,
        request: args.request,
        context,
        actions: plan.actions,
        status: "pending",
        messageTs: ts,
        createdAt: Date.now(),
      };
      ops.set(op.id, op);
      await deps.notifier.update(channel, ts, "앱인토스 콘솔 작업 확인", tossOpBlocks(op.id, plan.answer, plan.actions));
    } catch (err) {
      console.error(err);
      await deps.notifier.update(channel, ts, `⚠️ 앱인토스 콘솔 확인에 실패했어요.\n\`\`\`${describeError(err).slice(0, 1200)}\`\`\``);
    }
  });
}

export async function runConsoleOp(deps: Deps, opId: string, userId: string): Promise<void> {
  const op = ops.get(opId);
  if (!op || Date.now() - op.createdAt > OP_TTL_MS) {
    throw new Error("이 확인 요청은 만료됐어요. 다시 요청해 주세요.");
  }
  if (op.status !== "pending") return; // 두 번 눌러도 한 번만
  op.status = "running";
  const list = op.actions.map((a) => `• \`${a.tool}\` ${a.summary}`).join("\n");
  await deps.notifier.update(op.channel, op.messageTs, `⏳ <@${userId}> 님이 실행을 눌렀어요. 진행 중…\n${list}`);
  await deps.queue.run(QUEUE_KEY, async () => {
    try {
      const summary = await deps.tossConsole!.execute(op.request, op.context, op.actions);
      op.status = "done";
      await deps.notifier.update(op.channel, op.messageTs, `✅ <@${userId}> 님이 실행했어요.\n${list}`);
      await deps.notifier.post(op.channel, summary || "실행했어요.", { threadTs: op.threadTs });
    } catch (err) {
      op.status = "done";
      console.error(err);
      await deps.notifier.update(op.channel, op.messageTs, `⚠️ 실행 중 문제가 생겼어요.\n${list}`);
      await deps.notifier.post(op.channel, `\`\`\`${describeError(err).slice(0, 1200)}\`\`\``, { threadTs: op.threadTs });
    }
  });
}

export async function cancelConsoleOp(deps: Deps, opId: string, userId: string): Promise<void> {
  const op = ops.get(opId);
  if (!op || op.status !== "pending") return;
  op.status = "cancelled";
  ops.delete(opId);
  await deps.notifier.update(op.channel, op.messageTs, `✋ <@${userId}> 님이 취소했어요. 콘솔은 바뀌지 않았어요.`);
}

function prune(): void {
  const now = Date.now();
  for (const [id, op] of ops) if (now - op.createdAt > OP_TTL_MS) ops.delete(id);
}

/** 테스트용 */
export function _pendingOps(): Map<string, TossOp> {
  return ops;
}

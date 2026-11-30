import { AppSpecSchema, type AppSpec, type SpecTurn } from "../integrations/claude.js";
import { fetchImages, type SlackFileLike } from "../integrations/slackimages.js";
import { draftBlocks, revisionBlocks } from "../slack/blocks.js";
import type { DraftRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import type { Deps } from "./context.js";
import { launchApp } from "./launch.js";
import { specChanges } from "./specdiff.js";

/**
 * 아이디어 하나 = Slack 스레드 하나.
 * 스레드에 PRD(스펙)를 올리고, 같은 스레드의 대화로 PRD를 고친 뒤, [🚀 출시] 버튼으로 레포·채널·배포까지 간다.
 * 대화는 DB(drafts.history_json)에 쌓아 매번 Claude에 넘기므로 맥락이 유지되고, 출시하면 SPEC.md 에도 남는다.
 */

const MAX_HISTORY = 30;

export const draftSpec = (d: DraftRecord): AppSpec => AppSpecSchema.parse(JSON.parse(d.spec_json));
export const draftHistory = (d: DraftRecord): SpecTurn[] => JSON.parse(d.history_json) as SpecTurn[];

/** rootTs: 스레드를 달 메시지 (/newapp 이 올린 메시지 또는 @파피 멘션 메시지) */
export async function startDraft(
  deps: Deps,
  args: { idea: string; userId: string; channel: string; rootTs: string; files?: SlackFileLike[] },
): Promise<DraftRecord> {
  const { store, claude, notifier } = deps;
  const { images, failed } = await fetchImages(args.files, notifier.download?.bind(notifier));
  const idea = withImageMark(args.idea, images.length);
  const draft = store.createDraft({ channel_id: args.channel, thread_ts: args.rootTs, idea, created_by: args.userId });
  const status = await notifier.post(args.channel, `📝 PRD 정리 중… (1~2분)${imageStatus(images.length, failed)}`, {
    threadTs: args.rootTs,
  });
  try {
    const spec = await claude.ideaToSpec(idea, images);
    store.updateDraft(draft.id, { spec_json: JSON.stringify(spec), prd_ts: status, prd_version: 1 });
    await notifier.update(args.channel, status, `📋 ${spec.name} PRD 초안`, draftBlocks(spec, draft.id, { version: 1 }));
  } catch (err) {
    console.error(err);
    store.updateDraft(draft.id, { status: "cancelled" });
    await notifier.update(args.channel, status, `❌ PRD 정리 중 오류: \`\`\`${describeError(err).slice(0, 1500)}\`\`\``);
  }
  return store.getDraft(draft.id)!;
}

/** 스레드 대화로 PRD 수정 */
export async function reviseDraft(
  deps: Deps,
  draftId: number,
  args: { userId: string; message: string; files?: SlackFileLike[] },
): Promise<void> {
  const { store, claude, notifier } = deps;
  const draft = store.getDraft(draftId);
  if (!draft) return;
  if (draft.status !== "drafting") {
    await notifier.post(draft.channel_id, statusNote(draft), { threadTs: draft.thread_ts });
    return;
  }
  const { images, failed } = await fetchImages(args.files, notifier.download?.bind(notifier));
  const message = withImageMark(args.message || "(글 없이 이미지만 보냄)", images.length);
  const status = await notifier.post(draft.channel_id, `✏️ PRD 반영 중…${imageStatus(images.length, failed)}`, {
    threadTs: draft.thread_ts,
  });
  try {
    const history = draftHistory(draft);
    const revision = await claude.reviseSpec(draft.idea, draftSpec(draft), history, message, images);
    const next: SpecTurn[] = [
      ...history,
      // 이미지는 이번에만 넘긴다. 다음 대화에는 "이미지 N장" 표시만 남는다 (이미지 내용은 Claude 답에 녹아 있다)
      { role: "user" as const, text: message },
      { role: "assistant" as const, text: revision.reply },
    ].slice(-MAX_HISTORY);
    // 그 사이 출시 버튼이 눌렸으면 덮어쓰지 않는다
    if (store.getDraft(draftId)?.status !== "drafting") return;
    const prev = draftSpec(draft);
    const changes = specChanges(prev, revision.spec);
    const from = draft.prd_version;
    const to = changes.length ? from + 1 : from;
    store.updateDraft(draftId, {
      spec_json: JSON.stringify(revision.spec),
      history_json: JSON.stringify(next),
      prd_version: to,
    });
    // 답은 대화하듯 + 바뀐 점만. 전체 PRD를 매번 다시 올리면 스레드가 읽히지 않는다.
    await notifier.update(
      draft.channel_id,
      status,
      revision.reply,
      revisionBlocks(draftId, { reply: revision.reply, changes, from, to }),
    );
    if (changes.length) await refreshPrdMessage(deps, draftId);
  } catch (err) {
    console.error(err);
    await notifier.update(draft.channel_id, status, `❌ PRD 수정 중 오류: \`\`\`${describeError(err).slice(0, 1500)}\`\`\``);
  }
}

/**
 * 스레드 맨 위 전체 PRD 메시지를 최신 버전으로 바꾼다.
 * 그 메시지를 모르는 옛 draft 는 스레드에 한 번 새로 올리고 그 ts 를 기억한다.
 */
async function refreshPrdMessage(deps: Deps, draftId: number): Promise<void> {
  const { store, notifier } = deps;
  const d = store.getDraft(draftId);
  if (!d) return;
  const spec = draftSpec(d);
  const text = `📋 ${spec.name} PRD v${d.prd_version}`;
  const blocks = draftBlocks(spec, d.id, { version: d.prd_version });
  if (d.prd_ts) {
    try {
      await notifier.update(d.channel_id, d.prd_ts, text, blocks);
      return;
    } catch (err) {
      console.error("PRD 메시지 갱신 실패, 새로 올림", err);
    }
  }
  const ts = await notifier.post(d.channel_id, text, { threadTs: d.thread_ts, blocks });
  store.updateDraft(d.id, { prd_ts: ts });
}

/** [📋 전체 PRD 보기] → 지금 PRD 전체를 스레드에 한 번 올린다 */
export async function showDraft(deps: Deps, draftId: number): Promise<void> {
  const d = deps.store.getDraft(draftId);
  if (!d) return;
  const spec = draftSpec(d);
  await deps.notifier.post(d.channel_id, `📋 ${spec.name} PRD v${d.prd_version}`, {
    threadTs: d.thread_ts,
    blocks: draftBlocks(spec, d.id, { version: d.prd_version }),
  });
}

/** [🚀 출시] → 지금 PRD로 레포·채널·Vercel·첫 구현까지. 진행 상황은 같은 스레드에. */
export async function launchDraft(deps: Deps, draftId: number, userId: string): Promise<void> {
  const { store, notifier } = deps;
  const draft = store.getDraft(draftId);
  if (!draft) return;
  if (draft.status !== "drafting") {
    await notifier.post(draft.channel_id, statusNote(draft), { threadTs: draft.thread_ts });
    return;
  }
  store.updateDraft(draftId, { status: "launching" });
  await notifier.post(draft.channel_id, `🚀 <@${userId}> 님이 이 PRD로 출시를 시작했어요.`, { threadTs: draft.thread_ts });
  const appId = await launchApp(deps, {
    idea: draft.idea,
    userId,
    originChannel: draft.channel_id,
    threadTs: draft.thread_ts,
    spec: draftSpec(draft),
    history: draftHistory(draft),
  });
  const app = appId ? store.getApp(appId) : undefined;
  if (app && app.status !== "failed") {
    store.updateDraft(draftId, { status: "launched", app_id: app.id });
  } else {
    // 실패하면 다시 출시할 수 있게 되돌린다 (/deleteapp 으로 남은 것 정리 후)
    store.updateDraft(draftId, { status: "drafting", app_id: null });
  }
}

export async function cancelDraft(deps: Deps, draftId: number, userId: string): Promise<void> {
  const draft = deps.store.getDraft(draftId);
  if (!draft || draft.status !== "drafting") return;
  deps.store.updateDraft(draftId, { status: "cancelled" });
  await deps.notifier.post(draft.channel_id, `🛑 <@${userId}> 님이 이 아이디어를 접었어요.`, { threadTs: draft.thread_ts });
}

/** 대화 기록·아이디어에 남기는 표시. 이미지 자체는 DB 에 넣지 않는다 */
function withImageMark(text: string, count: number): string {
  return count ? `${text}\n(이미지 ${count}장 첨부)` : text;
}

/** 진행 메시지 뒤에 붙는 이미지 상태 */
function imageStatus(count: number, failed: string[]): string {
  const ok = count ? ` 🖼️ 이미지 ${count}장 같이 볼게요.` : "";
  const bad = failed.length ? `\n⚠️ 이미지를 못 열었어요: ${failed.join(" / ")}` : "";
  return ok + bad;
}

function statusNote(d: DraftRecord): string {
  switch (d.status) {
    case "launching":
      return "지금 출시 중이라 PRD를 바꿀 수 없어요.";
    case "launched":
      return d.app_id ? "이미 출시된 앱이에요. 수정은 앱 채널에서 @파피 으로 요청해주세요." : "이미 출시됐어요.";
    case "cancelled":
      return "접은 아이디어예요. 다시 하려면 `/newapp` 으로 새로 시작해주세요.";
    default:
      return "";
  }
}

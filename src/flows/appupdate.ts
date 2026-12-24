import type { AppRecord, ChangeRecord } from "../store.js";
import { offerAppBuild } from "./change.js";
import { needsNewBuild, touches } from "./changerisk.js";
import type { Deps } from "./context.js";
import { offerIosBuild, runUpdateNow, updateOnPush } from "./iosbuild.js";
import { iosReviewState } from "./storereview.js";

/**
 * 머지 뒤 휴대폰 앱까지 이어서 배포한다 (docs/plans/0033).
 * 순서: 서버 먼저, 앱은 나중. 서버가 아직이거나 App Store 심사 중이면 보내지 않고 이유를 알린다.
 */
export async function appAfterMerge(
  deps: Deps,
  app: AppRecord,
  change: ChangeRecord,
  { userId, backendOk }: { userId: string; backendOk: boolean },
): Promise<void> {
  const threadTs = change.slack_thread_ts;
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  if (!change.pr_number) return;
  try {
    const files = await deps.github.prFiles(app.repo, change.pr_number);
    if (!touches(files, "mobile")) return;
    if (needsNewBuild(files)) {
      await offerIosBuild(deps, app, threadTs, "📱 앱 설정이나 라이브러리가 바뀌어서 앱 업데이트로는 안 되고 새 빌드가 필요할 수 있어요. 앱도 빌드할까요?");
      return;
    }
    const onPush = await updateOnPush(deps, app.repo);
    if (onPush !== "none") {
      await say(`📱 머지로 앱 업데이트가 시작됐어요${onPush === "android" ? " (안드로이드만. iOS 는 레포 설정으로 막혀 있어요)" : ""}. 앱을 껐다 켜면 바뀌어요.`);
      return;
    }
    if (touches(files, "backend") && !backendOk) {
      await say("📱 서버가 새 버전으로 바뀌지 않아서 앱 업데이트는 보내지 않았어요. 서버를 먼저 올린 뒤 (`@파피 운영 배포해줘`) `@파피 앱 업데이트해줘` 라고 해 주세요.");
      return;
    }
    const review = await iosReviewState(deps, app, threadTs);
    if (review.state === "busy") {
      deps.store.updateApp(app.id, { update_pending: threadTs });
      await say(`📱 App Store ${review.note}이라 앱 업데이트는 미뤘어요. 심사가 끝나면 이어서 보낼게요.`);
      return;
    }
    if (review.state === "unknown") {
      await say(`📱 App Store 심사 중인지 확인하지 못해 앱 업데이트를 자동으로 보내지 않았어요 (${review.why}).`);
      await offerAppBuild(deps, app, change);
      return;
    }
    // 끝날 때까지 지켜보는 일은 앱 작업 줄을 막지 않게 뒤에서
    void runUpdateNow(deps, { repo: app.repo, channel: app.slack_channel_id, threadTs }, userId)
      .then((ran) => (ran ? undefined : offerAppBuild(deps, app, change)))
      .catch((err: unknown) => console.error("[app-update]", err));
  } catch (err) {
    console.error("[app-update]", err);
    await say("⚠️ 앱 업데이트를 이어서 하지 못했어요. `@파피 앱 업데이트해줘` 로 직접 보낼 수 있어요.").catch(() => undefined);
  }
}

/** 심사가 끝났을 때(승인·거절·취소) 미뤄 둔 업데이트를 보낸다 */
export async function flushPendingUpdate(deps: Deps, appId: number): Promise<void> {
  const app = deps.store.getApp(appId);
  if (!app?.update_pending) return;
  const threadTs = app.update_pending;
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  const review = await iosReviewState(deps, app);
  if (review.state === "busy") return;
  if (review.state === "unknown") {
    deps.store.updateApp(app.id, { update_pending: null });
    await say(`📱 미뤄 둔 앱 업데이트가 있는데 심사 상태를 확인하지 못했어요 (${review.why}). 심사가 끝났으면 \`@파피 앱 업데이트해줘\` 라고 해 주세요.`);
    return;
  }
  deps.store.updateApp(app.id, { update_pending: null });
  await say("📱 심사가 끝나서 미뤄 둔 앱 업데이트를 보낼게요.");
  await runUpdateNow(deps, { repo: app.repo, channel: app.slack_channel_id, threadTs }, "auto");
}

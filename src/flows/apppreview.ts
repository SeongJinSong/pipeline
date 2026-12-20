import type { AppRecord } from "../store.js";
import type { Deps } from "./context.js";

/**
 * 휴대폰 앱 PR 미리보기 (docs/plans/0021).
 * 앱 레포에 `.github/workflows/preview.yml` (EAS Update, expo/expo-github-action/preview) 이 있으면, 파피가 PR 에 push 한 뒤
 * 그 커밋의 실행을 찾아 끝날 때까지 보고, 액션이 PR 에 남긴 QR·링크를 Slack 스레드로 옮긴다.
 * 폰에 미리보기용 앱(expo-dev-client 빌드)이 깔려 있으면 1~3분 안에 그 PR 버전을 열어 볼 수 있다.
 * 업데이트를 올리는 일과 토큰(EXPO_TOKEN)은 앱 레포 Actions 에만 있다. 파피는 조회만 한다.
 */

export const PREVIEW_WORKFLOW = "preview.yml";

interface Poll {
  intervalMs?: number;
  findTries?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function split(repo: string) {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
}

/**
 * 미리보기 댓글에서 링크를 뽑는다.
 * open: 앱 레포 워크플로가 남긴 폰에서 여는 주소(`.../p/pr-21`, `<!-- app-preview -->` 댓글)
 * qr·link: expo/expo-github-action/preview 댓글의 QR 이미지와 expo.dev 업데이트 링크
 */
export function parsePreviewComment(body: string): { qr?: string; link?: string; open?: string } {
  const urls = body.match(/https:\/\/[^\s)"'<>\]`]+/g) ?? [];
  const qr = urls.find((u) => u.startsWith("https://qr.expo.dev/"));
  const link = urls.find((u) => u.startsWith("https://expo.dev/") && /update/.test(u));
  const open = body.includes("<!-- app-preview -->") ? urls.find((u) => /\/p\/(pr-\d+|main)$/.test(u)) : undefined;
  return { qr, link, open };
}

export async function watchAppPreview(
  deps: Deps,
  app: AppRecord,
  args: { prNumber: number; sha: string; threadTs: string },
  poll: Poll = {},
): Promise<void> {
  const gh = deps.github.octokit;
  if (!gh?.actions) return;
  const r = split(app.repo);
  try {
    await gh.repos.getContent({ ...r, path: `.github/workflows/${PREVIEW_WORKFLOW}`, ref: "main" });
  } catch {
    return; // 미리보기 워크플로가 없는 앱
  }
  const sleep = poll.sleep ?? defaultSleep;
  const interval = poll.intervalMs ?? 20_000;
  const say = (text: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, text, { threadTs: args.threadTs, blocks });

  // push 뒤 실행이 생기기까지 조금 걸린다
  let run: { id: number; html_url: string } | undefined;
  for (let i = 0; i < (poll.findTries ?? 9) && !run; i++) {
    const { data } = await gh.actions.listWorkflowRuns({ ...r, workflow_id: PREVIEW_WORKFLOW, head_sha: args.sha, per_page: 5 });
    run = data.workflow_runs[0];
    if (!run) await sleep(interval);
  }
  if (!run) return; // 이 push 에는 미리보기가 돌지 않았다 (예: 앱 코드 변경 없음으로 건너뜀)

  const started = Date.now();
  const maxWait = poll.maxWaitMs ?? 20 * 60_000;
  while (Date.now() - started < maxWait) {
    await sleep(interval);
    const { data: cur } = await gh.actions.getWorkflowRun({ ...r, run_id: run.id });
    if (cur.status !== "completed") continue;
    if (cur.conclusion === "skipped") return;
    if (cur.conclusion !== "success") {
      await say(`📱 PR #${args.prNumber} 폰 미리보기를 만들지 못했어요 (${cur.conclusion}). ${cur.html_url}`);
      return;
    }
    const comments = await gh.paginate(gh.issues.listComments, { ...r, issue_number: args.prNumber, per_page: 100 }).catch(() => []);
    const found = [...comments].reverse().map((c) => parsePreviewComment(c.body ?? "")).find((p) => p.open || p.qr || p.link);
    if (!found) {
      await say(`📱 PR #${args.prNumber} 폰 미리보기를 올렸어요 (${args.sha.slice(0, 7)}). QR 은 PR 댓글에 있어요: https://github.com/${app.repo}/pull/${args.prNumber}`);
      return;
    }
    const text = found.open
      ? `📱 PR #${args.prNumber} 폰 미리보기 (${args.sha.slice(0, 7)}): TestFlight 앱이 깔린 폰에서 <${found.open}|여기를 눌러 열기>. 다 보면 앱 맨 위 띠를 눌러 최신 버전으로 돌아가요.`
      : `📱 PR #${args.prNumber} 폰 미리보기 (${args.sha.slice(0, 7)}): 미리보기용 앱이 깔린 폰 카메라로 QR 을 찍거나 링크를 여세요.${found.link ? ` <${found.link}|업데이트 열기>` : ""}`;
    const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text } }];
    if (!found.open && found.qr) blocks.push({ type: "image", image_url: found.qr, alt_text: `PR #${args.prNumber} 미리보기 QR` });
    await say(text, blocks);
    return;
  }
  await say(`📱 PR #${args.prNumber} 폰 미리보기가 ${Math.round(maxWait / 60_000)}분 넘게 끝나지 않아 지켜보기를 멈췄어요. ${run.html_url}`);
}

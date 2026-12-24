import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { PlayClient, PlayError, type PlayKey } from "../integrations/googleplay.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { readPlayKey } from "./appsetup.js";
import type { Deps } from "./context.js";
import { startNamedBuild } from "./iosbuild.js";

/**
 * 안드로이드 앱을 Play 비공개 테스트에 올린다 (docs/plans/0034). 관리자가 말하면 바로 한다.
 * AAB 링크를 같이 주면 그 파일을, 아니면 main 을 새로 빌드해서 올린다. 프로덕션 출시는 하지 않는다.
 */
const AAB = /https:\/\/expo\.dev\/artifacts\/eas\/[A-Za-z0-9_-]+\.aab/;

/** "플레이 비공개 테스트에 올려줘", "안드로이드 비공개 테스트 업로드해줘" */
export function isPlayUploadRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  const words = t.replace(/<?https?:\S+/g, "").trim();
  if (words.length > 45 || /(하지\s*마|말고|취소|어떻게|테스터|\?)/.test(words)) return false;
  return /(비공개|클로즈드|closed|alpha|알파)\s*(테스트|test|트랙)?/i.test(words) && /(올려|업로드|배포|출시|제출)/.test(words);
}

export async function uploadToClosedTest(deps: Deps, app: AppRecord, threadTs: string, text: string, userId: string): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  let dir: string | undefined;
  try {
    // 빌드에 30분을 쓰기 전에 올릴 수 있는지부터
    if (!deps.config.GOOGLE_PLAY_KEY_FILE) {
      await say("서버에 구글 서비스 계정 키(`GOOGLE_PLAY_KEY_FILE`)가 없어 Play 에 올릴 수 없어요. 준비 방법은 pipeline 레포 `deploy/README.md` 에 있어요.");
      return;
    }
    const key = JSON.parse(await readPlayKey(deps.config.GOOGLE_PLAY_KEY_FILE)) as PlayKey;
    const [owner, repo] = app.repo.split("/");
    const { data } = await deps.github.octokit.repos.getContent({ owner, repo, path: "mobile/app.json", ref: "main" });
    const packageName = "content" in data ? (JSON.parse(Buffer.from(data.content, "base64").toString("utf8")) as { expo?: { android?: { package?: string } } }).expo?.android?.package : undefined;
    if (!packageName) throw new Error("`mobile/app.json` 에 안드로이드 패키지 이름이 없어요");

    let link = text.match(AAB)?.[0];
    let played = false;
    if (!link) {
      const built = await startNamedBuild(deps, app, threadTs, "android", userId);
      if (!built.ok) return; // 이유는 빌드 쪽이 알렸다
      played = built.played === true;
      link = built.file;
      if (!link && !played) throw new Error("빌드는 끝났는데 AAB 링크를 찾지 못했어요. 링크를 붙여 다시 말해 주세요");
    }
    const f = deps.fetch ?? fetch;
    let file: string | undefined;
    if (!played) {
      const res = await f(link!);
      if (!res.ok || !res.body) throw new Error(`AAB 를 내려받지 못했어요 (${res.status})`);
      dir = await mkdtemp(join(tmpdir(), "aab-"));
      file = join(dir, "app.aab");
      await pipeline(Readable.fromWeb(res.body as ReadableStream), createWriteStream(file));
    }
    const { versionCode, needsReview } = await new PlayClient(key, packageName, f).releaseClosed(file);
    await say(
      `✅ *${app.name}* 버전 ${versionCode} 을 Play 비공개 테스트에 올렸어요. ${
        needsReview
          ? "이 앱은 변경을 사람이 보내야 해요: <https://play.google.com/console|Play Console> → 게시 개요 → '검토를 위해 전송'을 눌러 주세요."
          : "구글 검토가 끝나면 테스터 폰에 업데이트가 보여요."
      }`,
    );
  } catch (err) {
    console.error("[playtest]", describeError(err).split("\n")[0]);
    const denied = err instanceof PlayError && (err.status === 401 || err.status === 403);
    await say(`⚠️ Play 비공개 테스트에 올리지 못했어요: ${describeError(err).split("\n")[0].slice(0, 400)}${denied ? "\nPlay Console → 사용자 및 권한에서 서비스 계정에 이 앱의 '테스트 트랙으로 앱 출시' 권한이 있는지 확인해 주세요." : ""}`);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

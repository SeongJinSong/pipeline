import { access } from "node:fs/promises";
import { join } from "node:path";
import { appApiUrl, type Config } from "../config.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { exec as realExec } from "../util/exec.js";

/**
 * 앱 백엔드를 기존 EC2(이 봇 서버) + shared-postgres 에 올린다 (docs/plans/0008).
 * 봇은 루트 권한이 없고, sudoers 로 허용된 배포 스크립트 하나(deploy/app-deploy.sh → /usr/local/sbin/pipeline-app-deploy)만 부른다.
 * 스크립트가 apps 사용자로 npm ci → migrate → 재시작 → /health 확인, 실패하면 이전 버전으로 되돌린다.
 */

/** 배포가 끝났을 때 알림의 앞머리 */
export const BACKEND_DEPLOYED = "🖥 백엔드 배포 완료";

export type Exec = typeof realExec;

export const backendPort = (config: Pick<Config, "APPS_PORT_BASE">, app: Pick<AppRecord, "id"> & { backend_port?: number | null }) =>
  app.backend_port ?? config.APPS_PORT_BASE + app.id;

/** dir: 앱 레포를 받은 폴더. Slack 에 남길 한 줄을 돌려준다 (배포할 게 없으면 null). */
export async function deployEc2Backend(
  config: Config,
  app: AppRecord,
  dir: string,
  exec: Exec = realExec,
): Promise<string | null> {
  if (app.backend_host !== "ec2") return null;
  const backendDir = join(dir, "backend");
  try {
    await access(join(backendDir, "package.json"));
  } catch {
    return null;
  }
  if (!config.APPS_EC2_READY) {
    return "⏸ 백엔드 서버 준비(APPS_EC2_READY) 전이라 백엔드 배포는 건너뛰었어요. pipeline 레포 deploy/README.md 의 '앱 백엔드 서버 준비'를 끝내면 다음 배포부터 올라가요.";
  }
  const [cmd, ...pre] = config.APPS_DEPLOY_COMMAND.split(/\s+/).filter(Boolean);
  const port = String(backendPort(config, app));
  try {
    const out = await exec(cmd, [...pre, app.slug, port, backendDir]);
    const last = out.stdout.trim().split("\n").at(-1) ?? "";
    return `${BACKEND_DEPLOYED}: ${appApiUrl(config, app.slug)}${last ? ` (${last.slice(0, 200)})` : ""}`;
  } catch (err) {
    return `⚠️ 백엔드 배포 실패. 이전 버전이 그대로 돌고 있어요.\n\`\`\`${describeError(err).slice(-1200)}\`\`\``;
  }
}

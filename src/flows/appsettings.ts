import type { AppRecord } from "../store.js";
import { exec as realExec } from "../util/exec.js";
import { callOps, opsError, type Exec } from "./appstatus.js";
import type { Deps } from "./context.js";

/**
 * 앱 서버 설정 보기·바꾸기 (docs/plans/0034). 관리자만, 말하면 바로 한다.
 * 무엇을 어떤 값으로 바꿀 수 있는지는 root 소유 스크립트(deploy/app-ops.sh)가 정한다. 봇은 그 목록을 넓힐 수 없다.
 */
export type SettingRequest = { show: true } | { key: string; value: string };

/** "서버 설정 보여줘", "서버 설정 INQUIRY_FROM=2027-01-08", "서버 설정 INQUIRY_FROM 비워줘" */
export function parseSettingRequest(text: string): SettingRequest | null {
  const t = text.replace(/\s+/g, " ").replace(/`/g, "").trim();
  if (/^(지금\s*)?(서버|백엔드)\s*설정\s*(값\s*)?(을|를|좀)?\s*(보여\S*|알려\S*|확인\S*|목록|뭐야\??|\?)?(\s*줘)?$/.test(t)) return { show: true };
  const m = t.match(/^(?:서버|백엔드)\s*설정\s*(?:변경\s*)?([A-Z][A-Z0-9_]+)\s*(.*)$/);
  if (!m) return null;
  const rest = m[2].trim();
  if (/^(을|를)?\s*(비워|비우기|지워)\S*(\s*줘)?$/.test(rest)) return { key: m[1], value: "" };
  const v = rest.match(/^(?:=|은|는|을|를)\s*(\S+?)(?:\s*(?:으로|로)?\s*(?:바꿔|변경|설정)\S*(?:\s*줘)?)?$/);
  if (!v) return { key: m[1], value: "\0" };
  // Slack 이 바꿔 놓은 채널·링크 표시를 원래 글로
  return { key: m[1], value: v[1].replace(/^<#([A-Z0-9]+)(\|[^>]*)?>$/, "$1").replace(/^<(https:[^|>]+)(\|[^>]*)?>$/, "$1") };
}

const shown = (v: string | undefined) => (v ? `\`${v.replace(/`/g, "'")}\`` : "(비어 있음)");

export async function runSetting(deps: Deps, app: AppRecord, threadTs: string, req: SettingRequest, exec: Exec = realExec): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  const read = async () => {
    const out = await callOps(deps, ["settings", app.slug], exec);
    return new Map(out.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  };
  try {
    if ("show" in req) {
      const now = await read();
      const lines = [...now].map(([k, v]) => `• \`${k}\` ${shown(v)}`);
      await say(`⚙️ *${app.name}* 서버에서 여기서 바꿀 수 있는 설정이에요.\n${lines.join("\n") || "아직 넣은 값이 없어요 (코드의 기본값을 써요)."}\n바꾸기: \`@파피 서버 설정 이름=값\`. 비밀값과 로그인 설정은 여기서 다루지 않아요.`);
      return;
    }
    if (req.value === "\0") {
      await say(`값을 알아듣지 못했어요. \`@파피 서버 설정 ${req.key}=값\` 또는 \`@파피 서버 설정 ${req.key} 비워줘\` 처럼 말해 주세요.`);
      return;
    }
    // 배포와 겹치면 어느 쪽 때문에 서버가 죽었는지 알 수 없어, 앱 작업 줄에 세운다
    await deps.queue.run(app.slug, async () => {
      const before = (await read()).get(req.key);
      const out = (await callOps(deps, ["set", app.slug, req.key, req.value], exec)).trim();
      if (out === "same") await say(`⚙️ \`${req.key}\` 는 이미 ${shown(req.value)} 예요. 바꾸지 않았어요.`);
      else await say(`✅ \`${req.key}\` 를 ${shown(before)} 에서 ${shown(req.value)} 로 바꾸고 서버를 다시 켰어요. 서버가 정상으로 답하는 것까지 확인했어요.`);
    });
  } catch (err) {
    console.error("[appsettings]", err);
    await say(`⚠️ ${opsError(err)}`);
  }
}

import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { exec as realExec } from "../util/exec.js";
import type { Deps } from "./context.js";

/**
 * 앱 채널에서 가입자·접속자 수와 서버 로그 보기 (docs/plans/0032). 관리자만, 읽기만.
 * 봇은 DB 접속 정보를 모른다. sudoers 로 허용된 pipeline-app-ops 가 고정된 집계와 가린 로그만 돌려준다.
 * AI 를 거치지 않는다: 숫자는 그대로 보여 주고, 로그 속 글이 에이전트에게 지시로 읽히지 않게 한다.
 */

export type Exec = typeof realExec;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
/** 고치거나 만들어 달라는 말이면 보통 요청으로 넘긴다 */
const WANTS_CHANGE = /(만들|추가|고쳐|수정|바꿔|바꾸|넣어|없애|지워|삭제|표시|화면|버튼|기능|보이게|나오게|남기|남게|안\s*(보|나|돼|되))/;

/** "가입자 몇 명이야?", "접속자 수 알려줘", "이용 현황" */
export function isStatsRequest(text: string): boolean {
  const t = clean(text);
  if (!t || t.length > 40 || WANTS_CHANGE.test(t)) return false;
  return /(가입자|회원|접속자|이용자|사용자|유저|이용|DAU)\s*(가|는|은|이|들|들이)?\s*(총|지금|오늘|어제|현재|이번\s*주)?\s*(에\s*)?(몇|얼마|수(?![가-힣])|수[는가를]?\s|현황|통계|숫자|알려)/i.test(t);
}

/** "서버 로그 보여줘", "3시간 에러 로그", "서버 상태 어때?" → 볼 분(기본 60). 아니면 null */
export function parseLogRequest(text: string): number | null {
  const t = clean(text);
  if (!t || t.length > 40 || WANTS_CHANGE.test(t)) return null;
  const log = /(서버|백엔드|에러|오류|운영)\s*로그(?!인|아웃)/.test(t) || /로그(?!인|아웃)\s*(를|좀|만)?\s*(봐|보여|확인|알려|줘)/.test(t);
  const state = /(서버|백엔드)\s*(는|가|은)?\s*(상태|괜찮|살아|잘\s*돌|정상)/.test(t);
  if (!log && !state) return null;
  const h = t.match(/(\d{1,2})\s*시간/);
  const m = t.match(/(\d{1,4})\s*분/);
  const minutes = h ? Number(h[1]) * 60 : m ? Number(m[1]) : /(하루|오늘|어제)/.test(t) ? 1440 : 60;
  return Math.min(1440, Math.max(1, minutes));
}

/** 표 이름 → 사람이 읽는 이름. 없으면 표 이름 그대로 */
const LABELS: Record<string, string> = {
  users: "가입자",
  couples: "커플 공간",
  events: "일정·행사",
  todos: "할일",
  photos: "사진",
  inquiries: "문의",
  conversations: "대화",
  messages: "대화 메시지",
  measurements: "게이지 재기",
  stitch_counts: "코 세기",
  guest_entries: "방명록",
};

/** `count users 12 1 0 3` 줄들을 글로. 개수가 하나도 없으면 null */
export function formatStats(stdout: string): string | null {
  const rows = stdout
    .split("\n")
    .map((l) => l.trim().match(/^(count|active|daily) ([a-z_]+) (\d+) (\d+) (\d+) (\d+)$/))
    .filter((m): m is RegExpMatchArray => Boolean(m));
  if (!rows.length) return null;
  const line = (label: string, m: RegExpMatchArray, total = true) =>
    `• ${label}${total ? ` *${Number(m[3]).toLocaleString("ko-KR")}*` : ""} · 오늘 ${m[4]}, 어제 ${m[5]}, 최근 7일 ${m[6]}`;
  const users = rows.filter((m) => m[1] === "count" && m[2] === "users").map((m) => line(LABELS.users, m));
  const active = rows.filter((m) => m[1] === "active").map((m) => line("앱을 쓴 사람", m, false));
  const daily = rows.filter((m) => m[1] === "daily").map((m) => line("질문한 기기 (날마다 세어 더한 수)", m, false));
  const rest = rows.filter((m) => m[1] === "count" && m[2] !== "users").map((m) => line(LABELS[m[2]] ?? m[2], m));
  return [...users, ...active, ...daily, ...rest].join("\n");
}

const ERROR_LINE = /(error|fail|exception|refused|timeout|실패|오류|못함|못 함|❌)/i;

/** 같은 오류를 숫자만 빼고 묶는다. 많은 순 */
export function groupErrors(lines: string[]): Array<{ text: string; count: number; last: string }> {
  const groups = new Map<string, { text: string; count: number; last: string }>();
  for (const l of lines) {
    const m = l.match(/^(\S+) [^:]+: (.*)$/);
    const [at, text] = m ? [m[1], m[2]] : ["", l];
    if (!ERROR_LINE.test(text)) continue;
    const key = text.replace(/\d+/g, "0").slice(0, 200);
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      g.last = at;
      g.text = text;
    } else groups.set(key, { text, count: 1, last: at });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

const span = (minutes: number) => (minutes % 60 ? `${minutes}분` : `${minutes / 60}시간`);
const hhmm = (iso: string) => iso.match(/T(\d{2}:\d{2})/)?.[1] ?? "";
/** 로그 글의 ``` 이 코드 블록을 닫지 않게 */
const code = (s: string) => `\`\`\`${s.replace(/`{3,}/g, "'''")}\`\`\``;

export function formatLogs(stdout: string, minutes: number, slug: string): string {
  const cut = stdout.indexOf("---\n");
  const head = Object.fromEntries(
    stdout
      .slice(0, Math.max(0, cut))
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  const lines = (cut < 0 ? stdout : stdout.slice(cut + 4)).split("\n").filter((l) => l.trim());
  const mem = Number(head.MemoryCurrent);
  const up = head.ActiveState === "active";
  const state = [
    `${up ? "✅" : "❌"} 서버 \`app-${slug}\` ${up ? "켜져 있음" : `상태 ${head.ActiveState || "모름"}`}`,
    head.Release && head.Release !== "-" ? `배포 ${head.Release}` : "",
    mem > 0 && Number.isFinite(mem) ? `메모리 ${Math.round(mem / 1048576)}MB` : "",
    Number(head.NRestarts) > 0 ? `자동 재시작 ${head.NRestarts}번` : "",
  ].filter(Boolean);
  const errors = groupErrors(lines);
  const total = errors.reduce((n, e) => n + e.count, 0);
  if (!errors.length) {
    const tail = lines.slice(-10).join("\n").slice(0, 2200);
    return `${state.join(" · ")}\n최근 ${span(minutes)} 로그 ${lines.length}줄에 오류로 보이는 줄이 없어요.${tail ? `\n${code(tail)}` : ""}`;
  }
  const shown = errors.slice(0, 8).map((e) => `${e.count}번${hhmm(e.last) ? ` (마지막 ${hhmm(e.last)})` : ""} ${e.text.slice(0, 260)}`);
  return [
    `${state.join(" · ")}`,
    `최근 ${span(minutes)} 로그 ${lines.length}줄 중 오류로 보이는 줄 ${total}개${errors.length > 8 ? ` (${errors.length}종류 중 많은 것 8개)` : ""}:`,
    code(shown.join("\n")),
    "고치려면 이 스레드에서 `@파피 이 오류 고쳐줘` 라고 하면 돼요.",
  ].join("\n");
}

export async function callOps(deps: Deps, args: string[], exec: Exec): Promise<string> {
  const [cmd, ...pre] = deps.config.APPS_OPS_COMMAND.split(/\s+/).filter(Boolean);
  return (await exec(cmd, [...pre, ...args])).stdout;
}

export function opsError(err: unknown): string {
  const msg = describeError(err);
  // 스크립트가 없거나 sudo 가 아직 허용되지 않았다
  if (/password is required|command not found|not allowed|ENOENT/i.test(msg)) {
    return "서버에 읽기 준비가 아직 안 됐어요. pipeline 레포 `deploy/README.md` 의 '앱 상태 읽기'를 한 번 실행해 주세요.";
  }
  const said = msg.match(/❌ .+/)?.[0];
  return said ?? `읽지 못했어요.\n${code(msg.slice(0, 500))}`;
}

export async function showStats(deps: Deps, app: AppRecord, threadTs: string, exec: Exec = realExec): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  try {
    const text = formatStats(await callOps(deps, ["stats", app.slug], exec));
    await say(text ? `📊 *${app.name}* 지금 숫자예요 (한국 시간 기준, 심사·테스트 계정 포함).\n${text}` : "셀 수 있는 표가 아직 없어요. 새 표를 세려면 `deploy/ops-setup.sh` 의 COLUMNS 에 더하고 다시 실행해 주세요.");
  } catch (err) {
    console.error("[appstatus]", err);
    await say(`⚠️ ${opsError(err)}`);
  }
}

export async function showLogs(deps: Deps, app: AppRecord, threadTs: string, minutes: number, exec: Exec = realExec): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  try {
    await say(formatLogs(await callOps(deps, ["logs", app.slug, String(minutes), "1500"], exec), minutes, app.slug));
  } catch (err) {
    console.error("[appstatus]", err);
    await say(`⚠️ ${opsError(err)}`);
  }
}

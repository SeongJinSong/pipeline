import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { appApiUrl, type Config } from "../config.js";
import { releaseCheckBlocks, settledNote } from "../slack/blocks.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { requestChange } from "./change.js";
import type { Deps } from "./context.js";

/**
 * 출시 필수 기능 점검 (docs/plans/0023): 앱 안 회원 탈퇴, 약관·개인정보처리방침, Sign in with Apple, 토큰 철회.
 * 앱 레포 main 을 클론해 파일·문자열로 찾는다. 완벽하지 않아서 "못 찾음" 으로 쓰고, 출시 준비를 막지 않는다.
 * 기준 문서는 앱 레포 docs/release-essentials.md (templates/app/docs/release-essentials.md).
 */
export interface ReleaseItem {
  key: string;
  label: string;
  /** true 있음, false 못 찾음, null 이 앱에는 해당 없음 */
  ok: boolean | null;
  why: string;
}

export interface ReleaseCheck {
  items: ReleaseItem[];
  hasLogin: boolean;
  kakao: boolean;
  google: boolean;
  apple: boolean;
  hasBackend: boolean;
}

const CODE = /\.(m?js|cjs|tsx?|jsx|json|sql)$/;
const SKIP = new Set(["node_modules", ".git", ".expo", "dist", "build", ".next", "ios", "android"]);
const MAX_FILE = 300_000;

interface Src {
  path: string;
  text: string;
}

async function readTree(root: string, sub: string): Promise<Src[]> {
  const out: Src[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && CODE.test(e.name)) {
        const text = await readFile(p, "utf8").catch(() => "");
        if (text.length <= MAX_FILE) out.push({ path: relative(root, p), text });
      }
    }
  };
  await walk(join(root, sub));
  return out;
}

const any = (files: Src[], re: RegExp, except?: RegExp) => files.some((f) => (!except || !except.test(f.path)) && re.test(f.text));
const both = (files: Src[], a: RegExp, b: RegExp) => files.some((f) => a.test(f.text) && b.test(f.text));
const ME = /["'`]\/me["'`?]/;
const DELETE = /\bDELETE\b/;

/** 클론한 앱 레포 폴더를 점검한다 */
export async function checkRelease(dir: string): Promise<ReleaseCheck> {
  const [backend, mobile, web] = await Promise.all([readTree(dir, "backend"), readTree(dir, "mobile"), readTree(dir, "web")]);
  const hasBackend = backend.length > 0;
  const server = [...backend, ...web];
  const routes = /["'`]\/auth\/(kakao|google|apple)|\/auth\/(kakao|google|apple)\b/;
  const kakao = any(backend, /["'`]\/auth\/kakao/) || any(mobile, /kauth\.kakao\.com|@react-native-seoul\/kakao-login|kakao-login/i);
  const google = any(backend, /["'`]\/auth\/google/) || any(mobile, /expo-auth-session\/providers\/google|@react-native-google-signin/);
  const appleUi = any(mobile, /expo-apple-authentication/);
  const appleFlag = any(mobile, /"usesAppleSignIn"\s*:\s*true|usesAppleSignIn:\s*true/);
  const appleServer = any(backend, /["'`]\/auth\/apple/);
  const apple = appleUi || appleServer;
  const hasLogin = kakao || google || apple || any(backend, routes);
  const legalFile = server.find((f) => /(^|\/)legal\.json$/.test(f.path)) ?? (await readRootLegal(dir));

  const items: ReleaseItem[] = [
    {
      key: "delete_api",
      label: "회원 탈퇴 API (`DELETE /me`)",
      ok: !hasLogin ? null : both(backend, DELETE, ME),
      why: "애플 5.1.1(v)·Play: 계정을 만들 수 있으면 앱 안에서 지울 수 있어야 해요",
    },
    {
      key: "delete_ui",
      label: "앱 안 [회원 탈퇴]",
      ok: !hasLogin ? null : both(mobile, DELETE, ME),
      why: "더보기에서 탈퇴를 시작할 수 있어야 해요",
    },
    {
      key: "apple_login",
      label: "Sign in with Apple (iOS)",
      ok: !(kakao || google) ? null : (appleUi && appleFlag && appleServer),
      why: "애플 4.8: 카카오·구글 로그인이 있으면 애플 로그인도 필요해요",
    },
    {
      key: "apple_revoke",
      label: "애플 토큰 철회",
      ok: !apple ? null : any(backend, /revokeAppleToken\(|appleid\.apple\.com\/auth\/revoke/, /account\/apple\.mjs$/),
      why: "애플 TN3194: 탈퇴 때 애플 토큰을 철회해야 해요",
    },
    {
      key: "kakao_unlink",
      label: "카카오 연결 끊기",
      ok: !kakao ? null : any(backend, /kakaoUnlink\(|v1\/user\/unlink/, /account\/kakao\.mjs$/),
      why: "탈퇴하면 카카오 앱 연결도 끊어야 다시 가입할 때 깨끗해요",
    },
    {
      key: "legal_pages",
      label: "약관·개인정보처리방침 페이지 (`/terms`, `/privacy`)",
      ok: any(server, /["'`]\/terms["'`]/) && any(server, /["'`]\/privacy["'`]/),
      why: "스토어에 개인정보처리방침 URL 을 넣어야 하고, 가입 때 약관을 보여 줘야 해요",
    },
    {
      key: "deletion_page",
      label: "앱 밖 계정 삭제 안내 (`/account-deletion`)",
      ok: any(server, /["'`]\/account-deletion["'`]/),
      why: "Play 데이터 보안 양식에 계정 삭제 웹 주소가 필요해요",
    },
    {
      key: "legal_links",
      label: "앱 안 약관 링크 (가입·더보기)",
      ok: any(mobile, /\/terms\b/) && any(mobile, /\/privacy\b/),
      why: "가입 화면과 더보기에서 약관을 열 수 있어야 해요",
    },
    {
      key: "legal_info",
      label: "사업자 정보 (`legal.json`)",
      ok: Boolean(legalFile) && !/\[(상호|대표자|문의 이메일)\]/.test(legalFile?.text ?? ""),
      why: "상호·대표자·문의 이메일을 한 곳(legal.json)에서 약관에 넣어요",
    },
  ];
  return { items, hasLogin, kakao, google, apple, hasBackend };
}

async function readRootLegal(dir: string): Promise<Src | undefined> {
  const text = await readFile(join(dir, "legal.json"), "utf8").catch(() => undefined);
  return text === undefined ? undefined : { path: "legal.json", text };
}

export const missingItems = (c: ReleaseCheck) => c.items.filter((i) => i.ok === false);

const mark = (ok: boolean | null) => (ok === null ? "➖" : ok ? "✅" : "⚠️");

/** 점검표 글 (Slack mrkdwn) */
export function releaseCheckText(c: ReleaseCheck): string {
  const missing = missingItems(c);
  return [
    `*출시 필수 기능 점검* (심사 제출 전에 필요해요. TestFlight 내부 테스트는 없어도 돼요)`,
    ...c.items.map((i) => `${mark(i.ok)} ${i.label}${i.ok === false ? ` — ${i.why}` : ""}`),
    missing.length
      ? `⚠️ 표시는 코드에서 못 찾은 것이에요. 문자열로 찾아서 틀릴 수 있어요. [빠진 필수 기능 만들기] 를 누르면 새 스레드에서 수정 요청으로 PR 을 만들어요.`
      : "✅ 필수 기능이 모두 보여요.",
  ].join("\n");
}

/** 에이전트에게 보내는 수정 요청 (고정 문장 + 빠진 항목) */
export function releaseFixRequest(c: ReleaseCheck): string {
  const missing = missingItems(c);
  return [
    "스토어 심사에 필요한 출시 필수 기능 중 빠진 것을 넣어줘.",
    "",
    "빠진 것 (파피가 코드에서 못 찾은 것. 이미 있으면 그 항목은 확인만 하고 계획 문서에 적어줘):",
    ...missing.map((i) => `- ${i.label}: ${i.why}`),
    "",
    "기준: `docs/release-essentials.md` (없으면 SeongJinSong/pipeline 의 templates/app/docs/release-essentials.md 내용으로 이 레포에 먼저 만들어줘).",
    "- 탈퇴는 즉시 삭제. 다른 사람과 함께 쓰는 데이터는 상대에게 남기고 '떠난 사람'으로 보이게. 외부 연결 끊기 실패는 로그만 남기고 탈퇴는 성공.",
    "- 약관·개인정보처리방침·계정 삭제 안내는 서버가 띄우는 웹 페이지(`/terms`, `/privacy`, `/account-deletion`), 앱은 앱 안 브라우저로 연다.",
    "- 상호·대표자·문의 이메일·수집 항목은 `legal.json`(EC2 백엔드 앱은 `backend/legal.json`) 한 곳에서 읽는다. 값을 모르면 `[상호]` 같은 자리표시자로 두고 계획 문서 '확인하지 못한 부분'에 적어줘.",
    "- 카카오 연결 끊기·애플/구글 토큰 철회 코드가 없으면 pipeline 템플릿 `templates/ec2/backend/src/account/` 와 같은 모양으로 `backend/src/account/` 에 만든다.",
    "- 비밀 키(KAKAO_ADMIN_KEY, APPLE_SIGNIN_*)는 서버 .env 에만. README 표에 이름만.",
    "- 위험도 🔴: 계획 문서에 입력 → 기대 결과 표 (가입 → 약관 열림 → 탈퇴 → 같은 계정 재로그인 시 새 가입).",
  ].join("\n");
}

/** 사람이 할 일 (비밀 키는 파피가 만들거나 받지 않는다) */
export function humanStepsText(c: ReleaseCheck, o: { apiUrl?: string; bundleId?: string; ios: boolean; android: boolean }): string {
  const api = o.apiUrl ?? "<API 주소>";
  const lines = ["*출시 전에 사람이 할 일* (앱마다 한 번, 비밀 키는 Slack 에 붙이지 마세요)"];
  const needApple = c.apple || c.kakao || c.google;
  if (o.ios && needApple) {
    lines.push(
      `1. Apple Developer › Certificates, IDs & Profiles › Keys › [+] › *Sign in with Apple* 체크 › Configure 에서 App ID \`${o.bundleId ?? "<번들 ID>"}\` 선택 › 등록. \`.p8\` 은 한 번만 받을 수 있어요. Key ID 를 적어 두세요.`,
      "2. 서버 `.env` 에 `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID`, `APPLE_SIGNIN_KEY_ID`, `APPLE_SIGNIN_PRIVATE_KEY`(.p8 내용)를 직접 넣고 재시작.",
      "3. 애플 로그인 기능은 OTA 로 안 바뀌어요. 애플 로그인 PR 을 머지한 뒤 *새 iOS 빌드*: `@파피 iOS 빌드해줘`.",
    );
  }
  if (c.kakao) lines.push("• 카카오 개발자 콘솔 › 앱 › 플랫폼 키 › *Admin 키* 를 서버 `.env` 의 `KAKAO_ADMIN_KEY` 에 (탈퇴 때 연결 끊기).");
  if (o.ios) lines.push(`• App Store Connect › 앱 정보 › 개인정보 처리방침 URL: \`${api}/privacy\``);
  if (o.android) lines.push(`• Play Console › 앱 콘텐츠 › 데이터 보안 › 계정 삭제 URL: \`${api}/account-deletion\``);
  lines.push("• 심사 전 폰으로: 가입 → 약관 열림 → 탈퇴 → 같은 계정으로 다시 로그인하면 새 가입 화면.");
  return lines.join("\n");
}

export const apiUrlFor = (config: Pick<Config, "APPS_DOMAIN">, app: AppRecord, c: ReleaseCheck) =>
  c.hasBackend ? appApiUrl(config, app.slug) : undefined;

/** main 을 클론해 점검. 실패하면 undefined (출시 준비는 계속) */
export async function checkReleaseOnMain(deps: Deps, app: AppRecord): Promise<ReleaseCheck | undefined> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `release-check-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    return await checkRelease(dir);
  } catch (err) {
    console.error(`[release-check] ${describeError(err)}`);
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 출시 준비 요청 때 점검표를 스레드에 올린다. 빠진 게 있으면 [빠진 필수 기능 만들기] */
export async function postReleaseCheck(deps: Deps, app: AppRecord, threadTs: string): Promise<ReleaseCheck | undefined> {
  const c = await checkReleaseOnMain(deps, app);
  if (!c) {
    await deps.notifier.post(app.slack_channel_id, "출시 필수 기능 점검을 하지 못했어요 (레포를 읽지 못함). 출시 준비는 계속할 수 있어요.", { threadTs });
    return undefined;
  }
  const text = releaseCheckText(c);
  await deps.notifier.post(app.slack_channel_id, text, { threadTs, blocks: releaseCheckBlocks(app.id, text, missingItems(c).length > 0) });
  return c;
}

export interface Clicked {
  ts: string;
  threadTs: string;
}

/** [빠진 필수 기능 만들기]: main 을 다시 점검하고, 빠진 게 있으면 새 메시지 스레드에서 보통 수정 요청 */
export async function startReleaseFix(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const app = deps.store.getApp(Number(value));
  if (!app) throw new Error("이 앱을 찾지 못했어요.");
  const { notifier } = deps;
  const c = await checkReleaseOnMain(deps, app);
  if (!c) throw new Error("레포를 읽지 못했어요. 잠시 뒤 다시 눌러 주세요.");
  const missing = missingItems(c);
  if (!missing.length) {
    await notifier.update(app.slack_channel_id, at.ts, "출시 필수 기능 점검", settledNote(`${releaseCheckText(c)}\n(다시 확인해 보니 빠진 게 없어요)`));
    return;
  }
  const root = await notifier.post(
    app.slack_channel_id,
    `🧰 <@${userId}> 님 요청으로 출시 필수 기능을 넣어요: ${missing.map((i) => i.label).join(", ")}`,
  );
  await notifier.update(app.slack_channel_id, at.ts, "출시 필수 기능 점검", settledNote(`${releaseCheckText(c)}\n➡️ <@${userId}> 님이 수정 요청을 시작했어요.`));
  await requestChange(deps, app, { threadTs: root, userId, request: releaseFixRequest(c) });
}

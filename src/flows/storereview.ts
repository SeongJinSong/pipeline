import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { AscError, type AscClient, type AscResource } from "../integrations/appstoreconnect.js";
import { reviewStatusBlocks, reviewSubmitBlocks, settledNote } from "../slack/blocks.js";
import type { AppRecord, StoreReviewRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import type { Deps } from "./context.js";
import { flushPendingUpdate } from "./appupdate.js";
import { offerNewBuild } from "./reviewswap.js";
import { checkStore } from "./store.js";
import { pollTesterInvites } from "./testers.js";
import { keysClient, syncBlocker, type Clicked } from "./storesync.js";

/**
 * App Store 제출 ③ (docs/plans/0027): 제출 전 검사 → [심사 제출] → 심사 상태 알림 → [출시].
 * 심사 제출·제출 취소·출시는 되돌리기 어려워 관리자 버튼 + 확인 창 뒤에만 둔다.
 * 애플 공식 API 에는 거절 사유 글(앱 심사 메시지)을 읽는 곳이 없어, 거절되면 App Store Connect 링크만 준다.
 */

/** "심사 제출해줘" / "앱스토어 심사 올려줘". "심사 준비" 는 스토어 점검(0024) 이 받는다 */
export function isReviewSubmitRequest(text: string): boolean {
  return /심사\s*(에\s*)?(제출|다시\s*제출|재제출|올려|넣어|보내)/.test(text) && !/준비/.test(text);
}

/** "심사 상태 알려줘" / "심사 결과 어때?" */
export function isReviewStatusRequest(text: string): boolean {
  return /심사\s*(상태|결과|진행|어떻게)/.test(text);
}

/** 편집·제출할 수 있는 버전 상태 */
const EDITABLE = new Set(["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"]);
/** 애플 쪽에 가 있는 버전 상태 (이 동안은 새로 제출하지 않는다) */
const IN_REVIEW = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_REVIEW", "WAITING_FOR_EXPORT_COMPLIANCE"]);
/** 다른 제출이 애플 쪽에서 돌고 있는 reviewSubmission 상태 */
const SUBMISSION_BUSY = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW", "CANCELING", "COMPLETING"]);
/** 다시 쓸 수 있는 reviewSubmission (만들고 안 보낸 것, 거절돼 답을 기다리는 것) */
const SUBMISSION_REUSABLE = new Set(["READY_FOR_REVIEW", "UNRESOLVED_ISSUES"]);
/** 지켜볼 버전 상태 (심사 상태 명령으로 지켜보기 시작할 때) */
const WATCHABLE = new Set([...IN_REVIEW, "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_DISTRIBUTION"]);

export const versionState = (r: AscResource | undefined) => String(r?.attributes?.appVersionState ?? r?.attributes?.appStoreState ?? "");
const attr = (r: AscResource | undefined, k: string) => r?.attributes?.[k];
const one = (d: AscResource | AscResource[] | null | undefined) => (Array.isArray(d) ? d[0] : (d ?? undefined));
export const ascError = (err: unknown) => (err instanceof AscError ? err.message.replace(/^App Store Connect /, "") : describeError(err).split("\n")[0]);
export const ascAppLink = (ascAppId: string) => `https://appstoreconnect.apple.com/apps/${ascAppId}/distribution`;

export interface CheckLine {
  label: string;
  /** ok: 통과, warn: 사람이 볼 것 (제출은 됨), block: 제출 못 함 */
  level: "ok" | "warn" | "block";
  note?: string;
}

// ── 권한 문구 (레포 mobile/app.json) ──────────────────────────────

/**
 * 설정 플러그인이 옵션을 안 주면 영어 기본 문구(Info.plist NS…UsageDescription)를 넣는 것들.
 * 12-22 포그니·오후사이가 expo-image-picker 의 마이크 기본 문구로 5.1.1 거절됐다.
 * 값이 false 면 문구를 빼고, 문자열이면 그 문구를 쓴다.
 */
export const PERMISSION_PLUGINS: Record<string, Record<string, string>> = {
  "expo-image-picker": { photosPermission: "사진 보관함", cameraPermission: "카메라", microphonePermission: "마이크" },
  "expo-camera": { cameraPermission: "카메라", microphonePermission: "마이크" },
  "expo-media-library": { photosPermission: "사진 보관함", savePhotosPermission: "사진 저장" },
  "expo-secure-store": { faceIDPermission: "Face ID" },
  "expo-local-authentication": { faceIDPermission: "Face ID" },
  "expo-location": { locationWhenInUsePermission: "위치" },
  "expo-contacts": { contactsPermission: "연락처" },
  "expo-calendar": { calendarPermission: "캘린더", remindersPermission: "미리 알림" },
  "expo-av": { microphonePermission: "마이크" },
  "expo-audio": { microphonePermission: "마이크" },
  "expo-tracking-transparency": { userTrackingPermission: "추적" },
};

const HANGUL = /[가-힣]/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * app.json 만 읽는 정적 검사. `npx expo config --type introspect` 처럼 플러그인을 실제로 돌리지는 않는다
 * (공용 서버에서 npm install 을 피하려고). 그래서 목록에 없는 플러그인이 넣는 문구는 못 잡는다.
 */
export function permissionProblems(appJson: unknown): string[] {
  const expo = isObj(appJson) && isObj(appJson.expo) ? appJson.expo : undefined;
  if (!expo) return [];
  const out: string[] = [];
  const plugins = Array.isArray(expo.plugins) ? expo.plugins : [];
  for (const p of plugins) {
    const name = typeof p === "string" ? p : Array.isArray(p) && typeof p[0] === "string" ? p[0] : undefined;
    const opts = Array.isArray(p) && isObj(p[1]) ? p[1] : {};
    const known = name ? PERMISSION_PLUGINS[name] : undefined;
    if (!known) continue;
    for (const [opt, what] of Object.entries(known)) {
      const v = opts[opt];
      if (v === false) continue;
      if (typeof v === "string" && HANGUL.test(v)) continue;
      out.push(
        typeof v === "string"
          ? `\`${name}\` 의 ${what} 문구(\`${opt}\`)가 한국어가 아니에요`
          : `\`${name}\` 이 ${what} 권한 문구를 영어 기본값으로 넣어요 → \`${opt}\` 에 한국어 문구를 쓰거나, 안 쓰면 \`false\``,
      );
    }
  }
  const ios = isObj(expo.ios) ? expo.ios : {};
  const plist = isObj(ios.infoPlist) ? ios.infoPlist : {};
  for (const [k, v] of Object.entries(plist)) {
    if (/^NS\w+UsageDescription$/.test(k) && typeof v === "string" && !HANGUL.test(v)) out.push(`\`ios.infoPlist.${k}\` 가 한국어가 아니에요`);
  }
  return out;
}

// ── App Store Connect 쪽 검사 ───────────────────────────────────

export interface Preflight {
  lines: CheckLine[];
  version?: { id: string; string: string; state: string };
  buildNumber?: string;
  /** 다시 쓸 reviewSubmission (READY_FOR_REVIEW·UNRESOLVED_ISSUES) */
  reuse?: { id: string; state: string };
  /** 이미 심사 중인 버전 (새로 제출하지 않고 지켜보기만) */
  inReview?: { id: string; string: string; state: string };
}

export async function listSubmissions(c: AscClient, ascAppId: string): Promise<AscResource[]> {
  return c.list(`/v1/reviewSubmissions?filter[app]=${encodeURIComponent(ascAppId)}&filter[platform]=IOS&limit=20`, 1);
}

export async function listVersions(c: AscClient, ascAppId: string): Promise<AscResource[]> {
  return c.list(`/v1/apps/${encodeURIComponent(ascAppId)}/appStoreVersions?filter[platform]=IOS&limit=10`, 1);
}

/** 읽기만 한다. block 이 하나라도 있으면 제출 버튼을 안 준다 */
export async function ascPreflight(c: AscClient, ascAppId: string): Promise<Preflight> {
  const lines: CheckLine[] = [];
  const versions = await listVersions(c, ascAppId);
  const editable = versions.find((v) => EDITABLE.has(versionState(v)));
  const busy = versions.find((v) => IN_REVIEW.has(versionState(v)));
  const subs = await listSubmissions(c, ascAppId);
  const subBusy = subs.find((s) => SUBMISSION_BUSY.has(String(attr(s, "state"))));
  const reusable = subs.find((s) => SUBMISSION_REUSABLE.has(String(attr(s, "state"))));
  const out: Preflight = { lines };
  if (busy || subBusy) {
    if (busy) out.inReview = { id: busy.id, string: String(attr(busy, "versionString") ?? ""), state: versionState(busy) };
    lines.push({ label: "심사 중인 제출", level: "block", note: busy ? `버전 ${attr(busy, "versionString")} 이 ${stateKo(versionState(busy))} 상태예요. 끝나거나 취소한 뒤에 제출해요` : `다른 제출이 ${stateKo(String(attr(subBusy, "state")))} 상태예요` });
    return out;
  }
  if (!editable) {
    lines.push({ label: "제출할 버전", level: "block", note: "준비 중인 버전이 없어요. [App Store Connect 에 반영] 으로 버전을 만들어 주세요" });
    return out;
  }
  out.version = { id: editable.id, string: String(attr(editable, "versionString") ?? ""), state: versionState(editable) };
  lines.push({ label: `버전 ${out.version.string} (${stateKo(out.version.state)})`, level: "ok" });

  const build = one((await c.get(`/v1/appStoreVersions/${editable.id}/build`).catch(() => ({ data: null }))).data);
  if (!build) lines.push({ label: "빌드", level: "block", note: "버전에 붙은 빌드가 없어요. [App Store Connect 에 반영] 뒤 빌드 버튼으로 골라 주세요" });
  else {
    out.buildNumber = String(attr(build, "version") ?? build.id);
    const problems = [
      attr(build, "processingState") && attr(build, "processingState") !== "VALID" ? `처리 상태 ${attr(build, "processingState")}` : "",
      attr(build, "expired") === true ? "만료된 빌드" : "",
    ].filter(Boolean);
    lines.push({ label: `빌드 ${out.buildNumber}`, level: problems.length ? "block" : "ok", ...(problems.length ? { note: problems.join(", ") } : {}) });
    if (attr(build, "usesNonExemptEncryption") === null) lines.push({ label: "수출 규정(암호화)", level: "warn", note: "빌드에 답이 없어요. 제출이 '수출 규정 대기' 에 걸릴 수 있어요 (app.json `ios.config.usesNonExemptEncryption`)" });
  }

  const detail = one((await c.get(`/v1/appStoreVersions/${editable.id}/appStoreReviewDetail`).catch(() => ({ data: null }))).data);
  const missing = ["contactFirstName", "contactLastName", "contactEmail", "contactPhone"].filter((k) => !attr(detail, k));
  lines.push(missing.length ? { label: "심사 연락처", level: "block", note: `비어 있어요: ${missing.join(", ")}` } : { label: "심사 연락처", level: "ok" });
  if (detail && attr(detail, "demoAccountRequired") === true && !attr(detail, "demoAccountName")) lines.push({ label: "데모 계정", level: "block", note: "'로그인 필요' 인데 데모 계정이 비어 있어요" });

  if (reusable) out.reuse = { id: reusable.id, state: String(attr(reusable, "state")) };
  return out;
}

// ── 상태 문구 ─────────────────────────────────────────────────

const STATE_KO: Record<string, string> = {
  PREPARE_FOR_SUBMISSION: "제출 준비 중",
  READY_FOR_REVIEW: "제출 준비됨",
  WAITING_FOR_REVIEW: "심사 대기 중",
  IN_REVIEW: "심사 중",
  WAITING_FOR_EXPORT_COMPLIANCE: "수출 규정 대기",
  PENDING_DEVELOPER_RELEASE: "승인됨 (출시 대기)",
  PENDING_APPLE_RELEASE: "승인됨 (애플 출시 대기)",
  PROCESSING_FOR_DISTRIBUTION: "승인됨 (배포 처리 중)",
  READY_FOR_DISTRIBUTION: "출시됨",
  READY_FOR_SALE: "출시됨",
  REJECTED: "거절됨",
  METADATA_REJECTED: "메타데이터 거절됨",
  INVALID_BINARY: "빌드 거절됨",
  DEVELOPER_REJECTED: "제출 취소됨",
  REPLACED_WITH_NEW_VERSION: "새 버전으로 바뀜",
  UNRESOLVED_ISSUES: "거절됨 (답변 대기)",
  CANCELING: "취소 중",
  COMPLETING: "마무리 중",
  COMPLETE: "끝남",
};
export const stateKo = (s: string) => STATE_KO[s] ?? s;

export interface ReviewNews {
  text: string;
  /** 더 지켜볼 필요 없음 */
  done: boolean;
  /** [출시] 버튼 */
  release?: boolean;
  /** [제출 취소] 버튼 */
  cancel?: boolean;
}

/** 버전 상태(주) + 제출 상태(보조) → 스레드에 올릴 말 */
export function reviewNews(r: Pick<StoreReviewRecord, "version_string" | "asc_app_id">, ver: string, sub: string): ReviewNews {
  const v = `버전 ${r.version_string}`;
  const link = ascAppLink(r.asc_app_id);
  if (ver === "PENDING_DEVELOPER_RELEASE") return { text: `🎉 ${v} 심사가 승인됐어요. 수동 출시라 [출시] 를 누르면 App Store 에 나가요.`, done: false, release: true };
  if (ver === "PENDING_APPLE_RELEASE" || ver === "PROCESSING_FOR_DISTRIBUTION") return { text: `🎉 ${v} 심사가 승인됐어요. 애플이 출시 처리 중이에요.`, done: false };
  if (ver === "READY_FOR_DISTRIBUTION" || ver === "READY_FOR_SALE") return { text: `🚀 ${v} 이 App Store 에 출시됐어요.`, done: true };
  if (ver === "REJECTED" || ver === "METADATA_REJECTED" || ver === "INVALID_BINARY" || sub === "UNRESOLVED_ISSUES")
    return {
      text: `❌ ${v} 이 ${stateKo(ver || sub)} 상태예요. 애플 공식 API 로는 거절 사유 글을 읽을 수 없어 App Store Connect 에서 확인해 주세요: <${link}|앱 심사 메시지>. 고친 뒤 \`@파피 심사 다시 제출해줘\` 로 다시 올려요.`,
      done: true,
    };
  if (ver === "DEVELOPER_REJECTED" || sub === "CANCELING" || (sub === "COMPLETE" && EDITABLE.has(ver))) return { text: `↩️ ${v} 제출이 취소됐어요.`, done: true };
  if (ver === "REPLACED_WITH_NEW_VERSION") return { text: `${v} 이 새 버전으로 바뀌어 더 지켜보지 않아요.`, done: true };
  if (ver === "IN_REVIEW") return { text: `🔎 ${v} 심사가 시작됐어요.`, done: false, cancel: true };
  if (ver === "WAITING_FOR_REVIEW") return { text: `⏳ ${v} 이 심사 대기 중이에요.`, done: false, cancel: true };
  if (ver === "WAITING_FOR_EXPORT_COMPLIANCE") return { text: `⚠️ ${v} 이 수출 규정(암호화) 답을 기다려요. App Store Connect 에서 답해 주세요: <${link}|앱 페이지>`, done: false };
  return { text: `${v} 상태: ${stateKo(ver || sub || "알 수 없음")}`, done: false };
}

async function readState(c: AscClient, r: StoreReviewRecord): Promise<{ ver: string; sub: string }> {
  const ver = versionState(one((await c.get(`/v1/appStoreVersions/${r.version_id}?fields[appStoreVersions]=appVersionState,appStoreState,versionString`)).data));
  let sub = "";
  if (r.submission_id) sub = String(attr(one((await c.get(`/v1/reviewSubmissions/${r.submission_id}`).catch(() => ({ data: null }))).data), "state") ?? "");
  return { ver, sub };
}

// ── 흐름 ─────────────────────────────────────────────────────

const lineMark = { ok: "✅", warn: "⚠️", block: "⛔" } as const;
export const checkText = (lines: CheckLine[]) => lines.map((l) => `${lineMark[l.level]} ${l.label}${l.note ? ` — ${l.note}` : ""}`).join("\n");

/** 버튼 값 `<앱 id>:<App Store Connect 앱 번호>:<버전 id>` */
const reviewValue = (appId: number, ascAppId: string, versionId: string) => [appId, ascAppId, versionId].join(":");
function parseValue(deps: Deps, value: string): { app: AppRecord; ascAppId: string; versionId: string } {
  const [id, ascAppId, versionId] = value.split(":");
  const app = deps.store.getApp(Number(id));
  if (!app || !ascAppId || !versionId) throw new Error("모르는 버튼이에요. `@파피 심사 제출해줘` 를 다시 해 주세요.");
  return { app, ascAppId, versionId };
}

/** "심사 제출해줘": main 을 받아 레포 검사 + App Store Connect 검사 → 점검표와 [심사 제출]. 읽기만 해서 누구나 */
export async function offerReviewSubmit(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `review-check-${Date.now()}`);
  const post = (text: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, text, { threadTs, ...(blocks ? { blocks } : {}) });
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    const check = await checkStore(dir);
    if (!check.mobile) return void (await post("이 레포에는 휴대폰 앱(`mobile/app.json`)이 없어 App Store 심사 제출을 할 수 없어요."));
    const blocked = syncBlocker(deps, { ...check, info: check.info ?? ({} as never) });
    if (blocked) return void (await post(`심사 제출 전에 막힌 곳이 있어요: ${blocked}`));
    const appJson = JSON.parse(await readFile(join(dir, "mobile/app.json"), "utf8").catch(() => "{}")) as unknown;
    const perms = permissionProblems(appJson);
    const lines: CheckLine[] = [
      perms.length
        ? { label: "권한 문구 (`mobile/app.json`)", level: "block", note: `${perms.join(" / ")}. 고친 뒤에는 새 iOS 빌드가 필요해요 (5.1.1 거절 사유)` }
        : { label: "권한 문구 (`mobile/app.json`, 플러그인 기본 영어 문구 없음)", level: "ok" },
      check.items.find((i) => i.key === "export_compliance")?.ok === false
        ? { label: "수출 규정", level: "warn", note: "`ios.config.usesNonExemptEncryption` 이 없어요" }
        : { label: "수출 규정 (app.json)", level: "ok" },
    ];
    const c = await keysClient(deps, check.ascAppId!);
    const pre = await ascPreflight(c, check.ascAppId!);
    lines.push(...pre.lines);
    lines.push({ label: "개인정보 라벨", level: "warn", note: "API 가 없어 확인 못 해요. App Store Connect › 앱 개인정보 가 `store/privacy-labels.json` 답안과 같은지 봐 주세요" });
    if (perms.length && pre.buildNumber) lines.push({ label: "참고", level: "warn", note: `빌드 ${pre.buildNumber} 이 고치기 전 코드로 만든 것이면 그 빌드에도 같은 문구가 들어 있어요` });
    const ok = !lines.some((l) => l.level === "block");
    const head = `*App Store 심사 제출 전 검사* (레포 main + App Store Connect)`;
    const tail = ok
      ? `[심사 제출] 을 누르면 버전 ${pre.version!.string} (빌드 ${pre.buildNumber}) 를 애플 심사에 보내요.${pre.reuse ? ` 이전 제출(${stateKo(pre.reuse.state)})을 이어서 써요.` : ""} 결과는 30분마다 확인해 이 스레드에 알려요.`
      : pre.inReview
        ? "이미 심사 중이라 새로 제출하지 않아요. `@파피 심사 상태` 로 결과 알림을 켤 수 있어요."
        : "⛔ 항목을 고친 뒤 다시 `@파피 심사 제출해줘` 해 주세요.";
    const text = [head, checkText(lines), tail].join("\n");
    await post(text, reviewSubmitBlocks(text, ok ? reviewValue(app.id, check.ascAppId!, pre.version!.id) : undefined));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 제출 만들기(또는 이어 쓰기) → 버전 넣기 → 보내기. 실패하면 새로 만든 제출을 취소하고 이유를 담아 던진다 */
export async function sendSubmission(c: AscClient, ascAppId: string, versionId: string, reuseId?: string): Promise<string> {
  let submissionId = reuseId;
  let created = false;
  try {
    if (!submissionId) {
      const doc = await c.post("/v1/reviewSubmissions", {
        data: { type: "reviewSubmissions", attributes: { platform: "IOS" }, relationships: { app: { data: { type: "apps", id: ascAppId } } } },
      });
      submissionId = one(doc.data)!.id;
      created = true;
    }
    const items = await c.list(`/v1/reviewSubmissions/${submissionId}/items?include=appStoreVersion&limit=50`, 1);
    const has = items.some((i) => {
      const d = i.relationships?.appStoreVersion?.data;
      return d && !Array.isArray(d) && d.id === versionId;
    });
    if (!has) {
      await c.post("/v1/reviewSubmissionItems", {
        data: {
          type: "reviewSubmissionItems",
          relationships: { reviewSubmission: { data: { type: "reviewSubmissions", id: submissionId } }, appStoreVersion: { data: { type: "appStoreVersions", id: versionId } } },
        },
      });
    }
    await c.patch(`/v1/reviewSubmissions/${submissionId}`, { data: { type: "reviewSubmissions", id: submissionId, attributes: { submitted: true } } });
    return submissionId;
  } catch (err) {
    let cleanup = "";
    if (created && submissionId) {
      cleanup = await c
        .patch(`/v1/reviewSubmissions/${submissionId}`, { data: { type: "reviewSubmissions", id: submissionId, attributes: { canceled: true } } })
        .then(() => " 만든 제출은 취소했어요.")
        .catch(() => ` 만든 제출(${submissionId})이 '제출 준비됨' 으로 남았을 수 있어요. 다음 제출 때 이어 쓰거나 App Store Connect 에서 지워 주세요.`);
    }
    throw new Error(`${ascError(err)}.${cleanup}`);
  }
}

/**
 * [심사 제출] (관리자, 확인 창): App Store Connect 만 다시 검사 → reviewSubmission 만들기(또는 이어 쓰기) → 버전 넣기 → submitted.
 * 중간에 실패하면 새로 만든 제출은 취소를 시도한다 (안 보낸 제출이 남아 한도를 차지하지 않게).
 */
export async function runReviewSubmit(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const { app, ascAppId, versionId } = parseValue(deps, value);
  const c = await keysClient(deps, ascAppId);
  const pre = await ascPreflight(c, ascAppId);
  const blocks = pre.lines.filter((l) => l.level === "block");
  if (blocks.length) throw new Error(`지금은 제출할 수 없어요.\n${checkText(blocks)}`);
  if (pre.version?.id !== versionId) throw new Error("검사한 뒤 버전이 바뀌었어요. `@파피 심사 제출해줘` 를 다시 해 주세요.");
  await deps.notifier.update(app.slack_channel_id, at.ts, "심사 제출", settledNote(`⏳ <@${userId}> 님이 버전 ${pre.version.string} (빌드 ${pre.buildNumber}) 심사 제출을 시작했어요.`));

  let submissionId: string;
  try {
    submissionId = await sendSubmission(c, ascAppId, versionId, pre.reuse?.id);
  } catch (err) {
    await deps.notifier.post(app.slack_channel_id, `⚠️ 심사 제출이 안 됐어요: ${(err as Error).message}`, { threadTs: at.threadTs });
    return;
  }
  const rec = deps.store.watchStoreReview({
    app_id: app.id,
    asc_app_id: ascAppId,
    submission_id: submissionId,
    version_id: versionId,
    version_string: pre.version.string,
    channel_id: app.slack_channel_id,
    thread_ts: at.threadTs,
    last_state: "WAITING_FOR_REVIEW/WAITING_FOR_REVIEW",
  });
  const text = `📮 <@${userId}> 님이 버전 ${pre.version.string} (빌드 ${pre.buildNumber}) 를 심사에 제출했어요. 30분마다 상태를 보고 바뀌면 여기에 알려요.`;
  await deps.notifier.post(app.slack_channel_id, text, { threadTs: at.threadTs, blocks: reviewStatusBlocks(text, { cancel: String(rec.id) }) });
}

/** [제출 취소] (관리자, 확인 창). 심사 대기·심사 중에만 */
export async function runReviewCancel(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const rec = deps.store.getStoreReview(Number(value));
  if (!rec?.submission_id) throw new Error("이 제출 기록을 찾지 못했어요. App Store Connect 에서 취소해 주세요.");
  const c = await keysClient(deps, rec.asc_app_id);
  const { ver, sub } = await readState(c, rec);
  if (!["WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_REVIEW"].includes(sub)) throw new Error(`지금은 취소할 수 없어요 (제출 ${stateKo(sub)}, 버전 ${stateKo(ver)}).`);
  await c.patch(`/v1/reviewSubmissions/${rec.submission_id}`, { data: { type: "reviewSubmissions", id: rec.submission_id, attributes: { canceled: true } } });
  deps.store.updateStoreReview(rec.id, { status: "closed", last_state: "CANCELED" });
  await deps.notifier.update(rec.channel_id, at.ts, "제출 취소", settledNote(`↩️ <@${userId}> 님이 버전 ${rec.version_string} 심사 제출을 취소했어요. 고친 뒤 \`@파피 심사 제출해줘\` 로 다시 올려요.`));
}

/** [출시] (관리자, 확인 창). 승인 후 수동 출시 대기(PENDING_DEVELOPER_RELEASE)일 때만 */
export async function runReviewRelease(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const rec = deps.store.getStoreReview(Number(value));
  if (!rec) throw new Error("이 제출 기록을 찾지 못했어요.");
  const c = await keysClient(deps, rec.asc_app_id);
  const { ver } = await readState(c, rec);
  if (ver !== "PENDING_DEVELOPER_RELEASE") throw new Error(`지금은 출시할 수 없어요 (버전 ${stateKo(ver)}).`);
  await c.post("/v1/appStoreVersionReleaseRequests", {
    data: { type: "appStoreVersionReleaseRequests", relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: rec.version_id } } } },
  });
  deps.store.updateStoreReview(rec.id, { last_state: "RELEASE_REQUESTED" });
  await deps.notifier.update(rec.channel_id, at.ts, "출시", settledNote(`🚀 <@${userId}> 님이 버전 ${rec.version_string} 출시를 눌렀어요. App Store 에 보이기까지 몇 시간 걸릴 수 있어요.`));
}

/** "심사 상태": 지금 상태를 알리고, 애플 쪽에 가 있는 버전이면 지켜보기 시작 (읽기만 해서 누구나) */
export async function offerReviewStatus(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  const post = (text: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, text, { threadTs, ...(blocks ? { blocks } : {}) });
  const check = await checkStoreAsc(deps, app);
  if (typeof check === "string") return void (await post(check));
  const { c, ascAppId } = check;
  const versions = await listVersions(c, ascAppId);
  const subs = await listSubmissions(c, ascAppId);
  const v = versions.find((x) => WATCHABLE.has(versionState(x))) ?? versions.find((x) => EDITABLE.has(versionState(x))) ?? versions[0];
  if (!v) return void (await post("App Store Connect 에 iOS 버전이 아직 없어요."));
  const ver = versionState(v);
  const sub = subs.find((s) => SUBMISSION_BUSY.has(String(attr(s, "state")))) ?? subs.find((s) => SUBMISSION_REUSABLE.has(String(attr(s, "state"))));
  const subState = String(attr(sub, "state") ?? "");
  const base = { version_string: String(attr(v, "versionString") ?? ""), asc_app_id: ascAppId };
  const news = reviewNews(base, ver, subState);
  if (!WATCHABLE.has(ver)) return void (await post(`${news.text}\n지켜볼 심사가 없어요. 제출은 \`@파피 심사 제출해줘\`.`));
  const rec = deps.store.watchStoreReview({
    app_id: app.id,
    asc_app_id: ascAppId,
    submission_id: sub?.id ?? null,
    version_id: v.id,
    version_string: base.version_string,
    channel_id: app.slack_channel_id,
    thread_ts: threadTs,
    last_state: `${subState}/${ver}`,
  });
  const text = `${news.text}\n30분마다 상태를 보고 바뀌면 이 스레드에 알려요.`;
  await post(text, reviewStatusBlocks(text, { cancel: news.cancel && rec.submission_id ? String(rec.id) : undefined, release: news.release ? String(rec.id) : undefined }));
}

export type IosReviewState = { state: "clear" } | { state: "busy"; note: string } | { state: "unknown"; why: string };

/** main 의 `mobile/eas.json` 에 적힌 App Store Connect 앱 번호. 없으면 "" */
export async function ascAppIdOf(deps: Deps, app: AppRecord): Promise<string> {
  const [owner, repo] = app.repo.split("/");
  const { data } = await deps.github.octokit.repos.getContent({ owner, repo, path: "mobile/eas.json" });
  const eas = JSON.parse("content" in data ? Buffer.from(data.content, "base64").toString("utf8") : "{}") as { submit?: { production?: { ios?: { ascAppId?: string } } } };
  return String(eas.submit?.production?.ios?.ascAppId ?? "");
}

/**
 * 지금 애플 심사에 걸린 iOS 버전이 있는지 (심사 중인 앱의 내용을 바꾸지 않으려고, docs/plans/0033).
 * 있으면 결과를 지켜보기 시작한다 (threadTs 를 주고, 아직 지켜보는 기록이 없을 때).
 */
export async function iosReviewState(deps: Deps, app: AppRecord, threadTs?: string): Promise<IosReviewState> {
  try {
    const ascAppId = await ascAppIdOf(deps, app);
    if (!ascAppId) return { state: "unknown", why: "`mobile/eas.json` 에 App Store Connect 앱 번호가 없음" };
    const c = await keysClient(deps, ascAppId);
    const versions = await listVersions(c, ascAppId);
    const busy = versions.find((v) => IN_REVIEW.has(versionState(v)));
    const sub = (await listSubmissions(c, ascAppId)).find((s) => SUBMISSION_BUSY.has(String(attr(s, "state"))));
    if (!busy && !sub) return { state: "clear" };
    const string = String(attr(busy, "versionString") ?? "");
    if (busy && threadTs && !deps.store.listWatchedStoreReviews().some((r) => r.app_id === app.id && r.version_id === busy.id)) {
      deps.store.watchStoreReview({
        app_id: app.id,
        asc_app_id: ascAppId,
        submission_id: sub?.id ?? null,
        version_id: busy.id,
        version_string: string,
        channel_id: app.slack_channel_id,
        thread_ts: threadTs,
        last_state: `${String(attr(sub, "state") ?? "")}/${versionState(busy)}`,
      });
    }
    return { state: "busy", note: `${string ? `버전 ${string} ` : ""}${stateKo(busy ? versionState(busy) : String(attr(sub, "state")))}` };
  } catch (err) {
    return { state: "unknown", why: ascError(err).split("\n")[0].slice(0, 200) };
  }
}

async function checkStoreAsc(deps: Deps, app: AppRecord): Promise<{ c: AscClient; ascAppId: string } | string> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `review-status-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    const check = await checkStore(dir);
    if (!check.mobile) return "이 레포에는 휴대폰 앱(`mobile/app.json`)이 없어요.";
    const blocked = syncBlocker(deps, { ...check, info: check.info ?? ({} as never) });
    if (blocked) return blocked;
    return { c: await keysClient(deps, check.ascAppId!), ascAppId: check.ascAppId! };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 지켜보는 제출을 한 번씩 확인해, 상태가 바뀐 것만 스레드에 알린다. 한 앱이 실패해도 나머지는 계속 */
export async function pollStoreReviews(deps: Deps): Promise<void> {
  const clients = new Map<string, AscClient>();
  for (const rec of deps.store.listWatchedStoreReviews()) {
    try {
      if (Date.now() - Date.parse(`${rec.created_at.replace(" ", "T")}Z`) > 30 * 24 * 3600 * 1000) {
        deps.store.updateStoreReview(rec.id, { status: "closed" });
        continue;
      }
      let c = clients.get(rec.asc_app_id);
      if (!c) clients.set(rec.asc_app_id, (c = await keysClient(deps, rec.asc_app_id)));
      const { ver, sub } = await readState(c, rec);
      // 심사 대기 중에 더 새 빌드가 올라왔으면 바꿀지 한 번 묻는다 (docs/plans/0040)
      if (ver === "WAITING_FOR_REVIEW") await offerNewBuild(deps, c, rec).catch((err: unknown) => console.error(`[review-swap] ${describeError(err).split("\n")[0]}`));
      const key = `${sub}/${ver}`;
      if (key === rec.last_state) continue;
      const news = reviewNews(rec, ver, sub);
      deps.store.updateStoreReview(rec.id, { last_state: key, ...(news.done ? { status: "closed" } : {}) });
      if (rec.last_state === "RELEASE_REQUESTED" && !news.done) continue;
      await deps.notifier.post(rec.channel_id, news.text, {
        threadTs: rec.thread_ts,
        blocks: reviewStatusBlocks(news.text, { cancel: news.cancel && rec.submission_id ? String(rec.id) : undefined, release: news.release ? String(rec.id) : undefined }),
      });
      // 심사가 끝났으면 미뤄 둔 앱 업데이트를 이어서 (docs/plans/0033)
      if (news.done || news.release) void flushPendingUpdate(deps, rec.app_id).catch((err: unknown) => console.error("[app-update]", err));
    } catch (err) {
      console.error(`[store-review] ${rec.id}: ${describeError(err).split("\n")[0]}`);
    }
  }
}

/** 봇이 켜질 때 시작. ASC_KEYS 가 없거나 주기가 0 이면 돌지 않는다 */
export function startReviewPoller(deps: Deps): NodeJS.Timeout | undefined {
  const minutes = deps.config.ASC_REVIEW_POLL_MINUTES;
  if (!deps.config.ASC_KEYS?.length || !minutes) return undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void pollStoreReviews(deps)
      .then(() => pollTesterInvites(deps))
      .catch((err: unknown) => console.error("[asc-poll]", err))
      .finally(() => (running = false));
  };
  const t = setInterval(tick, minutes * 60 * 1000);
  t.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
  return t;
}


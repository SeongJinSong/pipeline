import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { appApiUrl } from "../config.js";
import { AscClient, AscError, clientForApp, loadAscKeys, md5, type AscResource, type UploadOperation } from "../integrations/appstoreconnect.js";
import { settledNote, storeBuildBlocks } from "../slack/blocks.js";
import { describeError } from "../util/errors.js";
import type { Deps } from "./context.js";
import { checkStore, SHOTS_DIR, storeMissing, type StoreCheck, type StoreInfo } from "./store.js";

/**
 * App Store 제출 준비 ② (docs/plans/0025): 앱 레포 main 의 `store/` 를 App Store Connect 에 반영하고 빌드를 고르게 한다.
 * 레포가 원본이라 같은 값으로 덮어쓰기만 한다 (다시 눌러도 된다). 심사 제출은 하지 않는다 (③).
 */
const LOCALE = "ko";
/** 편집할 수 있는 버전 상태 (appVersionState 와 옛 appStoreState 둘 다) */
const EDITABLE = new Set(["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"]);
const LIVE = new Set(["READY_FOR_SALE", "READY_FOR_DISTRIBUTION", "PROCESSING_FOR_DISTRIBUTION", "REMOVED_FROM_SALE", "DEVELOPER_REMOVED_FROM_SALE", "REPLACED_WITH_NEW_VERSION", "ACCEPTED"]);
/**
 * 스크린샷 폴더 → App Store Connect screenshotDisplayType. API 문서에 6.9인치·13인치 전용 값이 없어
 * 같은 슬롯을 쓰는 옛 이름을 쓴다 (6.9 → 6.7 슬롯, 13 → 12.9 슬롯). 실제 업로드로 확인할 것 (0025 '확인하지 못한 부분').
 */
export const DISPLAY_TYPES: Record<string, string> = {
  "iphone-6.3": "APP_IPHONE_61",
  "iphone-6.9": "APP_IPHONE_67",
  "ipad-13": "APP_IPAD_PRO_3GEN_129",
};

export interface SyncResult {
  label: string;
  ok: boolean;
  note?: string;
}

export interface SyncOutcome {
  results: SyncResult[];
  /** 빌드를 붙일 편집 버전. 못 찾거나 못 만들었으면 undefined */
  versionId?: string;
  versionString?: string;
  /** 이미 붙어 있는 빌드 번호 */
  currentBuild?: string;
  /** 편집할 수 없어 멈춘 이유 (심사 중 등) */
  stopped?: string;
}

const state = (r: AscResource) => String(r.attributes?.appVersionState ?? r.attributes?.appStoreState ?? r.attributes?.state ?? "");
const rel = (type: string, id: string) => ({ data: { type, id } });
const relId = (r: AscResource | undefined, name: string) => {
  const d = r?.relationships?.[name]?.data;
  return d && !Array.isArray(d) ? d.id : undefined;
};
/** 값이 undefined 인 키는 보내지 않는다 (null 은 지우기로 보낸다) */
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

async function step(results: SyncResult[], label: string, fn: () => Promise<string | void>): Promise<boolean> {
  try {
    const note = await fn();
    results.push({ label, ok: true, ...(note ? { note } : {}) });
    return true;
  } catch (err) {
    results.push({ label, ok: false, note: err instanceof AscError ? err.message.replace(/^App Store Connect /, "") : describeError(err).split("\n")[0] });
    return false;
  }
}

/** 하위 목록에서 ko 하나를 찾아 고치거나 만든다 */
async function upsertLocalization(c: AscClient, listPath: string, type: string, parentRel: string, parentType: string, parentId: string, attrs: Record<string, unknown>): Promise<string> {
  const found = (await c.list(listPath)).find((l) => l.attributes?.locale === LOCALE);
  if (found) {
    await c.patch(`/v1/${type}/${found.id}`, { data: { type, id: found.id, attributes: clean(attrs) } });
    return found.id;
  }
  const doc = await c.post(`/v1/${type}`, { data: { type, attributes: clean({ locale: LOCALE, ...attrs }), relationships: { [parentRel]: rel(parentType, parentId) } } });
  return (doc.data as AscResource).id;
}

export interface SyncInput {
  ascAppId: string;
  info: StoreInfo;
  /** mobile/app.json expo.version (새 편집 버전 번호) */
  appVersion?: string;
  privacyPolicyUrl?: string;
  phone?: string;
  /** 이미 정해 둔 출시 방식(자동·수동)을 바꾸지 않는다 */
  keepRelease?: boolean;
  /** 클론한 레포 (스크린샷 읽기) */
  dir: string;
  check: StoreCheck;
}

/** 레포의 store/ 를 App Store Connect 에 반영 */
export async function syncStore(c: AscClient, input: SyncInput): Promise<SyncOutcome> {
  const { ascAppId, info } = input;
  const results: SyncResult[] = [];
  const app = encodeURIComponent(ascAppId);

  // 1. 앱 정보 (이름·부제·개인정보처리방침 URL·카테고리·연령 등급)
  const infos = await c.list(`/v1/apps/${app}/appInfos`);
  const appInfo = infos.find((i) => !LIVE.has(state(i))) ?? infos[0];
  if (appInfo) {
    await step(results, "이름·부제·개인정보처리방침 URL", async () => {
      await upsertLocalization(c, `/v1/appInfos/${appInfo.id}/appInfoLocalizations`, "appInfoLocalizations", "appInfo", "appInfos", appInfo.id, {
        name: info.name,
        subtitle: info.subtitle,
        privacyPolicyUrl: input.privacyPolicyUrl,
      });
      return input.privacyPolicyUrl ? undefined : "개인정보처리방침 URL 은 백엔드가 없어 넣지 않았어요";
    });
    await step(results, "카테고리", async () => {
      await c.patch(`/v1/appInfos/${appInfo.id}`, {
        data: {
          type: "appInfos",
          id: appInfo.id,
          relationships: {
            primaryCategory: rel("appCategories", info.categories.primary),
            secondaryCategory: { data: info.categories.secondary ? { type: "appCategories", id: info.categories.secondary } : null },
          },
        },
      });
    });
    await step(results, "연령 등급", async () => {
      const doc = await c.get(`/v1/appInfos/${appInfo.id}/ageRatingDeclaration`);
      const id = (doc.data as AscResource).id;
      await c.patch(`/v1/ageRatingDeclarations/${id}`, { data: { type: "ageRatingDeclarations", id, attributes: info.ageRating } });
    });
  } else results.push({ label: "앱 정보", ok: false, note: "appInfos 를 찾지 못했어요" });

  // 2. 가격: 무료. 이미 정해져 있으면 건드리지 않는다
  await step(results, "가격 (무료)", async () => {
    const sched = await c.get(`/v1/apps/${app}/appPriceSchedule?include=manualPrices`).catch((err: unknown) => {
      if (err instanceof AscError && err.status === 404) return undefined;
      throw err;
    });
    if (sched?.included?.some((r) => r.type === "appPrices")) return "이미 정해져 있어 그대로 뒀어요";
    const points = await c.list(`/v1/apps/${app}/appPricePoints?filter[territory]=KOR&limit=200`, 3);
    const free = points.find((p) => Number(p.attributes?.customerPrice) === 0);
    if (!free) throw new Error("무료 가격 단계를 찾지 못했어요");
    await c.post("/v1/appPriceSchedules", {
      data: {
        type: "appPriceSchedules",
        relationships: { app: rel("apps", ascAppId), baseTerritory: rel("territories", "KOR"), manualPrices: { data: [{ type: "appPrices", id: "${free}" }] } },
      },
      included: [{ type: "appPrices", id: "${free}", attributes: { startDate: null }, relationships: { appPricePoint: rel("appPricePoints", free.id) } }],
    });
  });

  // 3. 편집 버전: 있으면 그것, 없으면 app.json version 으로 만든다 (수동 출시)
  const versions = await c.list(`/v1/apps/${app}/appStoreVersions?filter[platform]=IOS&limit=50&include=build`);
  const builds = new Map<string, AscResource>();
  let version = versions.find((v) => EDITABLE.has(state(v)));
  const released = versions.some((v) => LIVE.has(state(v)));
  if (!version) {
    const busy = versions.find((v) => !LIVE.has(state(v)));
    if (busy) {
      return { results, stopped: `버전 ${String(busy.attributes?.versionString)} 이 지금 \`${state(busy)}\` 상태라 건드리지 않았어요` };
    }
    if (!input.appVersion) return { results, stopped: "편집할 버전이 없고 `mobile/app.json` 의 `version` 도 없어 새 버전을 못 만들었어요" };
    if (versions.some((v) => v.attributes?.versionString === input.appVersion)) {
      return { results, stopped: `\`mobile/app.json\` 의 version \`${input.appVersion}\` 은 이미 낸 버전이에요. 올린 뒤 새 빌드를 내고 다시 눌러 주세요` };
    }
    const ok = await step(results, `새 버전 ${input.appVersion} 만들기`, async () => {
      const doc = await c.post("/v1/appStoreVersions", {
        data: { type: "appStoreVersions", attributes: { platform: "IOS", versionString: input.appVersion, releaseType: "MANUAL" }, relationships: { app: rel("apps", ascAppId) } },
      });
      version = doc.data as AscResource;
    });
    if (!ok || !version) return { results };
  }
  const v = version;
  const versionString = String(v.attributes?.versionString ?? input.appVersion ?? "");
  const buildId = relId(v, "build");
  const doc = buildId ? await c.get(`/v1/builds/${buildId}?fields[builds]=version`).catch(() => undefined) : undefined;
  if (doc?.data && !Array.isArray(doc.data)) builds.set(doc.data.id, doc.data);

  await step(results, input.keepRelease ? `버전 ${versionString}: 저작권` : `버전 ${versionString}: 수동 출시·저작권`, async () => {
    await c.patch(`/v1/appStoreVersions/${v.id}`, { data: { type: "appStoreVersions", id: v.id, attributes: clean({ releaseType: input.keepRelease ? undefined : "MANUAL", copyright: info.copyright }) } });
  });

  // 4. 버전 문구
  let locId: string | undefined;
  await step(results, "설명·키워드·프로모션 문구·지원 URL", async () => {
    locId = await upsertLocalization(c, `/v1/appStoreVersions/${v.id}/appStoreVersionLocalizations`, "appStoreVersionLocalizations", "appStoreVersion", "appStoreVersions", v.id, {
      description: info.description,
      keywords: info.keywords,
      promotionalText: info.promotionalText,
      supportUrl: info.supportUrl,
      marketingUrl: info.marketingUrl ?? undefined,
      // 첫 버전에는 '새로운 기능' 을 넣을 수 없다
      whatsNew: released ? info.whatsNew : undefined,
    });
    return !released && info.whatsNew ? "첫 버전이라 '새로운 기능' 은 넣지 않았어요" : undefined;
  });

  // 5. 심사 정보 (비밀번호는 보내지 않는다)
  await step(results, "심사 정보", async () => {
    const r = info.review;
    const attrs = clean({
      contactFirstName: r.contact.firstName,
      contactLastName: r.contact.lastName,
      contactEmail: r.contact.email,
      contactPhone: input.phone,
      demoAccountRequired: r.demoAccountRequired,
      demoAccountName: r.demoAccountName ?? undefined,
      notes: r.notes,
    });
    const cur = await c.get(`/v1/appStoreVersions/${v.id}/appStoreReviewDetail`).catch((err: unknown) => {
      if (err instanceof AscError && err.status === 404) return undefined;
      throw err;
    });
    const id = cur?.data && !Array.isArray(cur.data) ? cur.data.id : undefined;
    if (id) await c.patch(`/v1/appStoreReviewDetails/${id}`, { data: { type: "appStoreReviewDetails", id, attributes: attrs } });
    else await c.post("/v1/appStoreReviewDetails", { data: { type: "appStoreReviewDetails", attributes: attrs, relationships: { appStoreVersion: rel("appStoreVersions", v.id) } } });
    const warn = [];
    if (!input.phone) warn.push("서버 `.env` 에 `ASC_REVIEW_PHONE` 이 없어 연락처 전화번호를 못 넣었어요 (심사 제출에 필요)");
    if (r.demoAccountRequired) warn.push("데모 계정 비밀번호는 App Store Connect › 앱 심사 정보에서 직접 넣어 주세요");
    return warn.join(" / ") || undefined;
  });

  // 6. 스크린샷 (폴더마다, 같으면 건너뜀)
  if (locId) {
    for (const folder of input.check.shots) {
      if (!folder.ok.length || folder.bad.length) continue;
      await step(results, `스크린샷 ${folder.folder} (${folder.ok.length}장)`, () => syncShots(c, locId!, DISPLAY_TYPES[folder.folder], join(input.dir, SHOTS_DIR, folder.folder), folder.ok));
    }
  }
  const currentBuild = buildId ? String(builds.get(buildId)?.attributes?.version ?? "") || undefined : undefined;
  return { results, versionId: v.id, versionString, currentBuild };
}

/** 스토어 정보 파일이 없는 레포: 스크린샷만 레포와 같게 한다 */
export async function syncScreenshots(c: AscClient, versionId: string, dir: string, check: StoreCheck): Promise<SyncResult[]> {
  const results: SyncResult[] = [];
  const loc = (await c.list(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations`)).find((l) => l.attributes?.locale === LOCALE);
  if (!loc) return [{ label: "스크린샷", ok: false, note: "한국어 스토어 정보를 찾지 못했어요" }];
  for (const folder of check.shots) {
    if (!folder.ok.length || folder.bad.length) continue;
    await step(results, `스크린샷 ${folder.folder} (${folder.ok.length}장)`, () => syncShots(c, loc.id, DISPLAY_TYPES[folder.folder], join(dir, SHOTS_DIR, folder.folder), folder.ok));
  }
  return results;
}

/** 올린 스크린샷을 애플이 다 처리했는지. 처리 중에 제출하면 거절된다 */
export async function shotsState(c: AscClient, versionId: string): Promise<"ready" | "processing" | "failed"> {
  const loc = (await c.list(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations`)).find((l) => l.attributes?.locale === LOCALE);
  if (!loc) return "ready";
  const states: string[] = [];
  for (const set of await c.list(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets`)) {
    for (const s of await c.list(`/v1/appScreenshotSets/${set.id}/appScreenshots`)) states.push(String((s.attributes?.assetDeliveryState as { state?: string } | undefined)?.state ?? ""));
  }
  if (states.includes("FAILED")) return "failed";
  return states.every((s) => s === "COMPLETE") ? "ready" : "processing";
}

/** 한 크기의 스크린샷을 레포와 같게. 이미 같은 파일(md5)이 같은 순서면 아무것도 안 한다 */
async function syncShots(c: AscClient, locId: string, displayType: string, folder: string, names: string[]): Promise<string | void> {
  const files = await Promise.all(names.map(async (n) => ({ name: n, data: await readFile(join(folder, n)) })));
  const sums = files.map((f) => md5(f.data));
  const sets = await c.list(`/v1/appStoreVersionLocalizations/${locId}/appScreenshotSets`);
  let set = sets.find((s) => s.attributes?.screenshotDisplayType === displayType);
  if (set) {
    const existing = await c.list(`/v1/appScreenshotSets/${set.id}/appScreenshots`);
    if (existing.length === sums.length && existing.every((s, i) => s.attributes?.sourceFileChecksum === sums[i])) return "이미 같아요";
    for (const s of existing) await c.del(`/v1/appScreenshots/${s.id}`);
  } else {
    const doc = await c.post("/v1/appScreenshotSets", {
      data: { type: "appScreenshotSets", attributes: { screenshotDisplayType: displayType }, relationships: { appStoreVersionLocalization: rel("appStoreVersionLocalizations", locId) } },
    });
    set = doc.data as AscResource;
  }
  const ids: string[] = [];
  for (const [i, f] of files.entries()) {
    const doc = await c.post("/v1/appScreenshots", {
      data: { type: "appScreenshots", attributes: { fileName: f.name, fileSize: f.data.length }, relationships: { appScreenshotSet: rel("appScreenshotSets", set.id) } },
    });
    const shot = doc.data as AscResource;
    await c.upload((shot.attributes?.uploadOperations ?? []) as UploadOperation[], f.data);
    await c.patch(`/v1/appScreenshots/${shot.id}`, { data: { type: "appScreenshots", id: shot.id, attributes: { uploaded: true, sourceFileChecksum: sums[i] } } });
    ids.push(shot.id);
  }
  await c.patch(`/v1/appScreenshotSets/${set.id}/relationships/appScreenshots`, { data: ids.map((id) => ({ type: "appScreenshots", id })) });
}

export interface BuildChoice {
  id: string;
  number: string;
  version: string;
  uploaded: string;
}

/** 처리가 끝난(VALID) 최근 빌드 5개. 만료된 빌드는 뺀다 */
export async function listBuilds(c: AscClient, ascAppId: string): Promise<BuildChoice[]> {
  const doc = await c.get(
    `/v1/builds?filter[app]=${encodeURIComponent(ascAppId)}&filter[processingState]=VALID&filter[expired]=false&sort=-uploadedDate&limit=5&include=preReleaseVersion`,
  );
  const pre = new Map((doc.included ?? []).filter((r) => r.type === "preReleaseVersions").map((r) => [r.id, String(r.attributes?.version ?? "")]));
  const data = Array.isArray(doc.data) ? doc.data : [];
  return data.map((b) => ({
    id: b.id,
    number: String(b.attributes?.version ?? ""),
    version: pre.get(relId(b, "preReleaseVersion") ?? "") ?? "",
    uploaded: String(b.attributes?.uploadedDate ?? "").slice(0, 16).replace("T", " "),
  }));
}

export async function selectBuild(c: AscClient, versionId: string, buildId: string): Promise<void> {
  await c.patch(`/v1/appStoreVersions/${versionId}/relationships/build`, { data: { type: "builds", id: buildId } });
}

const mark = (ok: boolean) => (ok ? "✅" : "⚠️");

export function syncText(o: SyncOutcome): string {
  const lines = ["*App Store Connect 반영 결과* (레포 main 의 `store/` 기준, 심사 제출은 안 했어요)", ...o.results.map((r) => `${mark(r.ok)} ${r.label}${r.note ? ` — ${r.note}` : ""}`)];
  if (o.stopped) lines.push(`⏸ ${o.stopped}`);
  else if (o.versionId) lines.push(o.currentBuild ? `지금 버전 ${o.versionString} 에 붙은 빌드: ${o.currentBuild}. 바꾸려면 아래에서 고르세요.` : `버전 ${o.versionString} 에 붙일 빌드를 아래에서 골라 주세요.`);
  lines.push("개인정보 라벨은 API 가 없어 App Store Connect › 앱 개인정보 에서 직접 넣어요 (점검표의 라벨 답안).");
  return lines.join("\n");
}

/** 키·앱 번호 준비 상태. 준비됐으면 undefined, 아니면 사람에게 보일 이유 */
export function syncBlocker(deps: Pick<Deps, "config">, check: StoreCheck): string | undefined {
  if (!deps.config.ASC_KEYS?.length) return "서버 `.env` 에 `ASC_KEYS` 가 없어요 (App Store Connect API 키). 넣는 방법은 파피 README '앱 출시' 를 봐 주세요.";
  if (!check.ascAppId) return "`mobile/eas.json` 에 `submit.production.ios.ascAppId` 가 없어요 (첫 iOS 빌드·제출 뒤 [완료] 로 들어가요).";
  if (!check.info) return "스토어 정보(`store/app-store.json`)부터 고쳐 주세요.";
  return undefined;
}

export interface Clicked {
  ts: string;
  threadTs: string;
}

export async function keysClient(deps: Deps, ascAppId: string): Promise<AscClient> {
  const { keys, problems } = await loadAscKeys(deps.config);
  if (!keys.length) throw new Error(`App Store Connect 키를 읽지 못했어요. ${problems.join(" / ")}`);
  const c = await clientForApp(keys, ascAppId, deps.fetch ?? fetch);
  if (!c) throw new Error(`키 ${keys.map((k) => k.keyId).join(", ")} 로는 앱 ${ascAppId} 를 볼 수 없어요. 이 앱이 있는 개발자 계정의 키를 \`ASC_KEYS\` 에 더해 주세요.`);
  return c;
}

/** [App Store Connect 에 반영] (관리자): main 을 다시 점검 → 반영 → 결과 + 빌드 버튼 */
export async function runStoreSync(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const app = deps.store.getApp(Number(value));
  if (!app) throw new Error("이 앱을 찾지 못했어요.");
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `store-sync-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    const check = await checkStore(dir);
    const blocked = syncBlocker(deps, check);
    if (blocked) throw new Error(blocked);
    if (storeMissing(check).some((i) => i.key === "shots_iphone")) throw new Error("필수 스크린샷(아이폰 6.3인치급)이 없거나 크기가 틀려요. 먼저 고쳐 주세요.");
    const c = await keysClient(deps, check.ascAppId!);
    await deps.notifier.update(app.slack_channel_id, at.ts, "App Store Connect 반영", settledNote(`⏳ <@${userId}> 님이 App Store Connect 반영을 시작했어요.`));
    const outcome = await syncStore(c, {
      ascAppId: check.ascAppId!,
      info: check.info!,
      appVersion: check.appVersion,
      privacyPolicyUrl: check.hasBackend ? `${appApiUrl(deps.config, app.slug)}/privacy` : undefined,
      phone: deps.config.ASC_REVIEW_PHONE,
      dir,
      check,
    });
    const builds = outcome.versionId ? await listBuilds(c, check.ascAppId!).catch(() => []) : [];
    const text = syncText(outcome);
    await deps.notifier.post(app.slack_channel_id, text, {
      threadTs: at.threadTs,
      blocks: storeBuildBlocks(text, outcome.versionId ? builds.map((b) => ({ ...b, value: buildValue(app.id, check.ascAppId!, outcome.versionId!, b) })) : [], outcome.currentBuild),
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 버튼 값 `<앱 id>:<App Store Connect 앱 번호>:<버전 id>:<빌드 id>:<빌드 번호>` */
export function buildValue(appId: number, ascAppId: string, versionId: string, b: BuildChoice): string {
  return [appId, ascAppId, versionId, b.id, b.number].join(":");
}

export async function runStoreBuild(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const [id, ascAppId, versionId, buildId, number] = value.split(":");
  const app = deps.store.getApp(Number(id));
  if (!app || !ascAppId || !versionId || !buildId) throw new Error("모르는 버튼이에요. [App Store Connect 에 반영] 을 다시 눌러 주세요.");
  const c = await keysClient(deps, ascAppId);
  await selectBuild(c, versionId, buildId);
  await deps.notifier.update(app.slack_channel_id, at.ts, "빌드 선택", settledNote(`✅ <@${userId}> 님이 빌드 ${number || buildId} 를 버전에 붙였어요. 심사 제출은 다음 단계 버튼으로 해요.`));
}

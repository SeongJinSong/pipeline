import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { appApiUrl } from "../config.js";
import { settledNote, storeCheckBlocks } from "../slack/blocks.js";
import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import { requestChange } from "./change.js";
import { syncBlocker } from "./storesync.js";
import type { Deps } from "./context.js";

/**
 * App Store 제출 준비 ① (docs/plans/0024): 앱 레포 `store/` 의 스토어 정보·개인정보 라벨 답안·스크린샷을 점검하고,
 * 없거나 틀리면 [스토어 정보 초안 만들기] 로 에이전트가 초안 PR 을 만든다.
 * App Store Connect 에 쓰는 일(반영·빌드 선택·심사 제출)은 다음 단계에서 한다. 여기서는 레포만 읽는다.
 * 형식 기준은 앱 레포 docs/store.md (templates/app/docs/store.md).
 */
export const STORE_FILE = "store/app-store.json";
export const LABELS_FILE = "store/privacy-labels.json";
export const SHOTS_DIR = "store/screenshots";

/** App Store Connect 카테고리 id (appCategories) */
export const CATEGORIES = [
  "BOOKS", "BUSINESS", "DEVELOPER_TOOLS", "EDUCATION", "ENTERTAINMENT", "FINANCE", "FOOD_AND_DRINK", "GAMES",
  "GRAPHICS_AND_DESIGN", "HEALTH_AND_FITNESS", "LIFESTYLE", "MAGAZINES_AND_NEWSPAPERS", "MEDICAL", "MUSIC",
  "NAVIGATION", "NEWS", "PHOTO_AND_VIDEO", "PRODUCTIVITY", "REFERENCE", "SHOPPING", "SOCIAL_NETWORKING",
  "SPORTS", "STICKERS", "TRAVEL", "UTILITIES", "WEATHER",
] as const;

/** 앱 개인정보 라벨의 데이터 유형. 값은 App Store Connect 화면에 보이는 묶음과 이름 (한국어 · 영어) */
export const DATA_TYPES: Record<string, { group: string; ko: string; en: string }> = {
  NAME: { group: "연락처 정보", ko: "이름", en: "Name" },
  EMAIL_ADDRESS: { group: "연락처 정보", ko: "이메일 주소", en: "Email Address" },
  PHONE_NUMBER: { group: "연락처 정보", ko: "전화번호", en: "Phone Number" },
  PHYSICAL_ADDRESS: { group: "연락처 정보", ko: "물리적 주소", en: "Physical Address" },
  OTHER_CONTACT_INFO: { group: "연락처 정보", ko: "기타 사용자 연락처 정보", en: "Other User Contact Info" },
  HEALTH: { group: "건강 및 피트니스", ko: "건강", en: "Health" },
  FITNESS: { group: "건강 및 피트니스", ko: "피트니스", en: "Fitness" },
  PAYMENT_INFO: { group: "금융 정보", ko: "결제 정보", en: "Payment Info" },
  CREDIT_INFO: { group: "금융 정보", ko: "신용 정보", en: "Credit Info" },
  OTHER_FINANCIAL_INFO: { group: "금융 정보", ko: "기타 금융 정보", en: "Other Financial Info" },
  PRECISE_LOCATION: { group: "위치", ko: "정확한 위치", en: "Precise Location" },
  COARSE_LOCATION: { group: "위치", ko: "대략적인 위치", en: "Coarse Location" },
  SENSITIVE_INFO: { group: "민감한 정보", ko: "민감한 정보", en: "Sensitive Info" },
  CONTACTS: { group: "연락처", ko: "연락처", en: "Contacts" },
  EMAILS_OR_TEXT_MESSAGES: { group: "사용자 콘텐츠", ko: "이메일 또는 문자 메시지", en: "Emails or Text Messages" },
  PHOTOS_OR_VIDEOS: { group: "사용자 콘텐츠", ko: "사진 또는 비디오", en: "Photos or Videos" },
  AUDIO_DATA: { group: "사용자 콘텐츠", ko: "오디오 데이터", en: "Audio Data" },
  GAMEPLAY_CONTENT: { group: "사용자 콘텐츠", ko: "게임플레이 콘텐츠", en: "Gameplay Content" },
  CUSTOMER_SUPPORT: { group: "사용자 콘텐츠", ko: "고객 지원", en: "Customer Support" },
  OTHER_USER_CONTENT: { group: "사용자 콘텐츠", ko: "기타 사용자 콘텐츠", en: "Other User Content" },
  BROWSING_HISTORY: { group: "방문 기록", ko: "방문 기록", en: "Browsing History" },
  SEARCH_HISTORY: { group: "검색 기록", ko: "검색 기록", en: "Search History" },
  USER_ID: { group: "식별자", ko: "사용자 ID", en: "User ID" },
  DEVICE_ID: { group: "식별자", ko: "기기 ID", en: "Device ID" },
  PURCHASE_HISTORY: { group: "구입 항목", ko: "구입 내역", en: "Purchase History" },
  PRODUCT_INTERACTION: { group: "사용 데이터", ko: "제품 상호 작용", en: "Product Interaction" },
  ADVERTISING_DATA: { group: "사용 데이터", ko: "광고 데이터", en: "Advertising Data" },
  OTHER_USAGE_DATA: { group: "사용 데이터", ko: "기타 사용 데이터", en: "Other Usage Data" },
  CRASH_DATA: { group: "진단", ko: "충돌 데이터", en: "Crash Data" },
  PERFORMANCE_DATA: { group: "진단", ko: "성능 데이터", en: "Performance Data" },
  OTHER_DIAGNOSTIC_DATA: { group: "진단", ko: "기타 진단 데이터", en: "Other Diagnostic Data" },
  ENVIRONMENT_SCANNING: { group: "주변 환경", ko: "환경 스캔", en: "Environment Scanning" },
  HANDS: { group: "신체", ko: "손", en: "Hands" },
  HEAD: { group: "신체", ko: "머리", en: "Head" },
  OTHER_DATA_TYPES: { group: "기타 데이터", ko: "기타 데이터 유형", en: "Other Data Types" },
};

export const PURPOSES: Record<string, { ko: string; en: string }> = {
  THIRD_PARTY_ADVERTISING: { ko: "타사 광고", en: "Third-Party Advertising" },
  DEVELOPERS_ADVERTISING: { ko: "개발자의 광고 또는 마케팅", en: "Developer's Advertising or Marketing" },
  ANALYTICS: { ko: "분석", en: "Analytics" },
  PRODUCT_PERSONALIZATION: { ko: "제품 개인화", en: "Product Personalization" },
  APP_FUNCTIONALITY: { ko: "앱 기능", en: "App Functionality" },
  OTHER_PURPOSES: { ko: "기타 목적", en: "Other Purposes" },
};

/**
 * 스크린샷 폴더별 허용 크기 (세로, 가로는 뒤집어 허용). 애플 도움말 Screenshot specifications (2026-12-20 확인):
 * 아이폰은 다이내믹 아일랜드 중형(6.1·6.3인치급)이 필수, 대형(6.9인치급)은 선택. 아이패드 지원 앱은 13인치가 필수.
 */
export const SHOT_SIZES: Record<string, { label: string; sizes: Array<[number, number]> }> = {
  "iphone-6.3": { label: "아이폰 6.3인치급", sizes: [[1206, 2622], [1179, 2556]] },
  "iphone-6.9": { label: "아이폰 6.9인치급", sizes: [[1320, 2868], [1290, 2796], [1260, 2736]] },
  "ipad-13": { label: "아이패드 13인치", sizes: [[2064, 2752], [2048, 2732]] },
};
const MAX_SHOTS = 10;

export interface StoreInfo {
  locale?: string;
  name: string;
  subtitle?: string;
  description: string;
  keywords: string;
  promotionalText?: string;
  /** 두 번째 버전부터 '새로운 기능' */
  whatsNew?: string;
  supportUrl: string;
  marketingUrl?: string | null;
  copyright?: string;
  categories: { primary: string; secondary?: string | null };
  ageRating: Record<string, unknown>;
  price: string;
  review: {
    contact: { firstName: string; lastName: string; email: string };
    demoAccountRequired: boolean;
    demoAccountName?: string | null;
    notes?: string;
  };
}

export interface LabelEntry {
  type: string;
  purposes: string[];
  linked: boolean;
  tracking: boolean;
  evidence?: string;
}

export interface PrivacyLabels {
  collected: LabelEntry[];
  notes?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
/** 초안의 자리표시자 ("…", "[상호]", "TODO") 가 남았는지 */
const PLACEHOLDER = /…|\[[^\]\n]{1,20}\]|\bTODO\b|__[A-Z_]+__/;

function checkText(problems: string[], field: string, v: unknown, o: { max: number; required?: boolean; min?: number }) {
  const s = str(v);
  if (s === undefined || !s.trim()) {
    if (o.required) problems.push(`\`${field}\` 이 비었어요`);
    else if (v !== undefined && v !== null && typeof v !== "string") problems.push(`\`${field}\` 는 글자여야 해요`);
    return;
  }
  const n = [...s].length;
  if (n > o.max) problems.push(`\`${field}\` 가 ${n}자예요 (최대 ${o.max}자)`);
  if (o.min && n < o.min) problems.push(`\`${field}\` 가 너무 짧아요 (${n}자)`);
  if (PLACEHOLDER.test(s)) problems.push(`\`${field}\` 에 자리표시자가 남았어요`);
}

function checkUrl(problems: string[], field: string, v: unknown, required: boolean) {
  const s = str(v);
  if (!s) {
    if (required) problems.push(`\`${field}\` 이 비었어요`);
    return;
  }
  try {
    if (new URL(s).protocol !== "https:") problems.push(`\`${field}\` 는 https 주소여야 해요`);
  } catch {
    problems.push(`\`${field}\` 가 주소 모양이 아니에요`);
  }
}

/** store/app-store.json 형식 검사. 문제 목록 (없으면 빈 배열) */
export function validateStoreInfo(raw: unknown): string[] {
  const p: string[] = [];
  if (!isObj(raw)) return ["JSON 객체가 아니에요"];
  if (raw.locale !== undefined && raw.locale !== "ko") p.push("`locale` 은 지금 `ko` 만 돼요");
  checkText(p, "name", raw.name, { max: 30, required: true });
  checkText(p, "subtitle", raw.subtitle, { max: 30 });
  checkText(p, "description", raw.description, { max: 4000, required: true, min: 10 });
  checkText(p, "keywords", raw.keywords, { max: 100, required: true });
  checkText(p, "promotionalText", raw.promotionalText, { max: 170 });
  checkText(p, "whatsNew", raw.whatsNew, { max: 4000 });
  checkText(p, "copyright", raw.copyright, { max: 200 });
  checkUrl(p, "supportUrl", raw.supportUrl, true);
  checkUrl(p, "marketingUrl", raw.marketingUrl, false);
  const cat = raw.categories;
  if (!isObj(cat)) p.push("`categories.primary` 가 없어요");
  else {
    const all: readonly string[] = CATEGORIES;
    if (!all.includes(String(cat.primary))) p.push(`\`categories.primary\` 는 ${CATEGORIES.length}개 중 하나여야 해요 (예: LIFESTYLE)`);
    if (cat.secondary != null && (!all.includes(String(cat.secondary)) || cat.secondary === cat.primary)) {
      p.push("`categories.secondary` 는 primary 와 다른 카테고리여야 해요");
    }
  }
  if (!isObj(raw.ageRating) || !Object.keys(raw.ageRating).length) p.push("`ageRating` (연령 등급 설문 답) 이 없어요");
  if (raw.price !== "FREE") p.push("`price` 는 지금 `FREE` 만 돼요");
  const r = raw.review;
  if (!isObj(r)) p.push("`review` (심사 정보) 가 없어요");
  else {
    const c = isObj(r.contact) ? r.contact : {};
    for (const k of ["firstName", "lastName", "email"]) if (!str(c[k])?.trim()) p.push(`\`review.contact.${k}\` 이 비었어요`);
    if (typeof r.demoAccountRequired !== "boolean") p.push("`review.demoAccountRequired` 는 true/false 여야 해요");
    if (r.demoAccountRequired === true && !str(r.demoAccountName)) p.push("데모 계정이 필요하면 `review.demoAccountName` 을 적어요");
    if (Object.keys(r).some((k) => /password|secret/i.test(k)) || Object.keys(c).some((k) => /password|phone/i.test(k))) {
      p.push("비밀번호·전화번호는 파일에 넣지 마세요 (반영할 때 따로 받아요)");
    }
    checkText(p, "review.notes", r.notes, { max: 4000 });
  }
  return p;
}

/** store/privacy-labels.json 형식 검사 */
export function validateLabels(raw: unknown): string[] {
  const p: string[] = [];
  if (!isObj(raw) || !Array.isArray(raw.collected)) return ["`collected` 배열이 없어요 (수집하지 않으면 빈 배열)"];
  const seen = new Set<string>();
  raw.collected.forEach((e: unknown, i) => {
    const at = `collected[${i}]`;
    if (!isObj(e)) return void p.push(`\`${at}\` 가 객체가 아니에요`);
    const type = String(e.type);
    if (!DATA_TYPES[type]) p.push(`\`${at}.type\` \`${type}\` 는 애플 데이터 유형이 아니에요`);
    if (seen.has(type)) p.push(`\`${type}\` 가 두 번 있어요`);
    seen.add(type);
    if (!Array.isArray(e.purposes) || !e.purposes.length) p.push(`\`${at}.purposes\` 가 비었어요`);
    else for (const u of e.purposes) if (!PURPOSES[String(u)]) p.push(`\`${at}.purposes\` 의 \`${String(u)}\` 는 애플 용도가 아니에요`);
    if (typeof e.linked !== "boolean") p.push(`\`${at}.linked\` 는 true/false 여야 해요`);
    if (typeof e.tracking !== "boolean") p.push(`\`${at}.tracking\` 는 true/false 여야 해요`);
  });
  return p;
}

/** PNG·JPEG 헤더에서 크기와 투명도(PNG 만). 다른 형식이면 undefined */
export function imageInfo(buf: Buffer): { width: number; height: number; alpha: boolean; format: "png" | "jpeg" } | undefined {
  if (buf.length > 26 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString("ascii", 12, 16) === "IHDR") {
    const colorType = buf[25];
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), alpha: colorType === 4 || colorType === 6, format: "png" };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return undefined;
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      // SOF0~SOF15 (DHT C4, JPG C8, DAC CC 제외)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), alpha: false, format: "jpeg" };
      }
      i += 2 + len;
    }
  }
  return undefined;
}

export interface ShotFolder {
  folder: string;
  ok: string[];
  bad: string[];
}

async function readShots(dir: string): Promise<ShotFolder[]> {
  const out: ShotFolder[] = [];
  for (const [folder, spec] of Object.entries(SHOT_SIZES)) {
    const names = (await readdir(join(dir, SHOTS_DIR, folder)).catch(() => [] as string[])).filter((n) => /\.(png|jpe?g)$/i.test(n)).sort();
    const f: ShotFolder = { folder, ok: [], bad: [] };
    for (const n of names) {
      const head = await readFile(join(dir, SHOTS_DIR, folder, n)).catch(() => Buffer.alloc(0));
      const info = imageInfo(head);
      const fits = info && spec.sizes.some(([w, h]) => (info.width === w && info.height === h) || (info.width === h && info.height === w));
      if (!info) f.bad.push(`${n} (PNG·JPEG 아님)`);
      else if (!fits) f.bad.push(`${n} (${info.width}×${info.height})`);
      else if (info.alpha) f.bad.push(`${n} (투명도 있음)`);
      else f.ok.push(n);
    }
    out.push(f);
  }
  return out;
}

export interface StoreItem {
  key: string;
  label: string;
  /** true 됨, false 빠짐·틀림, null 해당 없음 */
  ok: boolean | null;
  why: string;
}

export interface StoreCheck {
  /** mobile/app.json 이 있는 휴대폰 앱인지 */
  mobile: boolean;
  tablet: boolean;
  /** backend/ 가 있어 API 주소(약관·지원 페이지)가 있는 앱 */
  hasBackend: boolean;
  /** mobile/eas.json submit.production.ios.ascAppId */
  ascAppId?: string;
  /** mobile/app.json expo.version */
  appVersion?: string;
  items: StoreItem[];
  info?: StoreInfo;
  labels?: PrivacyLabels;
  shots: ShotFolder[];
}

async function readJson(path: string): Promise<{ found: boolean; value?: unknown; error?: string }> {
  const text = await readFile(path, "utf8").catch(() => undefined);
  if (text === undefined) return { found: false };
  try {
    return { found: true, value: JSON.parse(text) };
  } catch (err) {
    return { found: true, error: `JSON 이 깨졌어요 (${(err as Error).message.slice(0, 80)})` };
  }
}

const list = (xs: string[], n = 4) => (xs.length > n ? `${xs.slice(0, n).join(", ")} 외 ${xs.length - n}개` : xs.join(", "));

/** 클론한 앱 레포 폴더를 점검한다 */
export async function checkStore(dir: string): Promise<StoreCheck> {
  const appJson = await readJson(join(dir, "mobile/app.json"));
  const expo = isObj(appJson.value) && isObj(appJson.value.expo) ? appJson.value.expo : undefined;
  const ios = expo && isObj(expo.ios) ? expo.ios : {};
  const tablet = ios.supportsTablet === true;
  const encryption = isObj(ios.config) ? ios.config.usesNonExemptEncryption : undefined;
  const infoFile = await readJson(join(dir, STORE_FILE));
  const labelsFile = await readJson(join(dir, LABELS_FILE));
  const infoProblems = infoFile.error ? [infoFile.error] : infoFile.found ? validateStoreInfo(infoFile.value) : [];
  const labelProblems = labelsFile.error ? [labelsFile.error] : labelsFile.found ? validateLabels(labelsFile.value) : [];
  const shots = await readShots(dir);
  const folder = (k: string) => shots.find((s) => s.folder === k)!;
  const shotItem = (key: string, k: string, required: boolean | null): StoreItem => {
    const f = folder(k);
    const spec = SHOT_SIZES[k];
    const tooMany = f.ok.length > MAX_SHOTS;
    return {
      key,
      label: `${spec.label} 스크린샷 (\`${SHOTS_DIR}/${k}/\`)${required === false ? " — 선택" : ""}`,
      ok: required === null ? null : f.bad.length || tooMany ? false : f.ok.length ? true : required ? false : null,
      why: f.bad.length
        ? `크기가 맞지 않아요: ${list(f.bad)}. 허용 ${spec.sizes.map(([w, h]) => `${w}×${h}`).join(", ")}`
        : tooMany
          ? `최대 ${MAX_SHOTS}장이에요 (${f.ok.length}장)`
          : `1장 이상 필요해요 (${spec.sizes.map(([w, h]) => `${w}×${h}`).join(" 또는 ")}, 투명도 없이)`,
    };
  };
  const items: StoreItem[] = [
    {
      key: "store_info",
      label: `스토어 정보 (\`${STORE_FILE}\`)`,
      ok: infoFile.found && !infoProblems.length,
      why: infoFile.found ? list(infoProblems, 6) : "이름·부제·설명·키워드·카테고리·연령 등급·심사 정보가 없어요",
    },
    {
      key: "privacy_labels",
      label: `개인정보 라벨 답안 (\`${LABELS_FILE}\`)`,
      ok: labelsFile.found && !labelProblems.length,
      why: labelsFile.found ? list(labelProblems, 6) : "App Store Connect '앱 개인정보' 에 넣을 답안이 없어요",
    },
    shotItem("shots_iphone", "iphone-6.3", true),
    shotItem("shots_iphone_large", "iphone-6.9", false),
    shotItem("shots_ipad", "ipad-13", tablet ? true : null),
    {
      key: "export_compliance",
      label: "수출 규정 (`ios.config.usesNonExemptEncryption`)",
      ok: !expo ? null : encryption === false,
      why: "`mobile/app.json` 에 `\"config\": { \"usesNonExemptEncryption\": false }` 를 넣으면 빌드마다 암호화 질문이 안 떠요 (HTTPS 만 쓰면 false)",
    },
  ];
  const hasBackend = (await readdir(join(dir, "backend")).catch(() => [])).length > 0;
  const eas = await readJson(join(dir, "mobile/eas.json"));
  const submitIos = (eas.value as { submit?: { production?: { ios?: { ascAppId?: unknown } } } } | undefined)?.submit?.production?.ios;
  return {
    mobile: Boolean(expo),
    tablet,
    hasBackend,
    ascAppId: submitIos?.ascAppId ? String(submitIos.ascAppId) : undefined,
    appVersion: typeof expo?.version === "string" ? expo.version : undefined,
    items,
    info: infoFile.found && !infoProblems.length ? (infoFile.value as StoreInfo) : undefined,
    labels: labelsFile.found && !labelProblems.length ? (labelsFile.value as PrivacyLabels) : undefined,
    shots,
  };
}

const mark = (ok: boolean | null) => (ok === null ? "➖" : ok ? "✅" : "⚠️");
export const storeMissing = (c: StoreCheck) => c.items.filter((i) => i.ok === false);
/** 에이전트 초안으로 고칠 수 있는 항목 (스크린샷은 사람이 찍는다) */
export const draftable = (c: StoreCheck) => storeMissing(c).filter((i) => !i.key.startsWith("shots_"));

/** 점검표 글 (Slack mrkdwn) */
export function storeCheckText(c: StoreCheck): string {
  const missing = storeMissing(c);
  const lines = [
    "*App Store 제출 준비 점검* (앱 레포 main 의 `store/`)",
    ...c.items.map((i) => `${mark(i.ok)} ${i.label}${i.ok === false ? ` — ${i.why}` : ""}`),
  ];
  if (c.tablet) lines.push("ℹ️ `supportsTablet: true` 라서 아이패드 스크린샷도 필요해요. 아이패드를 일부러 지원하는 게 아니면 false 로 바꾸고 새 빌드를 내는 게 간단해요.");
  if (draftable(c).length) lines.push("[스토어 정보 초안 만들기] 를 누르면 에이전트가 코드·`legal.json` 을 읽고 새 스레드에서 초안 PR 을 만들어요. 문구는 PR 에서 고치면 돼요.");
  if (missing.some((i) => i.key.startsWith("shots_"))) lines.push("스크린샷은 사람이 찍어요. 지금은 위 폴더에 직접 넣는 PR 로 올려 주세요 (Slack 으로 받는 건 다음 단계).");
  if (!missing.length) lines.push("✅ 레포 쪽 준비는 끝났어요. [App Store Connect 에 반영] 으로 옮기고 빌드를 골라요 (심사 제출은 다음 단계).");
  return lines.join("\n");
}

/** 라벨 답안을 App Store Connect 화면 순서대로 (Slack mrkdwn) */
export function labelsText(l: PrivacyLabels): string {
  const head = "*개인정보 라벨 답안* — App Store Connect › 앱 › 앱 개인정보 › [시작하기] (애플 API 가 없어서 사람이 넣어요)";
  if (!l.collected.length) return [head, "1. '이 앱에서 데이터를 수집합니까?' → *아니요, 이 앱에서 데이터를 수집하지 않습니다* → [저장] → [게시]"].join("\n");
  const name = (t: string) => `${DATA_TYPES[t].ko} (${DATA_TYPES[t].en})`;
  const yn = (b: boolean) => (b ? "예" : "아니요");
  const tracking = l.collected.filter((e) => e.tracking);
  const lines = [
    head,
    "1. '이 앱에서 데이터를 수집합니까?' → *예, 이 앱에서 데이터를 수집합니다*",
    `2. 수집하는 데이터 유형 체크 (${l.collected.length}개): ${l.collected.map((e) => name(e.type)).join(", ")} → [저장]`,
    "3. 유형마다 [설정] 을 눌러 아래대로 답해요:",
    ...l.collected.map(
      (e) =>
        `   • *${name(e.type)}* — 용도: ${e.purposes.map((u) => PURPOSES[u].ko).join(", ")} · 사용자에게 연결: ${yn(e.linked)} · 추적: ${yn(e.tracking)}${e.evidence ? `\n      _근거: ${e.evidence}_` : ""}`,
    ),
    tracking.length ? `⚠️ 추적에 쓰는 데이터가 있어요 (${tracking.map((e) => DATA_TYPES[e.type].ko).join(", ")}). 앱에 ATT 권한 요청이 있어야 해요.` : "4. 추적하는 데이터 없음",
    "5. 다 넣으면 오른쪽 위 [게시]",
  ];
  if (l.notes) lines.push(`_메모: ${l.notes}_`);
  return lines.join("\n");
}

/** 에이전트에게 보내는 초안 요청 (고정 문장 + 빠진 항목) */
export function storeDraftRequest(c: StoreCheck, o: { apiUrl?: string }): string {
  const api = o.apiUrl ?? "<API 주소>";
  return [
    "App Store 심사 제출에 쓸 스토어 정보와 개인정보 라벨 답안 초안을 만들어줘. App Store Connect 에는 아무것도 하지 말고 레포 파일만.",
    "",
    "빠지거나 틀린 것 (파피 점검 결과):",
    ...draftable(c).map((i) => `- ${i.label}: ${i.why}`),
    "",
    "형식 기준: `docs/store.md` (없으면 SeongJinSong/pipeline 의 templates/app/docs/store.md 내용으로 이 레포에 먼저 만들어줘). 파일이 이미 있으면 틀린 곳만 고쳐.",
    `- \`${STORE_FILE}\`: SPEC.md·README·화면 코드를 읽고 한국어로. 이름 30자, 부제 30자, 키워드 100자(쉼표로, 앱 이름 반복 금지), 설명 4000자, 프로모션 문구 170자.`,
    `- 지원 URL 은 \`${api}/support\` (없으면 \`backend/src/legal.mjs\` 에 /support 페이지를 더해. 템플릿과 같은 모양), 개인정보처리방침 URL 은 파일에 쓰지 않는다 (\`${api}/privacy\` 를 파피가 넣음).`,
    "- 연령 등급(`ageRating`)은 앱 내용으로 답하고, 사용자끼리 글·사진을 주고받으면 `userGeneratedContent`·`messagingAndChat` 을 true 로.",
    "- 심사 정보: 연락처 이름·이메일은 `legal.json`. 애플 로그인으로 바로 들어갈 수 있으면 `demoAccountRequired: false` 와 영어 메모. 혼자서는 기능을 볼 수 없는 앱(둘이 연결해야 하는 앱 등)은 메모에 그 사정과 데모 계정 필요를 적고 계획 문서 '확인하지 못한 부분'에. 비밀번호·전화번호는 파일에 넣지 않는다.",
    `- \`${LABELS_FILE}\`: 코드에서 근거를 찾아 애플 데이터 유형·용도 id 로. 근거는 \`backend/migrations/*.sql\` 의 컬럼, 로그인으로 받는 값, \`mobile/package.json\` 의 SDK(분석·크래시·광고), 사진·글을 서버나 외부(Slack 등)로 보내는 코드, \`legal.json\` 의 수집 항목·처리 위탁. 항목마다 \`evidence\` 에 파일과 컬럼을 적어.`,
    "- 라벨과 `legal.json` 수집 항목이 서로 다르면 (한쪽에만 있는 항목) PR 본문과 계획 문서에 ⚠️ 로 적어. 방침과 라벨이 다르면 심사에서 거절될 수 있어.",
    "- 추적(tracking)은 다른 회사 앱·웹 데이터와 엮어 광고하거나 데이터 브로커에 줄 때만 true. 광고·분석 SDK 가 없으면 모두 false.",
    "- 스크린샷은 만들지 않는다 (사람이 찍음).",
    "- 위험도 🟡. 계획 문서에 라벨 표(유형·용도·연결·추적·근거)를 넣어줘.",
  ].join("\n");
}

/** 스토어 제출 준비 요청 ("스토어 제출 준비해줘", "앱스토어 심사 준비") */
export function isStoreSubmitRequest(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 40 || /(하지\s*마|말고|취소|어떻게|됐|되었|\?)/.test(t)) return false;
  return /(앱\s*)?스토어\s*(제출|심사)\s*준비/.test(t);
}

/** main 을 클론해 점검. 실패하면 undefined */
export async function checkStoreOnMain(deps: Deps, app: AppRecord): Promise<StoreCheck | undefined> {
  const dir = join(deps.config.WORKSPACE_DIR, app.slug, `store-check-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await deps.github.clone(app.repo, dir);
    return await checkStore(dir);
  } catch (err) {
    console.error(`[store-check] ${describeError(err)}`);
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 점검표를 스레드에 올린다. 라벨 답안이 있으면 화면 순서 안내도 */
export async function postStoreCheck(deps: Deps, app: AppRecord, threadTs: string, o: { quietIfNoMobile?: boolean } = {}): Promise<StoreCheck | undefined> {
  const say = (t: string, blocks?: unknown[]) => deps.notifier.post(app.slack_channel_id, t, { threadTs, blocks });
  const c = await checkStoreOnMain(deps, app);
  if (!c) {
    await say("App Store 제출 준비 점검을 하지 못했어요 (레포를 읽지 못함).");
    return undefined;
  }
  if (!c.mobile) {
    if (!o.quietIfNoMobile) await say("휴대폰 앱(`mobile/app.json`)이 없어서 App Store 제출 준비를 할 수 없어요. `@파피 휴대폰 앱 만들어줘` 로 시작해 주세요.");
    return c;
  }
  const text = storeCheckText(c);
  const sync = !syncBlocker(deps, c) && !storeMissing(c).some((i) => i.key === "shots_iphone");
  await say(sync ? text : `${text}${c.info ? `\n${syncHint(deps, c)}` : ""}`, storeCheckBlocks(app.id, text, { draft: draftable(c).length > 0, sync }));
  if (c.labels) await say(labelsText(c.labels));
  return c;
}

/** 반영 버튼이 없는 이유 한 줄 */
function syncHint(deps: Deps, c: StoreCheck): string {
  const why = syncBlocker(deps, c) ?? "필수 스크린샷(아이폰 6.3인치급)이 준비되면";
  return `ℹ️ [App Store Connect 에 반영] 버튼: ${why}`;
}

/** 말로 요청: "@파피 스토어 제출 준비해줘" */
export async function offerStoreSubmit(deps: Deps, app: AppRecord, threadTs: string): Promise<void> {
  await postStoreCheck(deps, app, threadTs);
}

export interface Clicked {
  ts: string;
  threadTs: string;
}

/** [스토어 정보 초안 만들기]: main 을 다시 점검하고, 고칠 게 있으면 새 메시지 스레드에서 보통 수정 요청 */
export async function startStoreDraft(deps: Deps, value: string, userId: string, at: Clicked): Promise<void> {
  const app = deps.store.getApp(Number(value));
  if (!app) throw new Error("이 앱을 찾지 못했어요.");
  const c = await checkStoreOnMain(deps, app);
  if (!c) throw new Error("레포를 읽지 못했어요. 잠시 뒤 다시 눌러 주세요.");
  const todo = draftable(c);
  if (!todo.length) {
    await deps.notifier.update(app.slack_channel_id, at.ts, "App Store 제출 준비 점검", settledNote(`${storeCheckText(c)}\n(다시 확인해 보니 초안으로 고칠 게 없어요)`));
    return;
  }
  const root = await deps.notifier.post(app.slack_channel_id, `🛍 <@${userId}> 님 요청으로 App Store 스토어 정보 초안을 만들어요: ${todo.map((i) => i.label).join(", ")}`);
  await deps.notifier.update(app.slack_channel_id, at.ts, "App Store 제출 준비 점검", settledNote(`${storeCheckText(c)}\n➡️ <@${userId}> 님이 초안 만들기를 시작했어요.`));
  const apiUrl = c.hasBackend ? appApiUrl(deps.config, app.slug) : undefined;
  await requestChange(deps, app, { threadTs: root, userId, request: storeDraftRequest(c, { apiUrl }) });
}

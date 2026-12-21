import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import {
  checkStore,
  imageInfo,
  isStoreSubmitRequest,
  labelsText,
  postStoreCheck,
  startStoreDraft,
  storeCheckText,
  storeDraftRequest,
  storeMissing,
  validateLabels,
  validateStoreInfo,
} from "../src/flows/store.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";
// @ts-expect-error 템플릿 .mjs 에는 타입이 없다
import { LEGAL_PATHS, renderLegal } from "../templates/ec2/backend/src/legal.mjs";

const INFO = {
  locale: "ko",
  name: "포그니",
  subtitle: "사진으로 묻는 뜨개 가이드",
  description: "스와치나 도안 사진을 올리면 포니가 게이지를 읽고 바늘을 바꿔야 하는지 알려 줘요.",
  keywords: "뜨개,게이지,도안,바늘,코바늘,대바늘",
  supportUrl: "https://api-pogni.example.kr/support",
  marketingUrl: null,
  categories: { primary: "LIFESTYLE", secondary: "PRODUCTIVITY" },
  ageRating: { violenceCartoonOrFantasy: "NONE", userGeneratedContent: false },
  price: "FREE",
  review: { contact: { firstName: "성진", lastName: "송", email: "hi@example.com" }, demoAccountRequired: false, notes: "Sign in with Apple works." },
};
const LABELS = {
  collected: [
    { type: "NAME", purposes: ["APP_FUNCTIONALITY"], linked: true, tracking: false, evidence: "users.nickname" },
    { type: "PHOTOS_OR_VIDEOS", purposes: ["APP_FUNCTIONALITY", "OTHER_PURPOSES"], linked: true, tracking: false },
    { type: "USER_ID", purposes: ["APP_FUNCTIONALITY"], linked: true, tracking: false },
  ],
};

/** 헤더만 있는 PNG (크기·색 형식만 읽으니 충분하다). colorType 2 = RGB, 6 = RGBA */
function png(w: number, h: number, colorType = 2): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8;
  b[25] = colorType;
  return b;
}

/** SOI + APP0 + SOF0 만 있는 JPEG */
function jpeg(w: number, h: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

async function repo(files: Record<string, string | Buffer | object>) {
  const dir = await mkdtemp(join(tmpdir(), "store-"));
  for (const [p, v] of Object.entries(files)) {
    await mkdir(join(dir, p, ".."), { recursive: true });
    await writeFile(join(dir, p), Buffer.isBuffer(v) || typeof v === "string" ? v : `${JSON.stringify(v, null, 2)}\n`);
  }
  return dir;
}

const appJson = (ios: object) => ({ expo: { name: "포그니", slug: "pogni", ios: { bundleIdentifier: "kr.pogni.app", ...ios } } });
const READY = {
  "mobile/app.json": appJson({ supportsTablet: false, config: { usesNonExemptEncryption: false } }),
  "backend/src/server.mjs": "// api",
  "store/app-store.json": INFO,
  "store/privacy-labels.json": LABELS,
  "store/screenshots/iphone-6.3/01.png": png(1206, 2622),
  "store/screenshots/iphone-6.3/02.jpg": jpeg(1179, 2556),
};

describe("스토어 제출 준비 요청", () => {
  it("짧은 요청만 알아듣는다", () => {
    for (const t of ["스토어 제출 준비해줘", "앱스토어 심사 준비 해줘", "앱 스토어 제출 준비"]) expect(isStoreSubmitRequest(t), t).toBe(true);
    for (const t of ["스토어 제출 준비 됐어?", "스토어 제출 준비 하지 마", "앱 출시 준비해줘", "스토어에 제출해줘"]) expect(isStoreSubmitRequest(t), t).toBe(false);
  });
});

describe("store/app-store.json 검사", () => {
  it("올바른 파일은 문제가 없다", () => {
    expect(validateStoreInfo(INFO)).toEqual([]);
  });

  it("길이·카테고리·URL·가격·자리표시자·비밀값을 잡는다", () => {
    const bad = {
      ...INFO,
      name: "가".repeat(31),
      keywords: "뜨개,…",
      supportUrl: "http://x.kr/support",
      categories: { primary: "KNITTING", secondary: "KNITTING" },
      price: "1000",
      review: { contact: { firstName: "성진", lastName: "", email: "hi@example.com", phone: "010" }, demoAccountRequired: true, demoAccountPassword: "pw" },
    };
    const p = validateStoreInfo(bad).join("\n");
    for (const s of ["`name` 가 31자", "`keywords` 에 자리표시자", "https 주소", "`categories.primary`", "`categories.secondary`", "`price`", "`review.contact.lastName`", "demoAccountName", "비밀번호·전화번호"]) expect(p).toContain(s);
    expect(validateStoreInfo([])).toEqual(["JSON 객체가 아니에요"]);
  });
});

describe("store/privacy-labels.json 검사", () => {
  it("애플 유형·용도 이름과 중복을 검사한다", () => {
    expect(validateLabels(LABELS)).toEqual([]);
    expect(validateLabels({ collected: [] })).toEqual([]);
    const p = validateLabels({ collected: [{ type: "NICKNAME", purposes: ["ADS"], linked: "yes", tracking: false }, { type: "NAME", purposes: [] }, { type: "NAME", purposes: ["ANALYTICS"], linked: true, tracking: true }] }).join("\n");
    for (const s of ["`NICKNAME` 는 애플 데이터 유형이 아니에요", "`ADS` 는 애플 용도가 아니에요", "linked", "purposes` 가 비었어요", "`NAME` 가 두 번"]) expect(p).toContain(s);
    expect(validateLabels({})[0]).toContain("collected");
  });

  it("라벨 답안을 App Store Connect 화면 순서로 보여 준다", () => {
    const t = labelsText(LABELS);
    expect(t).toContain("앱 개인정보");
    expect(t).toContain("예, 이 앱에서 데이터를 수집합니다");
    expect(t).toContain("수집하는 데이터 유형 체크 (3개): 이름 (Name), 사진 또는 비디오 (Photos or Videos), 사용자 ID (User ID)");
    expect(t).toContain("*사진 또는 비디오 (Photos or Videos)* — 용도: 앱 기능, 기타 목적 · 사용자에게 연결: 예 · 추적: 아니요");
    expect(t).toContain("근거: users.nickname");
    expect(t).toContain("추적하는 데이터 없음");
    expect(labelsText({ collected: [] })).toContain("수집하지 않습니다");
    const tracked = labelsText({ collected: [{ type: "ADVERTISING_DATA", purposes: ["THIRD_PARTY_ADVERTISING"], linked: false, tracking: true }] });
    expect(tracked).toContain("ATT");
  });
});

describe("스크린샷 크기 읽기", () => {
  it("PNG·JPEG 헤더에서 크기와 투명도를 읽는다", () => {
    expect(imageInfo(png(1206, 2622))).toEqual({ width: 1206, height: 2622, alpha: false, format: "png" });
    expect(imageInfo(png(10, 20, 6))?.alpha).toBe(true);
    expect(imageInfo(jpeg(1320, 2868))).toEqual({ width: 1320, height: 2868, alpha: false, format: "jpeg" });
    expect(imageInfo(Buffer.from("GIF89a....................."))).toBeUndefined();
  });
});

describe("App Store 제출 준비 점검", () => {
  it("아무것도 없는 휴대폰 앱: 스토어 정보·라벨·6.3인치 스크린샷·수출 규정이 빠졌다", async () => {
    const c = await checkStore(await repo({ "mobile/app.json": appJson({}) }));
    expect(c.mobile).toBe(true);
    expect(storeMissing(c).map((i) => i.key)).toEqual(["store_info", "privacy_labels", "shots_iphone", "export_compliance"]);
    const by = Object.fromEntries(c.items.map((i) => [i.key, i.ok]));
    expect(by).toMatchObject({ shots_iphone_large: null, shots_ipad: null });
    const text = storeCheckText(c);
    expect(text).toContain("⚠️ 스토어 정보");
    expect(text).toContain("[스토어 정보 초안 만들기]");
    expect(text).toContain("1206×2622");
  });

  it("다 갖춘 앱은 빠진 게 없고 정보·라벨을 돌려준다", async () => {
    const c = await checkStore(await repo(READY));
    expect(storeMissing(c)).toEqual([]);
    expect(c.info?.name).toBe("포그니");
    expect(c.labels?.collected).toHaveLength(3);
    expect(c.hasBackend).toBe(true);
    expect(storeCheckText(c)).toContain("레포 쪽 준비는 끝났어요");
  });

  it("아이패드 지원 앱은 13인치가 필수, 크기·투명도가 틀린 사진과 깨진 JSON 을 알린다", async () => {
    const c = await checkStore(
      await repo({
        ...READY,
        "mobile/app.json": appJson({ supportsTablet: true, config: { usesNonExemptEncryption: false } }),
        "store/privacy-labels.json": "{ broken",
        "store/screenshots/iphone-6.3/03.png": png(1080, 1920),
        "store/screenshots/iphone-6.9/01.png": png(1320, 2868, 6),
      }),
    );
    const miss = Object.fromEntries(storeMissing(c).map((i) => [i.key, i.why]));
    expect(Object.keys(miss)).toEqual(["privacy_labels", "shots_iphone", "shots_iphone_large", "shots_ipad"]);
    expect(miss.privacy_labels).toContain("JSON 이 깨졌어요");
    expect(miss.shots_iphone).toContain("03.png (1080×1920)");
    expect(miss.shots_iphone_large).toContain("투명도");
    expect(storeCheckText(c)).toContain("supportsTablet: true");
    expect(c.labels).toBeUndefined();
  });

  it("초안 요청문: 빠진 파일·형식 문서·지원 URL·라벨 근거를 적고 스크린샷은 만들지 않게 한다", async () => {
    const c = await checkStore(await repo({ "mobile/app.json": appJson({}) }));
    const r = storeDraftRequest(c, { apiUrl: "https://api-pogni.example.kr" });
    expect(r).toContain("App Store Connect 에는 아무것도 하지 말고");
    expect(r).toContain("docs/store.md");
    expect(r).toContain("https://api-pogni.example.kr/support");
    expect(r).toContain("backend/migrations");
    expect(r).toContain("legal.json");
    expect(r).toContain("스크린샷은 만들지 않는다");
    expect(r).toContain("수출 규정");
    expect(r).not.toContain("6.3인치급 스크린샷 (");
  });
});

function fake(files: Record<string, string | Buffer | object>) {
  const posts: Array<{ text: string; threadTs?: string; blocks?: unknown[] }> = [];
  const updates: string[] = [];
  const notifier = {
    async post(_c: string, t: string, x: { threadTs?: string; blocks?: unknown[] } = {}) { posts.push({ text: t, ...x }); return `p${posts.length}`; },
    async update(_c: string, ts: string, t: string, blocks?: unknown[]) { updates.push(`${ts} ${t} ${JSON.stringify(blocks)}`); },
  } as unknown as Notifier;
  const github = {
    async clone(_r: string, dir: string) {
      for (const [p, v] of Object.entries(files)) {
        await mkdir(join(dir, p, ".."), { recursive: true });
        await writeFile(join(dir, p), Buffer.isBuffer(v) || typeof v === "string" ? v : JSON.stringify(v));
      }
    },
  };
  const store = new Store(":memory:");
  const made = store.createApp({ slug: "pogni", name: "포그니", idea: "i", repo: "me/pogni", created_by: "U1", connected: true });
  store.updateApp(made.id, { slack_channel_id: "C1", status: "ready" });
  const deps = { store, notifier, github, config: { WORKSPACE_DIR: tmpdir(), APPS_DOMAIN: "example.kr" }, queue: new SerialQueue() } as unknown as Deps;
  return { deps, app: store.getApp(made.id)!, posts, updates };
}

describe("Slack 흐름", () => {
  it("빠진 게 있으면 점검표와 [스토어 정보 초안 만들기], App Store Connect 는 건드리지 않는다", async () => {
    const t = fake({ "mobile/app.json": appJson({}) });
    await postStoreCheck(t.deps, t.app, "T1");
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0].threadTs).toBe("T1");
    expect(JSON.stringify(t.posts[0].blocks)).toContain(`"action_id":"store_draft_run","text":{"type":"plain_text","text":"스토어 정보 초안 만들기"},"value":"${t.app.id}"`);
  });

  it("다 갖췄으면 버튼 없이 점검표, 이어서 라벨 답안 안내", async () => {
    const t = fake(READY);
    await postStoreCheck(t.deps, t.app, "T1");
    expect(t.posts).toHaveLength(2);
    expect(JSON.stringify(t.posts[0].blocks)).not.toContain("store_draft_run");
    expect(t.posts[1].text).toContain("개인정보 라벨 답안");
  });

  it("스크린샷만 빠졌으면 초안 버튼은 없다 (사람이 찍는다)", async () => {
    const { ["store/screenshots/iphone-6.3/01.png"]: _a, ["store/screenshots/iphone-6.3/02.jpg"]: _b, ...rest } = READY;
    const t = fake(rest);
    await postStoreCheck(t.deps, t.app, "T1");
    expect(t.posts[0].text).toContain("스크린샷은 사람이 찍어요");
    expect(JSON.stringify(t.posts[0].blocks)).not.toContain("store_draft_run");
  });

  it("휴대폰 앱이 없으면 알리고, 출시 준비에서 부를 때는 조용히", async () => {
    const t = fake({ "web/package.json": {} });
    await postStoreCheck(t.deps, t.app, "T1");
    expect(t.posts[0].text).toContain("mobile/app.json");
    const q = fake({ "web/package.json": {} });
    await postStoreCheck(q.deps, q.app, "T1", { quietIfNoMobile: true });
    expect(q.posts).toEqual([]);
  });

  it("[스토어 정보 초안 만들기] 를 다시 확인해 고칠 게 없으면 카드만 정리한다", async () => {
    const t = fake(READY);
    await startStoreDraft(t.deps, String(t.app.id), "U1", { ts: "card", threadTs: "T1" });
    expect(t.posts).toEqual([]);
    expect(t.updates[0]).toContain("초안으로 고칠 게 없어요");
    await expect(startStoreDraft(t.deps, "999", "U1", { ts: "card", threadTs: "T1" })).rejects.toThrow("찾지 못했어요");
  });
});

describe("템플릿 /support 페이지", () => {
  it("문의 이메일과 약관 링크를 보여 주고 HTML 을 이스케이프한다", () => {
    expect(LEGAL_PATHS).toContain("/support");
    const html = renderLegal("/support", { appName: "<앱>", company: "TSJ", owner: "송성진", email: "hi@example.com", effectiveDate: "2026-12-21", deletion: { inApp: "더보기 › 회원 탈퇴" } });
    expect(html).toContain("고객 지원");
    expect(html).toContain("mailto:hi@example.com");
    expect(html).toContain('href="/account-deletion"');
    expect(html).toContain("&lt;앱&gt;");
    expect(html).not.toContain("<앱>");
  });
});

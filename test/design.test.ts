import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { asksForToon, GUIDE, handleDesignMessage, mergeFiles } from "../src/flows/design.js";
import { detailCopyText, detailHtml, detailPrompt, type DetailPage, normalizePage } from "../src/design/detailpage.js";
import { parseCallName } from "../src/slack/app.js";
import { Store } from "../src/store.js";

const page: DetailPage = {
  product_name: "구천동벌꿀",
  theme: "honey",
  questions: ["용량을 알려 주세요"],
  sections: [
    { kind: "hero", eyebrow: "", headline: "왜 구천동벌꿀\n일까요?", subcopy: "고지대 청정지역", items: [], photo: 1, photo_hint: "" },
    { kind: "points", eyebrow: "원칙", headline: "<script>alert(1)</script>", subcopy: "", items: ["무농약 [확인 필요: 인증]"], photo: 0, photo_hint: "" },
    { kind: "process", eyebrow: "", headline: "소분 과정", subcopy: "", items: ["검사", "여과"], photo: 0, photo_hint: "소분 장면" },
  ],
};

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

describe("상세페이지 HTML", () => {
  it("모델 글은 이스케이프하고 바깥 주소를 쓰지 않는다", () => {
    const html = detailHtml(page, [{ mimetype: "image/png", data: PNG }]);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(html).toContain("<mark>[확인 필요: 인증]</mark>");
    expect(html).toContain("📷 사진 자리");
    expect(html).toContain("width:860px");
  });

  it("사진 번호가 범위 밖이거나 겹치면 0", () => {
    const p = normalizePage(
      { ...page, sections: [...page.sections.map((s) => ({ ...s, photo: 1 })), { ...page.sections[0], photo: 9 }] },
      2,
    );
    expect(p.sections.map((s) => s.photo)).toEqual([1, 0, 0, 0]);
  });

  it("복붙용 문구는 섹션 순서대로, 확인할 것 포함", () => {
    const t = detailCopyText(page, 2);
    expect(t).toContain("v2");
    expect(t.indexOf("1. 첫 화면")).toBeLessThan(t.indexOf("2. 핵심 장점"));
    expect(t).toContain("[제목] 왜 구천동벌꿀 / 일까요?");
    expect(t).toContain("  2) 여과");
    expect(t).toContain("[사진 자리] 소분 장면");
    expect(t).toContain("- 용량을 알려 주세요");
  });

  it("프롬프트: 사진이 없으면 photo 0 안내", () => {
    expect(detailPrompt({ story: "꿀", photoCount: 0 })).toContain("photo 는 모두 0");
    expect(detailPrompt({ story: "꿀", photoCount: 2 })).toContain("번호 1~2");
  });
});

describe("디피 부르기", () => {
  it("디피야 / @디피 로 시작하면 요청", () => {
    expect(parseCallName("디피야 꿀 상세페이지", ["디피"])).toBe("꿀 상세페이지");
    expect(parseCallName("@디피 안녕", ["디피"])).toBe("안녕");
    expect(parseCallName("디피는 누구야", ["디피"])).toBeNull();
  });
  it("벌꿀툰 요청은 아직", () => {
    expect(asksForToon("벌꿀툰 만들어줘")).toBe(true);
    expect(asksForToon("상세페이지에 웹툰 느낌으로")).toBe(false);
  });
  it("사진은 중복 없이 최대 8장", () => {
    const f = (i: number) => ({ id: `F${i}`, mimetype: "image/png", url_private: `https://files.slack.com/${i}` });
    const first = mergeFiles([], [f(1), f(2)]);
    expect(first.files).toHaveLength(2);
    const again = mergeFiles(first.files, [f(2), f(3)]);
    expect(again.files.map((x) => x.id)).toEqual(["F1", "F2", "F3"]);
    const many = mergeFiles([], Array.from({ length: 5 }, (_, i) => f(i)));
    const over = mergeFiles(many.files, Array.from({ length: 5 }, (_, i) => f(i + 10)));
    expect(over.files).toHaveLength(8);
    expect(over.dropped).toBe(2);
  });
});

function setup(opts: { render?: boolean } = {}) {
  const store = new Store(":memory:");
  const posts: Array<{ text: string; threadTs?: string }> = [];
  const updates: string[] = [];
  const uploads: Array<{ names: string[]; comment?: string }> = [];
  const prompts: Array<{ system: string; prompt: string; images: number }> = [];
  let n = 0;
  const notifier: Notifier = {
    async post(_c, text, o = {}) {
      posts.push({ text, threadTs: o.threadTs });
      return `ts-${++n}`;
    },
    async update(_c, _ts, text) {
      updates.push(text);
    },
    async createChannel() {
      return "";
    },
    async invite() {},
    async archiveChannel() {},
    async download() {
      return PNG;
    },
    async upload(_c, _t, files, comment) {
      uploads.push({ names: files.map((f) => f.name), comment });
    },
  };
  let reply = 0;
  const claude = {
    async generate(_s: unknown, system: string, prompt: string, images: unknown[]) {
      prompts.push({ system, prompt, images: images.length });
      reply++;
      const p = reply === 1 ? page : { ...page, sections: page.sections.slice(0, 2) };
      return { reply: `답 ${reply}`, page: p };
    },
  };
  const deps = {
    store,
    claude,
    designerNotifier: notifier,
    renderHtml: opts.render === false ? undefined : async () => ({ data: Buffer.from("jpg"), height: 3000 }),
  } as unknown as Deps;
  return { store, deps, posts, updates, uploads, prompts };
}

describe("디피 흐름", () => {
  it("빈 멘션 → 사용법", async () => {
    const t = setup();
    await handleDesignMessage(t.deps, { channel: "C", threadTs: "1.0", userId: "U", text: "" });
    expect(t.posts[0].text).toBe(GUIDE);
    expect(t.store.getDesignByThread("C", "1.0")).toBeUndefined();
  });

  it("스토리 → 초안 이미지 + 문구 업로드, 같은 스레드 답글 → v2", async () => {
    const t = setup();
    const files = [{ id: "F1", mimetype: "image/png", url_private: "https://files.slack.com/a.png", name: "a.png" }];
    await handleDesignMessage(t.deps, { channel: "C", threadTs: "1.0", userId: "U", text: "무주 구천동 아빠 꿀", files });
    expect(t.prompts[0].images).toBe(1);
    expect(t.prompts[0].prompt).toContain("무주 구천동 아빠 꿀");
    expect(t.uploads[0].names).toEqual(["detail-v1.jpg", "detail-v1-copy.txt"]);
    expect(t.updates[0]).toContain("답 1");
    expect(t.updates[0]).toContain("용량을 알려 주세요");
    const d = t.store.getDesignByThread("C", "1.0")!;
    expect(d.version).toBe(1);

    await handleDesignMessage(t.deps, { channel: "C", threadTs: "1.0", userId: "U", text: "과정 섹션 빼줘" });
    expect(t.prompts[1].system).toContain("다듬는 중");
    expect(t.prompts[1].prompt).toContain("과정 섹션 빼줘");
    expect(t.prompts[1].prompt).toContain("지금 상세페이지(JSON)");
    expect(t.prompts[1].images).toBe(1); // 처음 붙인 사진을 다시 받아 넘긴다
    expect(t.uploads[1].names[0]).toBe("detail-v2.jpg");
    const d2 = t.store.getDesignByThread("C", "1.0")!;
    expect(d2.version).toBe(2);
    expect(JSON.parse(d2.history_json)).toHaveLength(3);
  });

  it("그리기가 없으면 문구만", async () => {
    const t = setup({ render: false });
    await handleDesignMessage(t.deps, { channel: "C", threadTs: "2.0", userId: "U", text: "꿀 이야기" });
    expect(t.uploads[0].names).toEqual(["detail-v1-copy.txt"]);
  });

  it("벌꿀툰 요청은 다음 단계라고 답한다", async () => {
    const t = setup();
    await handleDesignMessage(t.deps, { channel: "C", threadTs: "3.0", userId: "U", text: "벌꿀툰 그려줘" });
    expect(t.posts[0].text).toContain("다음 단계");
    expect(t.prompts).toHaveLength(0);
  });
});

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Deps, Notifier } from "../src/flows/context.js";
import { draftHistory, reviseDraft, startDraft } from "../src/flows/draft.js";
import { imagesPrompt } from "../src/flows/change.js";
import { SlackReader, slackTools } from "../src/integrations/agenttools.js";
import { AppSpecSchema, structuredCliArgs, type AppSpec } from "../src/integrations/claude.js";
import { fetchImages, imageUrl, sniffImage, type ImageData } from "../src/integrations/slackimages.js";
import type { ToolContent } from "../src/integrations/toolserver.js";
import { Store } from "../src/store.js";
import { SerialQueue } from "../src/util/serial.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);

describe("Slack 이미지 받기", () => {
  it("바이트로 형식을 확인한다 (mimetype 은 믿지 않음)", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPG)).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("<html>login</html>"))).toBeUndefined();
  });

  it("HEIC·큰 원본은 Slack 썸네일을 받는다", () => {
    const f = { url_private: "https://files.slack.com/o.png", thumb_1024: "https://files.slack.com/t.jpg" };
    expect(imageUrl({ ...f, mimetype: "image/png", size: 100_000 })).toBe(f.url_private);
    expect(imageUrl({ ...f, mimetype: "image/png", size: 9_000_000 })).toBe(f.thumb_1024);
    expect(imageUrl({ ...f, mimetype: "image/heic", size: 100_000 })).toBe(f.thumb_1024);
  });

  it("이미지가 아닌 파일은 건너뛰고, 못 읽은 장은 이유를 모은다", async () => {
    const files = [
      { name: "a.png", mimetype: "image/png", url_private: "https://files.slack.com/a" },
      { name: "doc.pdf", mimetype: "application/pdf", url_private: "https://files.slack.com/d" },
      { name: "b.png", mimetype: "image/png", url_private: "https://files.slack.com/b" },
    ];
    const { images, failed } = await fetchImages(files, async (url) => (url.endsWith("/a") ? PNG : Buffer.from("<html>")));
    expect(images.map((i) => i.name)).toEqual(["a.png"]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain("b.png");
  });
});

describe("PRD 대화의 이미지", () => {
  it("CLI 에는 이미지 폴더만 읽는 Read 를 열고 파일 경로를 알려 준다", () => {
    const args = structuredCliArgs("m", AppSpecSchema, "sys", "프롬프트", { dir: "/tmp/pipeline-img-x", paths: ["/tmp/pipeline-img-x/1.png"] });
    expect(args[args.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch,Read");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("WebSearch,WebFetch,Read(//tmp/pipeline-img-x/**)");
    expect(args[args.indexOf("--add-dir") + 1]).toBe("/tmp/pipeline-img-x");
    expect(args[1]).toContain("/tmp/pipeline-img-x/1.png");
    // 이미지가 없으면 전과 같다
    const plain = structuredCliArgs("m", AppSpecSchema, "sys", "프롬프트");
    expect(plain[plain.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(plain).not.toContain("--add-dir");
  });

  it("스레드 답에 붙인 스크린샷을 받아 Claude 에 넘기고, 기록에는 표시만 남긴다", async () => {
    const store = new Store(await mkdtemp(join(tmpdir(), "img-")));
    const posts: string[] = [];
    const notifier: Notifier = {
      async post(_c, text) {
        posts.push(text);
        return `ts-${posts.length}`;
      },
      async update(_c, _ts, text) {
        posts.push(text);
      },
      async createChannel() {
        return "C";
      },
      async invite() {},
      async archiveChannel() {},
      async download() {
        return PNG;
      },
    };
    const spec = { name: "x", slug: "x" } as AppSpec;
    const got: ImageData[][] = [];
    const claude = {
      async ideaToSpec(_idea: string, images: ImageData[] = []) {
        got.push(images);
        return { ...spec, core_features: [], open_questions: [], advice: { verdict: "build", summary: "", alternatives: [], hard_parts: [] }, pages: [], data_model: [], platform: "web", needs_backend: false, one_liner: "", target_users: "" } as AppSpec;
      },
      async reviseSpec(_i: string, s: AppSpec, _h: unknown, _m: string, images: ImageData[] = []) {
        got.push(images);
        return { reply: "봤어요", spec: s };
      },
    };
    const deps = { store, notifier, claude, queue: new SerialQueue() } as unknown as Deps;
    const file = { id: "F1", name: "shot.png", mimetype: "image/png", url_private: "https://files.slack.com/shot.png" };
    const d = await startDraft(deps, { idea: "이런 화면", userId: "U1", channel: "C1", rootTs: "1.0", files: [file] });
    await reviseDraft(deps, d.id, { userId: "U1", message: "", files: [file] });
    expect(got.map((g) => g.length)).toEqual([1, 1]);
    expect(got[0][0].mimetype).toBe("image/png");
    expect(posts[0]).toContain("이미지 1장");
    expect(draftHistory(store.getDraft(d.id)!)[0].text).toBe("(글 없이 이미지만 보냄)\n(이미지 1장 첨부)");
  });
});

describe("코드 수정·리비의 이미지", () => {
  it("요청에 붙은 이미지 file_id 를 프롬프트에 알려 준다", () => {
    const p = imagesPrompt([
      { id: "F1", name: "bug.png", mimetype: "image/png", url_private: "https://files.slack.com/x" },
      { id: "F2", name: "a.pdf", mimetype: "application/pdf" },
    ]);
    expect(p).toContain("slack_read_image");
    expect(p).toContain("bug.png (file_id=F1)");
    expect(p).not.toContain("F2");
    expect(imagesPrompt([])).toBe("");
  });

  it("slack_read_image 는 Slack 파일을 받아 MCP 이미지로 돌려주고, 스레드 읽기는 file_id 를 보여 준다", async () => {
    const asked: string[] = [];
    const file = { id: "F1", name: "bug.png", mimetype: "image/png", size: 100, url_private: "https://files.slack.com/bug.png" };
    const slack = {
      users: { info: async () => ({ user: { name: "u" } }) },
      conversations: { replies: async () => ({ messages: [{ ts: "1.0", user: "U1", text: "이거 깨져요", files: [file] }] }) },
      files: { info: async ({ file: id }: { file: string }) => (asked.push(id), { file }) },
    };
    const tools = slackTools(new SlackReader(slack as never, async () => PNG));
    const scope = { repo: "me/app", channel: "C1", threadTs: "1.0" };
    const thread = (await tools.find((t) => t.name === "slack_read_thread")!.handler({}, scope)) as string;
    expect(thread).toContain("slack_read_image file_id=F1");
    const out = (await tools.find((t) => t.name === "slack_read_image")!.handler({ file_id: "F1" }, scope)) as ToolContent[];
    expect(asked).toEqual(["F1"]);
    expect(out[1]).toEqual({ type: "image", data: PNG.toString("base64"), mimeType: "image/png" });
    await expect(tools.find((t) => t.name === "slack_read_image")!.handler({ file_id: "../x" }, scope)).rejects.toThrow("file_id");
  });
});

import {
  DETAIL_WIDTH,
  type DesignTurn,
  type DetailPage,
  DetailPageReplySchema,
  detailCopyText,
  detailHtml,
  detailPrompt,
  detailSystem,
  MAX_PHOTOS,
  normalizePage,
} from "../design/detailpage.js";
import { fetchImages, imageFiles, type SlackFileLike } from "../integrations/slackimages.js";
import type { DesignRecord } from "../store.js";
import type { Deps } from "./context.js";

/**
 * 디피 ① 스마트스토어 상세페이지 (docs/plans/0013-dipi-detail-page.md)
 * `@디피 스토리…` (+ 제품 사진) → 스레드에 860px 초안 이미지 + 복붙용 문구. 같은 스레드 답글로 고친다.
 */

export interface DesignMessage {
  channel: string;
  /** 디피 스레드 (처음이면 그 메시지 ts) */
  threadTs: string;
  userId: string;
  text: string;
  files?: SlackFileLike[];
}

/** 아직 없는 기능(②벌꿀툰)을 부르는지 */
export function asksForToon(text: string): boolean {
  return /벌꿀툰|웹툰|만화|콘티/.test(text) && !/상세\s*페이지/.test(text);
}

export const GUIDE = [
  "안녕하세요, 디피예요 🎨 제품 이야기를 들려주시면 스마트스토어 상세페이지 초안을 만들어 드려요.",
  "• `@디피` 다음에 스토리를 적어 주세요 (어디서, 누가, 어떻게 만드는지, 자랑하고 싶은 점). 제품 사진을 같이 붙이면 어울리는 자리에 넣어요.",
  "• 결과: 860px 초안 이미지 + 미리캔버스에 옮겨 붙일 문구 파일",
  "• 같은 스레드에 답글로 \"첫 화면 문구 더 짧게\"처럼 말하면 고쳐서 새 버전을 올려요.",
].join("\n");

const keepFile = (f: SlackFileLike): SlackFileLike => ({
  id: f.id,
  name: f.name,
  title: f.title,
  mimetype: f.mimetype,
  size: f.size,
  url_private: f.url_private,
  thumb_1024: f.thumb_1024,
  thumb_720: f.thumb_720,
  thumb_480: f.thumb_480,
});

/** 스레드 사진 목록에 새 사진을 더한다 (같은 파일은 한 번, 최대 MAX_PHOTOS) */
export function mergeFiles(prev: SlackFileLike[], added: SlackFileLike[]): { files: SlackFileLike[]; dropped: number } {
  const all = [...prev];
  let dropped = 0;
  for (const f of imageFiles(added)) {
    if (f.id && all.some((p) => p.id === f.id)) continue;
    if (all.length >= MAX_PHOTOS) {
      dropped++;
      continue;
    }
    all.push(keepFile(f));
  }
  return { files: all, dropped };
}

export async function handleDesignMessage(deps: Deps, msg: DesignMessage): Promise<void> {
  const notifier = deps.designerNotifier;
  if (!notifier) return;
  const say = (text: string) => notifier.post(msg.channel, text, { threadTs: msg.threadTs });
  const existing = deps.store.getDesignByThread(msg.channel, msg.threadTs);
  const text = msg.text.trim();
  const newImages = imageFiles(msg.files);

  if (!existing) {
    if (!text && !newImages.length) {
      await say(GUIDE);
      return;
    }
    if (asksForToon(text)) {
      await say(
        "벌꿀툰은 다음 단계에서 만들 예정이에요 (콘티 + Notability 에서 위에 그릴 컷별 PDF). 지금은 상세페이지를 만들 수 있어요. 제품 이야기를 들려주시면 시작할게요.",
      );
      return;
    }
    if (!text) {
      await say("사진은 잘 받았어요. 제품 이야기도 같이 적어 주세요 (어디서, 누가, 어떻게 만드는지).");
      return;
    }
  }

  const design = existing ?? deps.store.createDesign({ channel_id: msg.channel, thread_ts: msg.threadTs, story: text, created_by: msg.userId });
  // 첫 초안을 못 만든 스레드에 다시 쓴 글은 스토리에 더한다
  if (existing && existing.version === 0 && text && !existing.story.includes(text)) {
    design.story = `${existing.story}\n${text}`;
    deps.store.updateDesign(design.id, { story: design.story });
  }
  const { files, dropped } = mergeFiles(JSON.parse(design.files_json) as SlackFileLike[], msg.files ?? []);
  const prevPage = parsePage(design);
  const history = JSON.parse(design.history_json) as DesignTurn[];
  const revising = Boolean(prevPage);

  const statusTs = await say(revising ? "✏️ 고치는 중이에요…" : "🎨 상세페이지 구성과 문구를 만드는 중이에요… (1~3분)");
  const update = (t: string) => notifier.update(msg.channel, statusTs, t);
  try {
    const { images, failed } = await fetchImages(files, notifier.download?.bind(notifier));
    const out = await deps.claude.generate(
      DetailPageReplySchema,
      detailSystem(revising),
      detailPrompt({
        story: design.story,
        photoCount: images.length,
        page: prevPage,
        history,
        message: revising ? text || "새로 붙인 사진을 어울리는 섹션에 넣어줘" : undefined,
      }),
      images,
    );
    const page = normalizePage(out.page, images.length);
    const changed = !prevPage || JSON.stringify(prevPage) !== JSON.stringify(page);
    const version = changed ? design.version + 1 : design.version;
    const nextHistory: DesignTurn[] = revising
      ? [...history, { role: "user" as const, text: text || "(사진 추가)" }, { role: "assistant" as const, text: out.reply }]
      : [{ role: "assistant" as const, text: out.reply }];
    deps.store.updateDesign(design.id, {
      page_json: JSON.stringify(page),
      history_json: JSON.stringify(nextHistory.slice(-20)),
      files_json: JSON.stringify(files),
      version,
    });

    const notes = [
      ...(failed.length ? [`⚠️ 못 읽은 사진: ${failed.join(" / ")}`] : []),
      ...(dropped ? [`⚠️ 사진은 스레드당 ${MAX_PHOTOS}장까지라 ${dropped}장은 넣지 않았어요.`] : []),
    ];
    const questions = page.questions.length ? `\n\n*확인해 주세요*\n${page.questions.map((q) => `• ${q}`).join("\n")}` : "";
    await update(`${out.reply}${questions}${notes.length ? `\n\n${notes.join("\n")}` : ""}`);
    if (!changed) return;

    const slug = `detail-v${version}`;
    const copy = { name: `${slug}-copy.txt`, data: Buffer.from(detailCopyText(page, version), "utf8"), title: `상세페이지 문구 v${version}` };
    const uploads: Array<{ name: string; data: Buffer; title: string }> = [];
    let cut = "";
    if (deps.renderHtml) {
      try {
        const r = await deps.renderHtml(detailHtml(page, images), { width: DETAIL_WIDTH });
        uploads.push({ name: `${slug}.jpg`, data: r.data, title: `${page.product_name} 상세페이지 초안 v${version}` });
        if (r.height > 20_000) cut = " (너무 길어 아래쪽은 잘렸어요. 섹션을 줄여 달라고 해 주세요)";
      } catch (err) {
        notes.push(`⚠️ 초안 이미지를 만들지 못했어요: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
      }
    }
    uploads.push(copy);
    if (notifier.upload) {
      await notifier.upload(
        msg.channel,
        msg.threadTs,
        uploads,
        `📄 v${version} · ${DETAIL_WIDTH}px 초안${cut}과 미리캔버스에 붙일 문구예요.${notes.length ? `\n${notes.join("\n")}` : ""}`,
      );
    } else {
      await say(`📄 v${version} 문구\n\`\`\`${detailCopyText(page, version).slice(0, 3500)}\`\`\``);
    }
  } catch (err) {
    await update(`❌ 상세페이지를 만들지 못했어요: ${String(err instanceof Error ? err.message : err).slice(0, 300)}`);
    throw err;
  }
}

function parsePage(d: DesignRecord): DetailPage | undefined {
  const v = JSON.parse(d.page_json) as Partial<DetailPage>;
  return Array.isArray(v.sections) ? (v as DetailPage) : undefined;
}

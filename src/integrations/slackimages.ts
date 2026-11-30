/**
 * Slack 에 붙인 이미지(스크린샷)를 Claude·Codex 가 볼 수 있게 받아 오는 공용 코드.
 * - PRD 대화: 봇이 받아서 Claude 에 같이 넘긴다 (claude.ts)
 * - 코드 수정·리비: 읽기 도구 `slack_read_image` 로 에이전트가 직접 연다 (agenttools.ts)
 * 받는 건 봇 토큰 + files:read (이미 있는 권한). 새 Slack 권한은 없다.
 */

/** Slack 이벤트·API 의 파일 객체 중 쓰는 부분 */
export interface SlackFileLike {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
  url_private?: string;
  thumb_1024?: string;
  thumb_720?: string;
  thumb_480?: string;
}

export interface ImageData {
  data: Buffer;
  /** 실제 바이트로 확인한 형식 */
  mimetype: ImageMime;
  name: string;
}

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** Claude 가 읽는 형식 */
const READABLE: string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** Claude 이미지 한 장 한도(5MB, base64 전)보다 넉넉히 작게. 넘으면 Slack 썸네일을 쓴다 */
export const MAX_IMAGE_BYTES = 3_500_000;
/** 메시지 하나에서 받는 이미지 수 */
export const MAX_IMAGES = 5;

export function isImageFile(f: SlackFileLike): boolean {
  return Boolean(f.mimetype?.startsWith("image/") && (f.url_private || f.thumb_1024 || f.thumb_720));
}

export function imageFiles(files: SlackFileLike[] | undefined): SlackFileLike[] {
  return (files ?? []).filter(isImageFile).slice(0, MAX_IMAGES);
}

/** 받을 주소: 원본이 읽을 수 있는 형식·크기면 원본, 아니면(HEIC·큰 파일) Slack 이 만든 썸네일 */
export function imageUrl(f: SlackFileLike): string | undefined {
  const thumb = f.thumb_1024 || f.thumb_720 || f.thumb_480;
  const originalOk = f.url_private && READABLE.includes(f.mimetype ?? "") && (f.size ?? 0) <= MAX_IMAGE_BYTES;
  return originalOk ? f.url_private : thumb || f.url_private;
}

/** 앞 바이트로 형식 확인 (Slack 이 준 mimetype·확장자는 믿지 않는다) */
export function sniffImage(buf: Buffer): ImageMime | undefined {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP")
    return "image/webp";
  return undefined;
}

export const extensionOf = (m: ImageMime) => (m === "image/jpeg" ? "jpg" : m.slice("image/".length));

/** 이미지 한 장 받기. 못 읽는 형식이거나 너무 크면 이유를 담아 throw */
export async function fetchImage(f: SlackFileLike, download: (url: string) => Promise<Buffer>): Promise<ImageData> {
  const url = imageUrl(f);
  const name = f.name || f.title || "image";
  if (!url) throw new Error(`"${name}" 은 받을 주소가 없어요.`);
  const data = await download(url);
  const mimetype = sniffImage(data);
  if (!mimetype) throw new Error(`"${name}" 은 읽을 수 있는 이미지 형식(png·jpg·gif·webp)이 아니에요.`);
  if (data.length > MAX_IMAGE_BYTES) throw new Error(`"${name}" 이 너무 커요 (${Math.round(data.length / 1e6)}MB).`);
  return { data, mimetype, name };
}

/** 여러 장 받기. 실패한 장은 건너뛰고 이유를 모은다 */
export async function fetchImages(
  files: SlackFileLike[] | undefined,
  download: ((url: string) => Promise<Buffer>) | undefined,
): Promise<{ images: ImageData[]; failed: string[] }> {
  const images: ImageData[] = [];
  const failed: string[] = [];
  const list = imageFiles(files);
  if (!list.length) return { images, failed };
  if (!download) return { images, failed: list.map((f) => `"${f.name ?? "image"}": 봇이 Slack 파일을 받을 수 없어요.`) };
  for (const f of list) {
    try {
      images.push(await fetchImage(f, download));
    } catch (err) {
      failed.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { images, failed };
}

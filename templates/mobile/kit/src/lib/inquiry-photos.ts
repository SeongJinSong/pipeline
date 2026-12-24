// 문의에 붙일 사진: 고르기 → 줄이기 (보낼 사진 긴 변 1600px, 화면에 보일 작은 사진 360px). 다시 저장하므로 촬영 위치 같은 사진 속 정보는 빠진다.
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useState } from "react";
import { api } from "./api";

/** 서버로 보내는 모양 그대로 (JPEG data URL) */
export type InquiryPhoto = { image: string; thumb: string };
export type SentPhoto = { id: number; messageId: number; thumb: string };

// 서버 한도(backend/src/inquiry.mjs 의 MAX_PHOTO, MAX_THUMB)를 data URL 길이로
const IMAGE = { side: 1600, max: 1_600_000, quality: [0.8, 0.6, 0.4, 0.2] };
const THUMB = { side: 360, max: 80_000, quality: [0.7, 0.5, 0.3, 0.1] };

async function shrink(a: ImagePicker.ImagePickerAsset, { side, max, quality }: typeof IMAGE) {
  const ctx = ImageManipulator.manipulate(a.uri);
  if (Math.max(a.width, a.height) > side) ctx.resize(a.width >= a.height ? { width: side } : { height: side });
  const image = await ctx.renderAsync();
  for (const compress of quality) {
    const { base64 } = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
    if (base64 && base64.length <= max) return `data:image/jpeg;base64,${base64.replace(/^data:[^,]*,/, "")}`;
  }
  throw new Error("사진이 너무 커요. 다른 사진을 골라 주세요.");
}

/** 앨범에서 고른다 (권한을 묻지 않는 시스템 화면). 그만두면 빈 배열 */
export async function pickInquiryPhotos(limit: number): Promise<InquiryPhoto[]> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: limit > 1, selectionLimit: limit, quality: 1 });
  if (r.canceled) return [];
  const out: InquiryPhoto[] = [];
  // 한 장씩 줄인다 (큰 사진 여러 장을 한꺼번에 펼치면 메모리가 모자랄 수 있다)
  for (const a of r.assets.slice(0, limit)) out.push({ image: await shrink(a, IMAGE), thumb: await shrink(a, THUMB) });
  return out;
}

/** 보낸 사진의 작은 미리보기. 문의를 열 때와 사진 수가 바뀔 때 읽는다 */
export function useSentPhotos(id: string | null, count: number) {
  const [photos, setPhotos] = useState<SentPhoto[]>([]);
  useEffect(() => {
    if (!id || !count) return;
    let alive = true;
    api<{ photos: SentPhoto[] }>("GET", `/inquiries/${id}/photos`).then((r) => alive && setPhotos(r.photos)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, count]);
  return photos;
}

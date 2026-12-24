// 개발자에게 문의하기: 내 문의와 답 (서버 backend/src/inquiry.mjs). 여러 화면이 같은 목록을 본다.
// 답은 슬랙에서 오고 서버가 1분마다 가져오므로, 앱을 켜거나 다시 열 때와 문의 화면을 볼 때 새로 읽는다.
import Constants from "expo-constants";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { api } from "./api";
import type { InquiryPhoto } from "./inquiry-photos";

export type InquiryKind = "bug" | "idea" | "etc";
export type InquiryMessage = { id: number; who: "user" | "dev"; body: string; createdAt: string; photos?: number };
export type Inquiry = { id: string; kind: InquiryKind; createdAt: string; unread: number; messages: InquiryMessage[] };
/** open: 지금 새 문의를 받는지. 예전 서버이거나 아직 못 읽었으면 false. maxPhotos: 글 하나에 붙일 수 있는 사진 (사진을 모르는 예전 서버면 없다) */
export type Inquiries = { open: boolean; maxPhotos?: number; unread: number; inquiries: Inquiry[] };

export const KINDS: { key: InquiryKind; label: string }[] = [
  { key: "bug", label: "오류·불편" },
  { key: "idea", label: "제안" },
  { key: "etc", label: "기타" },
];
export const kindLabel = (k: InquiryKind) => KINDS.find((x) => x.key === k)?.label ?? "문의";
export const INQUIRY_MAX = 1000;

const EMPTY: Inquiries = { open: false, unread: 0, inquiries: [] };
let current = EMPTY;
const listeners = new Set<() => void>();
const set = (next: Inquiries) => {
  current = next;
  listeners.forEach((l) => l());
};

export async function loadInquiries() {
  set(await api<Inquiries>("GET", "/inquiries"));
}
/** 로그아웃·탈퇴 뒤 앞 사람 문의가 남지 않게 */
export const clearInquiries = () => set(EMPTY);

export const useInquiries = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => current,
    () => current,
  );

/** 앱을 켤 때와 다시 열 때 읽는다 (더보기 탭의 점). 실패하면 다음에 다시 */
export function useInquirySync() {
  useEffect(() => {
    const load = () => void loadInquiries().catch(() => {});
    load();
    const sub = AppState.addEventListener("change", (s) => s === "active" && load());
    return () => sub.remove();
  }, []);
}

export async function sendInquiry(kind: InquiryKind, body: string, photos: InquiryPhoto[]) {
  const os = Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android" : "Web";
  const { id } = await api<{ id: string }>("POST", "/inquiries", {
    kind,
    body,
    photos,
    appVersion: Constants.expoConfig?.version,
    platform: Platform.Version ? `${os} ${Platform.Version}` : os,
  });
  await loadInquiries().catch(() => {});
  return id;
}

export async function addToInquiry(id: string, body: string, photos: InquiryPhoto[]) {
  await api("POST", `/inquiries/${id}/messages`, { body, photos });
  await loadInquiries().catch(() => {});
}

export async function readInquiry(id: string) {
  await api("POST", `/inquiries/${id}/read`);
  const inquiries = current.inquiries.map((i) => (i.id === id ? { ...i, unread: 0 } : i));
  set({ ...current, inquiries, unread: inquiries.reduce((n, i) => n + i.unread, 0) });
}

/** 목록 한 줄에 보일 글. 사진만 보낸 글이면 장수 */
export const inquiryPreview = (m: InquiryMessage) => m.body.replace(/\s+/g, " ").trim() || `사진 ${m.photos ?? 0}장`;

/** "12월 23일 오후 2:10" */
export function inquiryTime(iso: string) {
  const d = new Date(iso);
  const h = d.getHours();
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
}

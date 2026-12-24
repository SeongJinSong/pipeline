// 앱이 JS 오류로 꺼질 때 무엇이 터졌는지 남긴다.
// 릴리스 빌드에서 처리 안 된 JS 오류는 네이티브 ExceptionsManager 가 앱을 바로 끝내서(SIGABRT) 애플 크래시 로그에는
// 오류 문장이 남지 않는다. 그래서 끝나기 전에 오류 이름·문장 앞부분·화면을 기기에 적어 두고, 다음 실행 때 서버로 보낸다.
// 화면 그리기 오류는 루트 ErrorBoundary(app/_layout.tsx)가 잡아 앱이 꺼지지 않고, 여기 reportJsError 로 바로 보낸다.
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { api } from "./api";

const KEY = "app.lastCrash";
type Crash = { name: string; message: string; screen: string | null; fatal: boolean; at: string };

let screen: string | null = null;
/** 지금 화면 경로 모양 (예: tabs/home, item/id). 번호 같은 값은 넣지 않는다 */
export function setCrashScreen(segments: string[]) {
  screen = segments.map((s) => s.replace(/[^\w.-]/g, "")).filter(Boolean).join("/").slice(0, 40) || "index";
}

const tag = (v: string) => v.replace(/[^\w.:/-]/g, "").slice(0, 40) || "Error";
/** 문장은 앞 200자만, 줄바꿈 없이 (사진 주소처럼 긴 값이 섞여도 짧게) */
const clip = (v: string) => v.replace(/https?:\/\/\S+/g, "<url>").replace(/\s+/g, " ").trim().slice(0, 200);

function describe(e: unknown, fatal: boolean): Crash {
  const err = e instanceof Error ? e : new Error(String(e));
  return { name: tag(err.name || "Error"), message: clip(err.message || ""), screen, fatal, at: new Date().toISOString() };
}

function send(c: Crash, stage: string) {
  return api("POST", "/client-errors", {
    stage,
    code: c.name,
    screen: c.screen ?? undefined,
    message: c.message,
    appVersion: Constants.expoConfig?.version,
    platform: Platform.OS,
  });
}

/** 화면이 잡은 오류(ErrorBoundary)처럼 앱이 계속 도는 경우 */
export function reportJsError(e: unknown, stage = "js-render") {
  send(describe(e, false), stage).catch(() => {});
}

/** 앱 시작 때 한 번: 전역 오류 처리기를 감싸고, 지난번에 꺼지며 남긴 기록을 보낸다 */
export function installCrashReporter() {
  if (Platform.OS === "web") return;
  const EU = (globalThis as any).ErrorUtils as
    | { getGlobalHandler: () => (e: unknown, isFatal?: boolean) => void; setGlobalHandler: (fn: (e: unknown, isFatal?: boolean) => void) => void }
    | undefined;
  if (!EU) return;
  const prev = EU.getGlobalHandler();
  let handling = false;
  EU.setGlobalHandler((e, isFatal) => {
    if (!isFatal || handling) return prev(e, isFatal);
    handling = true;
    // 기기에 적을 시간을 잠깐(최대 0.5초) 준 뒤 원래 처리기로 넘긴다 (원래대로 앱이 꺼진다)
    const saved = AsyncStorage.setItem(KEY, JSON.stringify(describe(e, true))).catch(() => {});
    const timeout = new Promise((r) => setTimeout(r, 500));
    Promise.race([saved, timeout]).finally(() => prev(e, isFatal));
  });
}

/** 로그인 뒤(토큰이 있을 때) 지난번 꺼짐 기록을 서버로 보내고 지운다 */
export async function flushCrashReport() {
  if (Platform.OS === "web") return;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return;
    await send(JSON.parse(raw) as Crash, "js-crash");
    await AsyncStorage.removeItem(KEY);
  } catch {
    // 다음 실행 때 다시
  }
}

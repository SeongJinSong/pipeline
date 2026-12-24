// 로그인 상태: 토큰 + 내 정보(Profile). 토큰이 생기면 푸시 등록을 시작한다.
import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { api, Profile, Session, setApiToken, setOnUnauthorized } from "./api";
import { loadToken, saveToken } from "./tokenStore";
import { registerPush } from "./push";
import { clearInquiries } from "./inquiries";
import { flushCrashReport } from "./crash";

type Ctx = {
  loading: boolean;
  token: string | null;
  profile: Profile | null;
  signIn: (s: Session) => Promise<void>;
  setProfile: (p: Profile) => void;
  signOut: () => Promise<void>;
};
const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);

  const clear = useCallback(async () => {
    setApiToken(null);
    setToken(null);
    setProfile(null);
    clearInquiries();
    await saveToken(null);
  }, []);

  const activate = useCallback((t: string) => {
    setApiToken(t);
    setToken(t);
    registerPush();
    void flushCrashReport();
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => void clear());
    (async () => {
      const t = await loadToken();
      if (t) {
        setApiToken(t);
        try {
          setProfile(await api<Profile>("GET", "/me"));
          activate(t);
        } catch {
          await clear();
        }
      }
      setLoading(false);
    })();
  }, [activate, clear]);

  const value: Ctx = {
    loading,
    token,
    profile,
    setProfile,
    signIn: async ({ token: t, ...p }) => {
      await saveToken(t);
      setProfile(p);
      activate(t);
    },
    signOut: async () => {
      await api("POST", "/auth/logout").catch(() => {});
      await clear();
    },
  };
  // 저장된 토큰을 읽기 전에는 화면을 그리지 않는다 (알림·링크로 바로 열린 화면이 토큰 없이 API 를 부르지 않게)
  return (
    <SessionContext.Provider value={value}>
      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="large" />
        </View>
      ) : (
        children
      )}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("SessionProvider 밖에서 useSession");
  return ctx;
}

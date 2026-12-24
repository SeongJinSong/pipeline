// 로그인: (iOS) Apple로 계속하기 + 카카오로 시작하기, (안드로이드) 카카오만. 개발 모드에서는 이름만 넣는 가짜 로그인도 보인다.
// 외부 로그인(카카오)만 있으면 앱 심사 4.8 에 걸려서 iOS 에는 애플 로그인을 같은 크기로 위에 둔다.
import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import * as AppleAuthentication from "expo-apple-authentication";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { SafeAreaView } from "react-native-safe-area-context";
import { api, Session } from "../lib/api";
import { API_URL, FAKE_LOGIN } from "../lib/config";
import { useSession } from "../lib/session";
import { kit } from "../lib/theme";
import { Button, ErrorText, Input } from "../kit";

const { colors, font } = kit;

const ERRORS: Record<string, string> = {
  cancelled: "로그인을 취소했어요.",
  kakao: "카카오 로그인에 실패했어요. 다시 시도해 주세요.",
  apple: "애플 로그인에 실패했어요. 다시 시도해 주세요.",
};

export default function Login() {
  const { signIn } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devName, setDevName] = useState("");
  const [appleReady, setAppleReady] = useState(false);
  // 회원 탈퇴 뒤 이 화면으로 오면 인사 한 줄
  const { bye } = useLocalSearchParams<{ bye?: string }>();

  useEffect(() => {
    if (Platform.OS === "ios") AppleAuthentication.isAvailableAsync().then(setAppleReady, () => setAppleReady(false));
  }, []);

  const finish = async (session: Session) => {
    await signIn(session);
    router.replace("/");
  };

  const kakao = async () => {
    setError(null);
    setBusy(true);
    try {
      // 서버가 카카오 로그인을 끝내고 returnUrl?ticket=... 으로 돌려보낸다 (backend/src/kakao.mjs)
      const returnUrl = Platform.OS === "web" ? `${window.location.origin}/auth` : Linking.createURL("auth");
      const result = await WebBrowser.openAuthSessionAsync(`${API_URL}/auth/kakao/start?return_to=${encodeURIComponent(returnUrl)}`, returnUrl);
      if (result.type !== "success") return;
      const { queryParams } = Linking.parse(result.url);
      if (queryParams?.error) return setError(ERRORS[String(queryParams.error)] ?? ERRORS.kakao);
      if (!queryParams?.ticket) return setError(ERRORS.kakao);
      await finish(await api<Session>("POST", "/auth/ticket", { ticket: queryParams.ticket }));
    } catch (e: any) {
      setError(e.message ?? ERRORS.kakao);
    } finally {
      setBusy(false);
    }
  };

  const apple = async () => {
    setError(null);
    setBusy(true);
    try {
      // 이름만 받는다(첫 로그인 때만 옴). 이메일은 받지 않는다
      const cred = await AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME] });
      if (!cred.identityToken) return setError(ERRORS.apple);
      const name = [cred.fullName?.familyName, cred.fullName?.givenName].filter(Boolean).join("");
      await finish(await api<Session>("POST", "/auth/apple", { identityToken: cred.identityToken, authorizationCode: cred.authorizationCode, name }));
    } catch (e: any) {
      if (e?.code === "ERR_REQUEST_CANCELED") return;
      setError(e?.message ?? ERRORS.apple);
    } finally {
      setBusy(false);
    }
  };

  const devLogin = async () => {
    setError(null);
    try {
      await finish(await api<Session>("POST", "/auth/dev", { name: devName.trim() }));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <SafeAreaView style={st.wrap}>
      <View style={st.hero}>
        <Text style={st.logo}>{Constants.expoConfig?.name}</Text>
        <Text style={st.tagline}>{Constants.expoConfig?.description}</Text>
      </View>
      <View style={{ gap: 12 }}>
        {bye === "1" && !error && <Text style={st.bye}>탈퇴했어요. 그동안 고마웠어요.</Text>}
        <ErrorText message={error} />
        {appleReady && (
          <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
            buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
            cornerRadius={kit.radius.button}
            style={{ height: kit.size.button, width: "100%" }}
            onPress={() => { if (!busy) void apple(); }}
          />
        )}
        <Button kind="kakao" title="카카오로 시작하기" onPress={kakao} loading={busy} />
        {FAKE_LOGIN && (
          <View style={st.dev}>
            <Text style={{ color: colors.sub, fontSize: font.small }}>개발용 로그인 (KAKAO_FAKE_LOGIN)</Text>
            <Input placeholder="이름" value={devName} onChangeText={setDevName} onSubmitEditing={devLogin} />
            <Button kind="plain" title="이 이름으로 로그인" onPress={devLogin} disabled={!devName.trim()} />
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, padding: 24, justifyContent: "space-between", backgroundColor: colors.bg },
  hero: { flex: 1, justifyContent: "center", gap: 12 },
  logo: { fontSize: font.title * 1.6, fontWeight: "800", color: colors.text },
  tagline: { fontSize: font.button, color: colors.sub, lineHeight: font.button * 1.45 },
  bye: { textAlign: "center", color: colors.sub, fontSize: font.body },
  dev: { gap: 8, marginTop: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.line, borderStyle: "dashed" },
});

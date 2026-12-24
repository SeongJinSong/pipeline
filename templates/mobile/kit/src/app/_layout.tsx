import { useEffect } from "react";
import { Platform } from "react-native";
import { router, Stack, useSegments } from "expo-router";
import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { SessionProvider } from "../lib/session";
import { onPushOpen } from "../lib/push";
import { kit } from "../lib/theme";
import { installCrashReporter, setCrashScreen } from "../lib/crash";

export { ErrorScreen as ErrorBoundary } from "../kit/error-screen";

const { colors, font } = kit;
installCrashReporter();

/** 오류 기록에 남길 지금 화면 (경로 모양만) */
function ScreenTracker() {
  const segments = useSegments();
  useEffect(() => setCrashScreen(segments), [segments]);
  return null;
}

/** 안드로이드는 내비게이션 바가 화면 위에 겹쳐 그려져서 아래를 그만큼 비운다. 로그인처럼 스스로 비우는 화면은 끝까지 그린다 */
function Screens() {
  const insets = useSafeAreaInsets();
  const bar = Platform.OS === "android" ? insets.bottom : 0;
  const full = { backgroundColor: colors.bg };
  return (
    <Stack
      screenOptions={{
        headerShadowVisible: false,
        headerBackTitle: "뒤로",
        headerTitleStyle: { fontSize: font.button, fontWeight: "700" },
        contentStyle: { backgroundColor: colors.bg, paddingBottom: bar },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false, contentStyle: full }} />
      <Stack.Screen name="login" options={{ headerShown: false, contentStyle: full }} />
      <Stack.Screen name="auth" options={{ headerShown: false, contentStyle: full }} />
      <Stack.Screen name="signup" options={{ title: "시작하기", headerBackVisible: false }} />
      <Stack.Screen name="home" options={{ title: Constants.expoConfig?.name }} />
      <Stack.Screen name="settings" options={{ title: "설정" }} />
      <Stack.Screen name="inquiry/index" options={{ title: "개발자에게 문의하기" }} />
      <Stack.Screen name="inquiry/[id]" options={{ title: "문의" }} />
      <Stack.Screen name="withdraw" options={{ title: "회원 탈퇴" }} />
    </Stack>
  );
}

export default function RootLayout() {
  // 알림을 누르면 그 화면으로 (lib/push.ts)
  useEffect(() => onPushOpen((path) => router.push(path as never)), []);
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style="dark" />
        <ScreenTracker />
        <Screens />
      </SessionProvider>
    </SafeAreaProvider>
  );
}

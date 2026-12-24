// 화면을 그리다 오류가 나면 앱이 꺼지는 대신 이 화면. 오류는 서버로 보낸다. 루트 _layout.tsx 가 ErrorBoundary 로 내보낸다.
import { useEffect } from "react";
import { Text, View } from "react-native";
import type { ErrorBoundaryProps } from "expo-router";
import { reportJsError } from "../lib/crash";
import { kit } from "../lib/theme";
import { Button } from "./ui";

const { colors, font } = kit;

export function ErrorScreen({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => reportJsError(error), [error]);
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 28, gap: 14, backgroundColor: colors.bg }}>
      <Text accessibilityRole="header" style={{ fontSize: font.title, lineHeight: font.title * 1.4, fontWeight: "800", color: colors.text }}>화면을 여는 중에{"\n"}문제가 생겼어요</Text>
      <Text style={{ fontSize: font.body, lineHeight: font.body * 1.5, color: colors.sub }}>개발자에게 자동으로 알렸어요. 다시 시도해 주세요.</Text>
      <Button title="다시 시도" onPress={() => void retry()} style={{ marginTop: 10 }} />
    </View>
  );
}

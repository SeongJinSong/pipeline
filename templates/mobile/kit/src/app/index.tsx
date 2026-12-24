// 시작 화면: 상태에 따라 로그인 → 가입 → 홈으로 보낸다
import { Redirect } from "expo-router";
import { ActivityIndicator, View } from "react-native";
import { useSession } from "../lib/session";

export default function Index() {
  const { loading, token, profile } = useSession();
  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator size="large" />
      </View>
    );
  }
  if (!token || !profile) return <Redirect href="/login" />;
  if (!profile.me.signedUp) return <Redirect href="/signup" />;
  return <Redirect href="/home" />;
}

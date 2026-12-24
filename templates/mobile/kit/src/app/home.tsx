// 첫 화면 자리. 이 앱의 핵심 화면으로 바꾼다 (탭이 필요하면 (tabs)/ 로 나누고 index.tsx 의 이동 주소도 고친다).
import { Pressable, ScrollView, Text } from "react-native";
import { Redirect, router, Stack } from "expo-router";
import { useInquiries, useInquirySync } from "../lib/inquiries";
import { useSession } from "../lib/session";
import { kit } from "../lib/theme";
import { Empty } from "../kit";

export default function Home() {
  const { token, profile } = useSession();
  const { unread } = useInquiries();
  if (!token || !profile?.me.signedUp) return <Redirect href="/" />;
  return (
    <ScrollView contentContainerStyle={{ padding: 20 }}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable onPress={() => router.push("/settings")} hitSlop={16} accessibilityRole="button" style={{ paddingHorizontal: 18 }}>
              <Text style={{ fontSize: kit.font.body, color: kit.colors.text }}>설정{unread ? " · 새 답장" : ""}</Text>
            </Pressable>
          ),
        }}
      />
      <InquirySync />
      <Empty text="여기에 첫 화면을 만들어요." />
    </ScrollView>
  );
}

/** 로그인한 뒤에만 문의 답장을 확인한다 */
function InquirySync() {
  useInquirySync();
  return null;
}

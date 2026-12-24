// 개발자에게 문의하기 첫 화면: 보낸 문의가 없으면 바로 채팅방, 있으면 이전 문의 목록.
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { inquiryPreview, inquiryTime, kindLabel, loadInquiries, useInquiries } from "../lib/inquiries";
import { kit } from "../lib/theme";
import { InquiryChat } from "./inquiry-chat";
import { Button, Empty, Group, Row } from "./ui";

const { colors, font } = kit;

export function InquiryList() {
  const { open, inquiries } = useInquiries();
  const [loaded, setLoaded] = useState(false);
  // 처음 문의하는 사람에게는 바로 채팅방. 첫 글을 보내 목록이 생겨도 이 화면을 나갈 때까지는 채팅방 그대로 둔다
  const chat = useRef(false);
  if (open && !inquiries.length) chat.current = true;
  useFocusEffect(useCallback(() => void loadInquiries().catch(() => {}).finally(() => setLoaded(true)), []));

  if (chat.current) return <InquiryChat />;
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: 20, paddingBottom: 48, gap: 20 }}>
      {open && <Button title="새 문의" onPress={() => router.push({ pathname: "/inquiry/[id]", params: { id: "new" } })} />}
      {inquiries.length > 0 && (
        <Group title="이전 문의">
          {inquiries.map((q, i) => {
            const last = q.messages[q.messages.length - 1];
            const state = q.unread > 0 ? "새 답장" : q.messages.some((m) => m.who === "dev") ? "답장 옴" : "보냄";
            return (
              <Row
                key={q.id}
                first={i === 0}
                title={inquiryPreview(q.messages[0]).slice(0, 40)}
                sub={`${kindLabel(q.kind)} · ${inquiryTime(last.createdAt)}`}
                right={<Text style={{ fontSize: font.small, fontWeight: "700", color: q.unread > 0 ? colors.text : colors.sub }}>{state}</Text>}
                onPress={() => router.push({ pathname: "/inquiry/[id]", params: { id: q.id } })}
              />
            );
          })}
        </Group>
      )}
      {!inquiries.length && (loaded ? <Empty text="지금은 앱에서 문의를 받지 않아요." /> : <View style={{ marginTop: 40 }}><ActivityIndicator color={colors.sub} /></View>)}
    </ScrollView>
  );
}

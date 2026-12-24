// 문의 채팅방. /inquiry/new 는 새 문의.
import { useLocalSearchParams } from "expo-router";
import { InquiryChat } from "../../kit/inquiry-chat";

export default function InquiryThread() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <InquiryChat startId={id === "new" ? null : id} />;
}

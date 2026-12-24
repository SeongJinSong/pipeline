// 아래에서 올라오는 입력 창. 키보드 위로 올라가고, 자리가 모자라면 가운데 내용만 스크롤된다 (footer 의 버튼은 늘 보인다).
import { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { kit } from "../lib/theme";
import { useKeyboardShown } from "./keyboard";

const { colors, font, radius } = kit;

export function Sheet({ visible = true, onClose, title, footer, children }: { visible?: boolean; onClose: () => void; title: string; footer?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  // 안드로이드 내비게이션 바(버튼 3개면 48dp)와 아이폰 홈 막대가 시트 위에 겹쳐 그려진다. 키보드가 뜨면 둘 다 키보드 아래에 있다
  const bottom = keyboard ? 20 : Math.max(Platform.OS === "ios" ? 36 : 28, insets.bottom + 20);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="닫기" style={[s.backdrop, { minHeight: insets.top + 8 }]} onPress={onClose} />
      <KeyboardAvoidingView behavior="padding" style={s.shrink}>
        <View style={[s.sheet, { paddingBottom: bottom }]}>
          <View style={s.head}>
            <Text accessibilityRole="header" style={s.title}>{title}</Text>
            <Pressable accessibilityRole="button" onPress={onClose} hitSlop={16}>
              <Text style={{ color: colors.sub, fontSize: font.body }}>닫기</Text>
            </Pressable>
          </View>
          <ScrollView style={s.scroll} contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)" },
  shrink: { flexShrink: 1 },
  sheet: { flexShrink: 1, backgroundColor: colors.bg, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, padding: 20, gap: 14 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { flexShrink: 1, fontSize: font.button, fontWeight: "800", color: colors.text },
});

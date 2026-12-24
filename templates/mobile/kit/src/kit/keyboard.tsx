// 키보드 비켜 주기. 안드로이드는 화면이 끝까지 그려져서(edge-to-edge) 키보드가 떠도 창이 줄지 않는다: 입력칸이 있는 곳은 직접 비켜야 한다.
import { ReactNode, useEffect, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleProp, ViewStyle } from "react-native";
import { useHeaderHeight } from "expo-router/react-navigation";
import { kit } from "../lib/theme";

/** 키보드가 떠 있는지 */
export function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const ios = Platform.OS === "ios";
    const a = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setShown(true));
    const b = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setShown(false));
    return () => { a.remove(); b.remove(); };
  }, []);
  return shown;
}

/** 헤더가 있는 화면을 키보드 위로 올린다. ios 를 끄면 iOS 는 안쪽 ScrollView 가 스스로 비킨다 (FormScreen) */
export function KeyboardScreen({ children, ios = true, style }: { children: ReactNode; ios?: boolean; style?: StyleProp<ViewStyle> }) {
  const header = useHeaderHeight();
  const on = Platform.OS === "android" || (Platform.OS === "ios" && ios);
  return (
    <KeyboardAvoidingView style={[{ flex: 1 }, style]} behavior={on ? "padding" : undefined} keyboardVerticalOffset={header}>
      {children}
    </KeyboardAvoidingView>
  );
}

/** 입력칸이 있는 스크롤 화면. 치고 있는 칸이 키보드에 가리지 않는다 */
export function FormScreen({ children, gap = 10 }: { children: ReactNode; gap?: number }) {
  return (
    <KeyboardScreen ios={false} style={{ backgroundColor: kit.colors.bg }}>
      <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 60, gap }}>
        {children}
      </ScrollView>
    </KeyboardScreen>
  );
}

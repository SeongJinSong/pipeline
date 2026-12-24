import { Alert, Platform } from "react-native";

/** 지우기 전 확인 (웹은 브라우저 confirm) */
export function confirmAsync(title: string, message: string, ok = "삭제"): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm?.(`${title}\n${message}`) ?? false);
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: "취소", style: "cancel", onPress: () => resolve(false) },
      { text: ok, style: "destructive", onPress: () => resolve(true) },
    ]),
  );
}

// 푸시: 권한을 받고 Expo 푸시 토큰을 서버에 등록. 웹·시뮬레이터에서는 건너뛴다.
import { Platform } from "react-native";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import { api } from "./api";

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}

export async function registerPush() {
  if (Platform.OS === "web" || !Device.isDevice) return;
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", { name: "기본", importance: Notifications.AndroidImportance.DEFAULT });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== "granted") return;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await api("POST", "/push/token", { token: data, platform: Platform.OS });
  } catch (e) {
    console.warn("push register failed", e);
  }
}

/** 알림을 누르면 그 화면으로. 서버가 data 에 넣은 값으로 고른다 (문의 답장은 topic: "inquiry") */
export function onPushOpen(open: (path: string) => void) {
  if (Platform.OS === "web") return () => {};
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    if (r.notification.request.content.data?.topic === "inquiry") open("/inquiry");
  });
  return () => sub.remove();
}

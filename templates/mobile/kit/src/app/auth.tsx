// 웹에서 카카오 로그인 팝업이 돌아오는 주소. 팝업을 닫고 결과를 원래 창에 넘긴다.
import * as WebBrowser from "expo-web-browser";
import { Text, View } from "react-native";

WebBrowser.maybeCompleteAuthSession();

export default function AuthDone() {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      <Text>로그인 중…</Text>
    </View>
  );
}

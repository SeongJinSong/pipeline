// 이용약관·개인정보처리방침: 서버가 웹 페이지로 띄우고(backend/src/legal.mjs) 앱은 앱 안 브라우저로 연다.
// 약관이 바뀌어도 앱 업데이트가 필요 없고, 같은 주소를 App Store Connect 에도 쓴다.
import * as WebBrowser from "expo-web-browser";
import { API_URL } from "./config";
import { kit } from "./theme";

export const TERMS_URL = `${API_URL}/terms`;
export const PRIVACY_URL = `${API_URL}/privacy`;

export const openLegal = (url: string) =>
  WebBrowser.openBrowserAsync(url, { controlsColor: kit.colors.text, presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => {});

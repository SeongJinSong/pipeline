// 이 앱의 모습. 공통 키트(src/kit)의 부품은 모두 여기 값을 읽는다. 부품 코드 대신 이 값을 고친다.
// 회색 글자(sub)와 채운 버튼은 글자와 바탕의 대비가 4.5:1 이상이 되게 고른다.
import type { KitTokens } from "../kit/tokens";

export const kit: KitTokens = {
  colors: {
    bg: "#FFFFFF", card: "#F4F4F2", field: "#FFFFFF", line: "#DEDEDA", text: "#191919", sub: "#666666",
    primary: "#191919", onPrimary: "#FFFFFF", danger: "#D32F2F", bubble: "#E3EBFB",
  },
  font: { small: 14, body: 16, button: 17, title: 24 },
  size: { button: 54, input: 50, row: 52, check: 24 },
  radius: { button: 14, input: 12, card: 16, sheet: 22 },
};

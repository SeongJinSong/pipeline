// 키트 부품이 읽는 앱 설정값의 모양. 값은 앱의 lib/theme.ts 에 `kit` 으로 둔다. 다른 앱에 복사할 때는 그 값만 바꾼다.
export type KitTokens = {
  colors: {
    bg: string; // 화면 바탕
    card: string; // 묶음·안내 상자
    field: string; // 입력칸 바탕
    line: string; // 테두리·구분선
    text: string;
    sub: string;
    primary: string; // 채운 버튼, 켜진 스위치, 고른 항목
    onPrimary: string; // 그 위의 글자
    danger: string;
    bubble: string; // 문의에서 내가 쓴 말풍선
  };
  font: { small: number; body: number; button: number; title: number };
  size: { button: number; input: number; row: number; check: number };
  radius: { button: number; input: number; card: number; sheet: number };
};

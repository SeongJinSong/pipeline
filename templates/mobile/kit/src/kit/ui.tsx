// 앱마다 같은 동작, 다른 모습의 부품. 색·글씨·크기는 모두 lib/theme.ts 의 kit 값에서 온다.
import { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, StyleProp, StyleSheet, Switch, Text, TextInput, TextInputProps, View, ViewStyle } from "react-native";
import { kit } from "../lib/theme";

const { colors, font, size, radius } = kit;

/** primary 채움 / plain 테두리 / danger 테두리에 빨간 글자 / dangerFill 되돌릴 수 없는 마지막 버튼 */
export type ButtonKind = "primary" | "plain" | "danger" | "dangerFill" | "kakao";
export function Button({ title, onPress, kind = "primary", disabled, loading, style, color }: {
  title: string; onPress: () => void; kind?: ButtonKind; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; color?: string;
}) {
  const bg = { primary: color ?? colors.primary, plain: colors.bg, danger: colors.bg, dangerFill: colors.danger, kakao: "#FEE500" }[kind];
  const fg = { primary: colors.onPrimary, plain: colors.text, danger: colors.danger, dangerFill: "#fff", kakao: "#191600" }[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [s.btn, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }, (kind === "plain" || kind === "danger") && s.btnLine, style]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[s.btnText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export const Label = ({ children }: { children: ReactNode }) => <Text style={s.label}>{children}</Text>;
export const ErrorText = ({ message }: { message?: string | null }) =>
  message ? <Text accessibilityRole="alert" style={s.error}>{message}</Text> : null;
export const Empty = ({ text }: { text: string }) => <Text style={s.empty}>{text}</Text>;

export function Input({ invalid, ...props }: TextInputProps & { invalid?: boolean }) {
  return <TextInput placeholderTextColor={colors.sub} {...props} style={[s.input, props.multiline && s.multiline, invalid && { borderColor: colors.danger }, props.style]} />;
}

/** 이름 + 입력칸 + 그 칸의 오류. 다른 입력칸(날짜 등)은 children 으로 넣는다 */
export function Field({ label, error, children, ...input }: TextInputProps & { label: string; error?: string | null; children?: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Label>{label}</Label>
      {children ?? <Input accessibilityLabel={label} invalid={Boolean(error)} {...input} />}
      <ErrorText message={error} />
    </View>
  );
}

/** 큰 선택 버튼 묶음 (한 개 고르기) */
export function Choice<T extends string>({ options, value, onChange, color = colors.primary }: {
  options: { value: T; label: string }[]; value: T | null; onChange: (v: T) => void; color?: string;
}) {
  return (
    <View style={s.choices} accessibilityRole="radiogroup">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.value)}
            style={[s.choice, on && { backgroundColor: color, borderColor: color }]}
          >
            <Text style={[s.choiceText, on && { color: colors.onPrimary }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 동의·확인 체크. onView 를 주면 오른쪽에 [보기] */
export function Check({ checked, onToggle, label, onView }: { checked: boolean; onToggle: () => void; label: string; onView?: () => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable onPress={onToggle} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked }} style={s.check}>
        <View style={[s.checkBox, checked && { borderColor: colors.primary, backgroundColor: colors.primary }]}>
          {checked && <Text style={{ color: colors.onPrimary, fontSize: size.check * 0.6, lineHeight: size.check * 0.8, fontWeight: "800" }}>✓</Text>}
        </View>
        <Text style={{ flex: 1, fontSize: font.body, color: colors.text }}>{label}</Text>
      </Pressable>
      {onView && (
        <Pressable onPress={onView} hitSlop={8} accessibilityRole="link" accessibilityLabel={`${label} 내용 보기`} style={{ paddingVertical: 12, paddingLeft: 12 }}>
          <Text style={{ fontSize: font.small, color: colors.sub, textDecorationLine: "underline" }}>보기</Text>
        </Pressable>
      )}
    </View>
  );
}

/** 설정 줄 묶음. 안의 줄 사이에는 줄이 알아서 선을 긋는다 (첫 줄은 first) */
export function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      {title && <Text accessibilityRole="header" style={s.groupTitle}>{title}</Text>}
      <View style={s.group}>{children}</View>
    </View>
  );
}

export function Row({ title, sub, right, onPress, first, danger, chevron = Boolean(onPress) }: {
  title: string; sub?: string; right?: ReactNode; onPress?: () => void; first?: boolean; danger?: boolean; chevron?: boolean;
}) {
  const body = (
    <View style={[s.row, !first && s.rowLine]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[s.rowTitle, danger && { color: colors.danger }]}>{title}</Text>
        {sub ? <Text style={s.rowSub}>{sub}</Text> : null}
      </View>
      {typeof right === "string" ? <Text numberOfLines={1} style={s.rowRight}>{right}</Text> : right}
      {chevron && <Text accessible={false} style={s.chevron}>›</Text>}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && { opacity: 0.6 }}>
      {body}
    </Pressable>
  );
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Switch
      accessibilityLabel={label}
      value={value}
      onValueChange={onChange}
      trackColor={{ true: colors.primary, false: colors.line }}
      thumbColor="#fff"
      // 웹은 켜진 손잡이 색을 따로 받는다
      {...(Platform.OS === "web" ? { activeThumbColor: "#fff" } : null)}
    />
  );
}
export const ToggleRow = ({ title, sub, value, onChange, first }: { title: string; sub?: string; value: boolean; onChange: (v: boolean) => void; first?: boolean }) => (
  <Row title={title} sub={sub} first={first} right={<Toggle label={title} value={value} onChange={onChange} />} />
);

const s = StyleSheet.create({
  btn: { minHeight: size.button, borderRadius: radius.button, alignItems: "center", justifyContent: "center", paddingHorizontal: 18 },
  btnLine: { borderWidth: 1.5, borderColor: colors.line },
  btnText: { fontSize: font.button, fontWeight: "700", textAlign: "center" },
  label: { color: colors.text, fontSize: font.body, fontWeight: "700", marginTop: 8 },
  error: { color: colors.danger, fontSize: font.body, fontWeight: "600" },
  empty: { color: colors.sub, textAlign: "center", marginTop: 40, fontSize: font.body, lineHeight: font.body * 1.5 },
  input: { minHeight: size.input, borderRadius: radius.input, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.field, paddingHorizontal: 14, fontSize: font.body, color: colors.text },
  multiline: { minHeight: size.input * 2, paddingTop: 14, textAlignVertical: "top" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  choice: { minHeight: size.input, minWidth: 92, paddingHorizontal: 18, borderRadius: radius.button, borderWidth: 1.5, borderColor: colors.line, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
  choiceText: { fontSize: font.body, fontWeight: "700", color: colors.text },
  check: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingVertical: 8 },
  checkBox: { width: size.check, height: size.check, borderRadius: size.check / 4, borderWidth: 2, borderColor: colors.sub, alignItems: "center", justifyContent: "center" },
  groupTitle: { fontSize: font.small, fontWeight: "700", color: colors.sub, paddingLeft: 6 },
  group: { backgroundColor: colors.card, borderRadius: radius.card, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: size.row, paddingHorizontal: 16, paddingVertical: 10 },
  rowLine: { borderTopWidth: 1, borderTopColor: colors.line },
  rowTitle: { fontSize: font.body, fontWeight: "600", color: colors.text },
  rowSub: { fontSize: font.small, lineHeight: font.small * 1.45, color: colors.sub },
  rowRight: { fontSize: font.body - 1, color: colors.sub, maxWidth: "50%" },
  chevron: { fontSize: font.button, lineHeight: font.button, color: colors.sub },
});

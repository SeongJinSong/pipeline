// 회원 탈퇴 틀 (앱 심사 5.1.1(v)): 지워지는 것 보여 주기 → 확인 체크 → 확인창 → 탈퇴. 지워지는 것의 목록은 앱마다 다르다.
import { ReactNode, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { confirmAsync } from "../lib/confirm";
import { kit } from "../lib/theme";
import { Button, Check, ErrorText } from "./ui";

const { colors, font, radius } = kit;

export function WithdrawScreen({ title, gone, note, children, onWithdraw }: {
  title: string; gone: string[]; note: string; children?: ReactNode; onWithdraw: () => Promise<void>;
}) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!(await confirmAsync("회원 탈퇴", "정말 탈퇴할까요? 지운 기록은 되돌릴 수 없어요.", "탈퇴"))) return;
    setBusy(true);
    setError(null);
    try {
      await onWithdraw();
    } catch (e: any) {
      setError(e?.message ?? "탈퇴하지 못했어요. 다시 시도해 주세요.");
      setBusy(false);
    }
  };
  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={s.page}>
      <Text accessibilityRole="header" style={s.title}>{title}</Text>
      <View style={s.card}>
        <Text style={s.head}>바로 지워져요</Text>
        {gone.map((g) => <Text key={g} style={s.item}>{g}</Text>)}
      </View>
      {children}
      <Text style={[s.item, { color: colors.sub }]}>{note}</Text>
      <Check checked={checked} onToggle={() => setChecked(!checked)} label="위 내용을 확인했어요" />
      <ErrorText message={error} />
      <Button kind="dangerFill" title="탈퇴하기" onPress={submit} loading={busy} disabled={!checked} />
      <Button kind="plain" title="그만두기" onPress={() => router.back()} disabled={busy} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { padding: 20, paddingBottom: 48, gap: 18 },
  title: { fontSize: font.title, lineHeight: font.title * 1.4, fontWeight: "800", color: colors.text },
  card: { backgroundColor: colors.card, borderRadius: radius.card, padding: 18, gap: 8 },
  head: { fontSize: font.body, fontWeight: "700", color: colors.text },
  item: { fontSize: font.body, lineHeight: font.body * 1.5, color: colors.text },
});

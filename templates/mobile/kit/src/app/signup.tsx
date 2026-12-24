// 첫 로그인 가입 화면: 이름 + 이용약관·개인정보 동의 (오후사이·실버클럽과 같은 흐름)
import { useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { api, Profile } from "../lib/api";
import { openLegal, PRIVACY_URL, TERMS_URL } from "../lib/legal";
import { useSession } from "../lib/session";
import { kit } from "../lib/theme";
import { Button, Check, ErrorText, Field, FormScreen } from "../kit";

const { colors, font } = kit;

export default function Signup() {
  const { profile, setProfile, signOut } = useSession();
  const [name, setName] = useState(profile?.me.name ?? "");
  const [terms, setTerms] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      setProfile(await api<Profile>("POST", "/auth/signup", { name: name.trim(), terms, privacy }));
      router.replace("/");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormScreen gap={16}>
      <Text style={{ fontSize: font.title, fontWeight: "800", color: colors.text }}>반가워요!</Text>
      <Field label="앱에서 보일 이름" value={name} onChangeText={setName} maxLength={20} placeholder="이름" />
      <View style={{ gap: 4, marginTop: 8 }}>
        <Check checked={terms && privacy} onToggle={() => { const v = !(terms && privacy); setTerms(v); setPrivacy(v); }} label="모두 동의" />
        <View style={{ height: 1, backgroundColor: colors.line, marginVertical: 4 }} />
        <Check checked={terms} onToggle={() => setTerms(!terms)} label="(필수) 이용약관 동의" onView={() => openLegal(TERMS_URL)} />
        <Check checked={privacy} onToggle={() => setPrivacy(!privacy)} label="(필수) 개인정보 수집·이용 동의" onView={() => openLegal(PRIVACY_URL)} />
      </View>
      <ErrorText message={error} />
      <Button title="시작하기" onPress={submit} loading={busy} disabled={!name.trim() || !terms || !privacy} />
      <Button kind="plain" title="다른 계정으로 로그인" onPress={async () => { await signOut(); router.replace("/login"); }} />
    </FormScreen>
  );
}

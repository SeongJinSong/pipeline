// 설정: 이름, 알림, 도움말(문의·약관), 계정(로그아웃·탈퇴)
import { useCallback, useState } from "react";
import { ScrollView } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Constants from "expo-constants";
import { api, Profile } from "../lib/api";
import { loadInquiries, useInquiries } from "../lib/inquiries";
import { openLegal, PRIVACY_URL, TERMS_URL } from "../lib/legal";
import { useSession } from "../lib/session";
import { Button, ErrorText, Field, Group, Row, Sheet, ToggleRow } from "../kit";

export default function Settings() {
  const { profile, setProfile, signOut } = useSession();
  const { open, unread, inquiries } = useInquiries();
  useFocusEffect(useCallback(() => void loadInquiries().catch(() => {}), []));
  const [naming, setNaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!profile) return null;

  const toggleNotify = async (notify: boolean) => {
    setError(null);
    try {
      setProfile(await api<Profile>("PATCH", "/me", { notify }));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 22 }}>
      <Group>
        <Row first title="내 이름" right={profile.me.name} onPress={() => setNaming(true)} />
        <ToggleRow title="알림 받기" value={profile.me.notify} onChange={toggleNotify} />
      </Group>
      <ErrorText message={error} />
      <Group title="도움말">
        {(open || inquiries.length > 0) && <Row first title="개발자에게 문의하기" right={unread ? "새 답장" : undefined} onPress={() => router.push("/inquiry")} />}
        <Row first={!open && !inquiries.length} title="이용약관" onPress={() => openLegal(TERMS_URL)} />
        <Row title="개인정보처리방침" onPress={() => openLegal(PRIVACY_URL)} />
        <Row title="앱 버전" right={Constants.expoConfig?.version} />
      </Group>
      <Group title="계정">
        <Row first title="로그아웃" chevron={false} onPress={async () => { await signOut(); router.replace("/login"); }} />
        <Row title="회원 탈퇴" danger onPress={() => router.push("/withdraw")} />
      </Group>
      {naming && <NameSheet onClose={() => setNaming(false)} />}
    </ScrollView>
  );
}

function NameSheet({ onClose }: { onClose: () => void }) {
  const { profile, setProfile } = useSession();
  const [name, setName] = useState(profile?.me.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      setProfile(await api<Profile>("PATCH", "/me", { name: name.trim() }));
      onClose();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Sheet title="내 이름" onClose={onClose} footer={<Button title="저장" onPress={save} loading={busy} disabled={!name.trim()} />}>
      <Field label="앱에서 보일 이름" value={name} onChangeText={setName} maxLength={20} error={error} autoFocus />
    </Sheet>
  );
}

// 문의 채팅방. 새 문의(startId 없음)는 인사말과 종류 고르기로 시작하고, 첫 글을 보내면 그 자리에서 문의가 된다.
// 열어 두는 동안 30초마다 새 답을 본다.
import { ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { addToInquiry, INQUIRY_MAX, InquiryKind, inquiryTime, KINDS, loadInquiries, readInquiry, sendInquiry, useInquiries } from "../lib/inquiries";
import { InquiryPhoto, pickInquiryPhotos, useSentPhotos } from "../lib/inquiry-photos";
import { kit } from "../lib/theme";
import { KeyboardScreen, useKeyboardShown } from "./keyboard";
import { Button, Choice, ErrorText, Input } from "./ui";

const { colors, font, size, radius } = kit;

export function InquiryChat({ startId = null }: { startId?: string | null }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  const [id, setId] = useState(startId);
  const { open, inquiries, maxPhotos = 0 } = useInquiries();
  const inquiry = inquiries.find((q) => q.id === id);
  const sent = useSentPhotos(id, inquiry?.messages.reduce((n, m) => n + (m.photos ?? 0), 0) ?? 0);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<InquiryKind>("bug");
  const [body, setBody] = useState("");
  const [photos, setPhotos] = useState<InquiryPhoto[]>([]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  useFocusEffect(
    useCallback(() => {
      if (!id) return;
      const load = () => loadInquiries().catch(() => {}).finally(() => setLoaded(true));
      void load();
      const timer = setInterval(load, 30_000);
      return () => clearInterval(timer);
    }, [id]),
  );
  useEffect(() => {
    if (inquiry?.unread) readInquiry(inquiry.id).catch(() => {});
  }, [inquiry?.id, inquiry?.unread]);

  const pick = async () => {
    setPicking(true);
    setError(null);
    try {
      const more = await pickInquiryPhotos(maxPhotos - photos.length);
      setPhotos((p) => [...p, ...more].slice(0, maxPhotos));
    } catch (e: any) {
      setError(e?.message ?? "사진을 읽지 못했어요. 다른 사진을 골라 주세요.");
    }
    setPicking(false);
  };
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      if (id) await addToInquiry(id, body.trim(), photos);
      else setId(await sendInquiry(kind, body.trim(), photos));
      setBody("");
      setPhotos([]);
    } catch (e: any) {
      setError(e?.message ?? "보내지 못했어요. 다시 시도해 주세요.");
    }
    setBusy(false);
  };
  // 새 문의는 목록에서 알아볼 수 있게 글이 있어야 하고, 이어 쓸 때는 사진만 보내도 된다
  const canSend = Boolean(body.trim()) || (Boolean(id) && photos.length > 0);
  // 안드로이드는 루트 _layout 이 내비게이션 바만큼 이미 비워 준다
  const bottom = Platform.OS === "ios" && !keyboard ? Math.max(12, insets.bottom) : 12;

  if (id && !inquiry) return <View style={s.empty}>{loaded ? <Text style={s.wait}>문의를 찾지 못했어요.</Text> : <ActivityIndicator color={colors.sub} />}</View>;
  return (
    <KeyboardScreen style={{ backgroundColor: colors.bg }}>
      <ScrollView ref={scroll} style={{ flex: 1 }} onContentSizeChange={() => id && scroll.current?.scrollToEnd({ animated: false })} keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
        {!inquiry && (
          <>
            <View style={[s.message, s.left]}>
              <Text style={s.name}>개발자</Text>
              <View style={[s.bubble, { backgroundColor: colors.card }]}>
                <Text style={s.body}>안녕하세요, 개발자예요. 불편한 점이나 바라는 점을 편하게 적어 주세요.</Text>
              </View>
            </View>
            <Choice<InquiryKind> options={KINDS.map((k) => ({ value: k.key, label: k.label }))} value={kind} onChange={setKind} />
            <Text style={s.meta}>답장은 여기로 와요. 앱 버전과 휴대폰 종류가 함께 가고, 앱에 적은 다른 내용은 보내지 않아요.</Text>
          </>
        )}
        {inquiry?.messages.map((m) => (
          <View key={m.id} style={[s.message, m.who === "user" ? s.right : s.left]}>
            {m.who === "dev" && <Text style={s.name}>개발자</Text>}
            {!!m.photos && (
              <View style={s.photos}>
                {sent.filter((p) => p.messageId === m.id).map((p) => (
                  <Image key={p.id} source={{ uri: p.thumb }} style={s.photo} accessibilityLabel="보낸 사진" />
                ))}
              </View>
            )}
            {!!m.body && (
              <View style={[s.bubble, { backgroundColor: m.who === "user" ? colors.bubble : colors.card }]}>
                <Text selectable style={s.body}>{m.body}</Text>
              </View>
            )}
            <Text style={s.meta}>{inquiryTime(m.createdAt)}</Text>
          </View>
        ))}
        {inquiry && !inquiry.messages.some((m) => m.who === "dev") && <Text style={s.wait}>잘 받았어요. 개발자가 직접 읽고{"\n"}여기로 답할게요.</Text>}
      </ScrollView>
      {open && (
        <View style={[s.composer, { paddingBottom: bottom }]}>
          <ErrorText message={error} />
          {photos.length > 0 && (
            <View style={{ flexDirection: "row", gap: 14, paddingTop: 6 }}>
              {photos.map((p, i) => (
                <View key={i}>
                  <Image source={{ uri: p.thumb }} style={s.picked} accessibilityLabel={`붙인 사진 ${i + 1}`} />
                  <Pressable accessibilityRole="button" accessibilityLabel={`사진 ${i + 1} 빼기`} hitSlop={8} disabled={busy} onPress={() => setPhotos(photos.filter((_, n) => n !== i))} style={s.remove}>
                    <Text style={s.removeText}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          {!id && photos.length > 0 && !body.trim() && <Text style={s.meta}>어떤 상황인지 한 줄만 적어 주세요.</Text>}
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
            {maxPhotos > 0 && (
              <Pressable accessibilityRole="button" accessibilityLabel="사진 붙이기" onPress={pick} disabled={picking || busy || photos.length >= maxPhotos} style={({ pressed }) => [s.add, (pressed || photos.length >= maxPhotos) && { opacity: 0.4 }]}>
                {picking ? <ActivityIndicator color={colors.text} /> : <PhotoIcon />}
              </Pressable>
            )}
            <Input value={body} onChangeText={setBody} maxLength={INQUIRY_MAX} multiline accessibilityLabel={id ? "이어서 쓰기" : "문의 내용"} placeholder={id ? "이어서 쓰기" : "내용 적기"} style={s.input} />
            <Button title="보내기" onPress={send} loading={busy} disabled={!canSend || picking} style={s.send} />
          </View>
        </View>
      )}
    </KeyboardScreen>
  );
}

const PhotoIcon = () => (
  <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke={colors.text} strokeWidth={1.8} strokeLinejoin="round">
    <Rect x={3} y={5} width={18} height={14} rx={2.5} />
    <Circle cx={8.5} cy={10} r={1.5} />
    <Path d="M4 17l5-4 3 2.5 3.5-3.5L20 16" />
  </Svg>
);

const s = StyleSheet.create({
  page: { padding: 20, gap: 18 },
  empty: { flex: 1, backgroundColor: colors.bg, alignItems: "center", paddingTop: 60 },
  message: { maxWidth: "86%", gap: 5 },
  right: { alignSelf: "flex-end", alignItems: "flex-end" },
  left: { alignSelf: "flex-start", alignItems: "flex-start" },
  name: { fontSize: font.small, fontWeight: "700", color: colors.sub },
  bubble: { borderRadius: radius.card, paddingHorizontal: 16, paddingVertical: 12 },
  body: { fontSize: font.body, lineHeight: font.body * 1.47, color: colors.text },
  meta: { fontSize: font.small, lineHeight: font.small * 1.45, color: colors.sub },
  wait: { fontSize: font.body, lineHeight: font.body * 1.47, color: colors.sub, textAlign: "center", marginTop: 6 },
  photos: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, minHeight: 160 },
  // 앱 화면을 찍은 사진은 배경색이 같아 테두리로 구분한다
  photo: { width: 78, height: 160, borderRadius: 10, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  composer: { padding: 12, gap: 10, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.line },
  input: { flex: 1, minWidth: 0, minHeight: size.input, maxHeight: size.input * 2.4, paddingTop: 14, paddingBottom: 14 },
  send: { minHeight: size.input, paddingHorizontal: 14 },
  add: { width: 44, height: size.input, alignItems: "center", justifyContent: "center" },
  picked: { width: 48, height: 98, borderRadius: 10, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  remove: { position: "absolute", top: -8, right: -10, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.text, alignItems: "center", justifyContent: "center" },
  removeText: { color: colors.bg, fontSize: 14, fontWeight: "700" },
});

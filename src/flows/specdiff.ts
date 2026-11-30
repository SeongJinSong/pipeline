import type { AppSpec } from "../integrations/claude.js";

/**
 * PRD 두 버전을 비교해 사람이 읽을 "바뀐 점" 줄 목록을 만든다.
 * 스레드에서 PRD를 고칠 때 전체 PRD를 다시 올리지 않고 이것만 보여준다.
 * 줄 머리: ➕ 추가, ➖ 삭제, ✏️ 변경, ✅ 결정됨(열린 질문이 빠짐)
 */

const VERDICT_KO: Record<AppSpec["advice"]["verdict"], string> = {
  build: "직접 만들기",
  buy: "기존 서비스 쓰기",
  hybrid: "핵심만 만들고 나머지는 기존 서비스",
  drop: "하지 않기",
};

const PLATFORM_KO: Record<AppSpec["platform"], string> = {
  web: "웹(Vercel)",
  toss: "웹(Vercel) + 앱인토스",
};

function listDiff(label: string, prev: string[], next: string[], removedMark = "➖"): string[] {
  const p = new Set(prev);
  const n = new Set(next);
  return [
    ...next.filter((x) => !p.has(x)).map((x) => `➕ ${label}: ${x}`),
    ...prev.filter((x) => !n.has(x)).map((x) => `${removedMark} ${label}: ${x}`),
  ];
}

function keyedDiff<T>(
  label: string,
  prev: T[],
  next: T[],
  key: (x: T) => string,
  show: (x: T) => string,
): string[] {
  const p = new Map(prev.map((x) => [key(x), x]));
  const n = new Map(next.map((x) => [key(x), x]));
  const out: string[] = [];
  for (const [k, x] of n) {
    const old = p.get(k);
    if (!old) out.push(`➕ ${label}: ${show(x)}`);
    else if (show(old) !== show(x)) out.push(`✏️ ${label}: ${show(old)} → ${show(x)}`);
  }
  for (const [k, x] of p) if (!n.has(k)) out.push(`➖ ${label}: ${show(x)}`);
  return out;
}

function changed(label: string, prev: string, next: string): string[] {
  return prev === next ? [] : [`✏️ ${label}: ${prev} → ${next}`];
}

export function specChanges(prev: AppSpec, next: AppSpec): string[] {
  return [
    ...changed("판단", VERDICT_KO[prev.advice.verdict], VERDICT_KO[next.advice.verdict]),
    ...changed("이름", prev.name, next.name),
    ...changed("slug", prev.slug, next.slug),
    ...changed("한 줄 설명", prev.one_liner, next.one_liner),
    ...changed("대상", prev.target_users, next.target_users),
    ...changed("배포", PLATFORM_KO[prev.platform], PLATFORM_KO[next.platform]),
    ...changed(
      "백엔드",
      prev.needs_backend ? "필요" : "없음",
      next.needs_backend ? "필요" : "없음",
    ),
    ...listDiff("기능", prev.core_features, next.core_features),
    ...keyedDiff(
      "페이지",
      prev.pages,
      next.pages,
      (p) => p.path,
      (p) => `\`${p.path}\` ${p.purpose}`,
    ),
    ...keyedDiff(
      "데이터",
      prev.data_model,
      next.data_model,
      (e) => e.entity,
      (e) => `${e.entity}(${e.fields.join(", ")})`,
    ),
    ...listDiff("어려운 부분", prev.advice.hard_parts, next.advice.hard_parts),
    ...keyedDiff(
      "기존 서비스",
      prev.advice.alternatives,
      next.advice.alternatives,
      (a) => a.name,
      (a) => `${a.name} (${a.price})`,
    ),
    // 열린 질문이 빠지면 대개 사람이 결정한 것
    ...listDiff("결정할 것", prev.open_questions, next.open_questions, "✅"),
  ];
}

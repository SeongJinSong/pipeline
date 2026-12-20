/**
 * 에이전트(Claude·Codex)가 쓴 GitHub Markdown 을 Slack mrkdwn 으로 바꾼다.
 * Slack 은 `**굵게**`, `[글자](url)`, `## 제목` 을 모르고 별표가 그대로 보인다 (Evan, 2026-12-20).
 * 코드(``` 블록, `인라인`) 안은 건드리지 않는다. 이미 Slack 형식인 글(`*굵게*`, `<url|글자>`)은 그대로 둔다.
 */
export function toSlackMrkdwn(text: string): string {
  if (!text) return text;
  return text
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => (i % 2 === 1 ? part : convertOutsideFences(part)))
    .join("");
}

function convertOutsideFences(part: string): string {
  return part
    .split(/(`[^`\n]+`)/)
    .map((seg, i) => (i % 2 === 1 ? seg : convertPlain(seg)))
    .join("");
}

function convertPlain(s: string): string {
  return (
    s
      // [글자](https://…) → <https://…|글자>
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "<$2|$1>")
      // ## 제목 → *제목*
      .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, "*$1*")
      // **굵게** / __굵게__ → *굵게*
      .replace(/\*\*([^*\n]+?)\*\*/g, "*$1*")
      .replace(/__([^_\n]+?)__/g, "*$1*")
      // ~~취소~~ → ~취소~
      .replace(/~~([^~\n]+?)~~/g, "~$1~")
      // - 항목 / * 항목 → • 항목 (Slack 은 목록 문법이 없다)
      .replace(/^(\s*)[-*]\s+/gm, "$1• ")
  );
}

/** blocks 안의 mrkdwn 글도 바꾼다 (section·context 의 text) */
export function blocksToSlackMrkdwn(blocks: unknown[] | undefined): unknown[] | undefined {
  if (!blocks) return blocks;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const o = v as Record<string, unknown>;
    if (o.type === "mrkdwn" && typeof o.text === "string") return { ...o, text: toSlackMrkdwn(o.text) };
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = walk(val);
    return out;
  };
  return blocks.map(walk);
}

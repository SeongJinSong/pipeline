import { describe, expect, it } from "vitest";
import { blocksToSlackMrkdwn, toSlackMrkdwn } from "../src/util/mrkdwn.js";

describe("toSlackMrkdwn", () => {
  it("GitHub Markdown 굵게·링크·제목·목록을 Slack 형식으로", () => {
    const md = "## 결과\n- **머지**: PR #21 은 `main` 에 들어갔습니다.\n- [PR #21](https://github.com/a/b/pull/21) ~~취소~~";
    expect(toSlackMrkdwn(md)).toBe("*결과*\n• *머지*: PR #21 은 `main` 에 들어갔습니다.\n• <https://github.com/a/b/pull/21|PR #21> ~취소~");
  });

  it("코드 안과 이미 Slack 형식인 글은 그대로", () => {
    const s = "*굵게* <https://x|링크> `**코드**`\n```\n**그대로**\n- 그대로\n```";
    expect(toSlackMrkdwn(s)).toBe(s);
  });

  it("blocks 의 mrkdwn 글도 바꾼다", () => {
    const b = blocksToSlackMrkdwn([{ type: "section", text: { type: "mrkdwn", text: "**a**" } }, { type: "actions", elements: [{ text: { type: "plain_text", text: "**b**" } }] }]);
    expect(JSON.stringify(b)).toContain('"text":"*a*"');
    expect(JSON.stringify(b)).toContain('"text":"**b**"');
  });
});

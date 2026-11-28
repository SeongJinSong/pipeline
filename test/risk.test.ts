import { describe, expect, it } from "vitest";
import { assessRisk, RISK_LABELS, setupRepoTracking, TRACKING_LABELS } from "../src/flows/tracking.js";

describe("위험도 추정", () => {
  it("DB·인증·결제·비밀값·발송·삭제 단어가 있으면 🔴", () => {
    expect(assessRisk("카카오 로그인 붙여줘").level).toBe("red");
    expect(assessRisk("결제 버튼 추가").level).toBe("red");
    expect(assessRisk("회원 데이터 삭제 기능").reasons).toContain("삭제");
    expect(assessRisk("Stripe payment 연동").level).toBe("red");
  });
  it("문서·오타·테스트 정리만이면 ⚪", () => {
    expect(assessRisk("README 오타 고쳐줘").level).toBe("white");
    expect(assessRisk("테스트 정리").level).toBe("white");
  });
  it("🔴 단어가 섞이면 정리 단어보다 🔴 가 우선", () => {
    expect(assessRisk("로그인 문서 정리").level).toBe("red");
  });
  it("나머지 기능·화면 변경은 🟡", () => {
    expect(assessRisk("버튼 색을 파란색으로").level).toBe("yellow");
    expect(assessRisk("메인 화면에 일정 달력 추가").reasons).toEqual([]);
  });
});

describe("새 앱 레포 준비", () => {
  it("slack-request, risk:red/yellow/white, blocked 라벨을 만든다 (earnandrich 와 같은 색)", async () => {
    const made: Array<{ name: string; color: string }> = [];
    const github = {
      async ensureLabel(_repo: string, name: string, color: string) {
        made.push({ name, color });
      },
    };
    const res = await setupRepoTracking(
      { github, config: { GITHUB_PROJECTS: false } } as unknown as Parameters<typeof setupRepoTracking>[0],
      "me/app",
      "App",
    );
    expect(res.project).toBeNull();
    expect(made.map((l) => l.name)).toEqual(["slack-request", "risk:red", "risk:yellow", "risk:white", "blocked"]);
    expect(made.find((l) => l.name === "risk:red")!.color).toBe(RISK_LABELS.red.color);
    expect(TRACKING_LABELS).toHaveLength(5);
  });
});

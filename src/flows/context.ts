import type { Config } from "../config.js";
import type { ClaudeClient } from "../integrations/claude.js";
import type { GitHub } from "../integrations/github.js";
import type { Vercel } from "../integrations/vercel.js";
import type { AppsInTossClient } from "../integrations/appsintoss.js";
import type { TossConsoleClient } from "../integrations/tossconsole.js";
import type { runCodingAgent } from "../integrations/agent.js";
import type { ReviewRunner } from "../integrations/codex.js";
import type { ToolGrant, ToolScope } from "../integrations/toolserver.js";
import type { ShotCollector } from "../integrations/browser.js";
import type { Store } from "../store.js";
import type { SerialQueue } from "../util/serial.js";

/** Slack 의존성을 흐름(flow) 코드에서 떼어내기 위한 최소 인터페이스 */
export interface Notifier {
  post(channel: string, text: string, opts?: { threadTs?: string; blocks?: unknown[] }): Promise<string>;
  update(channel: string, ts: string, text: string, blocks?: unknown[]): Promise<void>;
  createChannel(name: string, purpose: string): Promise<string>;
  invite(channel: string, userIds: string[]): Promise<void>;
  /** 채널 보관. 같은 이름을 다시 쓸 수 있게 먼저 이름을 바꾼다. */
  archiveChannel(channel: string): Promise<void>;
  /** 메시지 링크 */
  permalink?(channel: string, ts: string): Promise<string | undefined>;
  /** Slack 에 올린 파일 받기 (files:read 필요) */
  download?(url: string): Promise<Buffer>;
  /** 스레드에 이미지 올리기 (files:write 필요). 찍은 휴대폰 화면을 사람이 보게 */
  upload?(channel: string, threadTs: string, files: Array<{ name: string; data: Buffer; title: string }>, comment?: string): Promise<void>;
}

export interface Deps {
  config: Config;
  /** 외부 HTTP (App Store Connect). 시험에서 바꿔 끼운다. 없으면 전역 fetch */
  fetch?: typeof fetch;
  store: Store;
  claude: ClaudeClient;
  github: GitHub;
  vercel: Vercel;
  notifier: Notifier;
  queue: SerialQueue;
  runAgent: typeof runCodingAgent;
  /** 앱인토스 번들 업로드 (없으면 미니앱 단계를 건너뛴다) */
  toss?: AppsInTossClient;
  /** 앱인토스 콘솔 MCP (서버에 등록·로그인돼 있을 때). Slack `@파피 토스 …` 와 키 없는 번들 업로드 */
  tossConsole?: TossConsoleClient;
  /**
   * 리뷰어 페르소나 (두 번째 Slack 앱 + Codex). 둘 다 있을 때만 PR 마다 리뷰 → 파피 수정을 주고받는다.
   * reviewerNotifier 는 리뷰어 앱 토큰으로 글을 올려, Slack 에서 리뷰어가 직접 말하는 것처럼 보인다.
   */
  runReview?: ReviewRunner;
  reviewerNotifier?: Notifier;
  /** 디피 (세 번째 Slack 앱): 디피 앱 토큰으로 글·파일을 올린다. 없으면 디피는 꺼져 있다 */
  designerNotifier?: Notifier;
  /** 봇이 만든 HTML 을 그림으로 (헤드리스 Chromium). 디피 상세페이지 초안, 파피 화면 시안 */
  renderHtml?(html: string, o: { width: number; maxHeight?: number; scale?: number }): Promise<{ data: Buffer; height: number }>;
  /** 코드 수정 에이전트에게 줄 읽기 전용 도구(Slack·GitHub 이슈). 작업마다 grant → 끝나면 revoke */
  agentTools?: { grant(scope: ToolScope): Promise<ToolGrant> };
  /** 에이전트가 browser_screenshot 으로 찍은 화면 (grant 별). 작업이 끝나면 스레드에 올린다 */
  shots?: ShotCollector;
}

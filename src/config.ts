import { resolve } from "node:path";
import { z } from "zod";

const csv = z
  .string()
  .default("")
  .transform((s) =>
    s
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  );

const schema = z.object({
  // Slack (Socket Mode: 공개 URL 없이 맥북/서버 어디서나 실행 가능)
  SLACK_BOT_TOKEN: z.string().startsWith("xoxb-"),
  SLACK_APP_TOKEN: z.string().startsWith("xapp-"),
  /** 코드 변경·배포를 승인할 수 있는 Slack Member ID (Evan, 동업자) */
  SLACK_ALLOWED_USERS: csv,
  /** true 면 워크스페이스 누구나 앱 만들기·코드 수정 요청·배포 가능 (내부 소수 인원용). 레포 연결/삭제는 SLACK_ALLOWED_USERS 만 */
  SLACK_OPEN_ACCESS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** 새 앱 채널 이름 접두어 */
  SLACK_CHANNEL_PREFIX: z.string().default("app-"),

  // Claude
  /** AGENT_RUNNER=sdk 일 때만 필요. claude-cli(기본)는 로컬 Claude Code 로그인을 쓴다 */
  ANTHROPIC_API_KEY: z.string().optional(),
  CLAUDE_MODEL: z.string().default("claude-opus-5-5"),
  /**
   * 코드 수정 실행 방식
   * - claude-cli: 이 머신에 로그인된 Claude Code(구독)로 실행. API 토큰 과금 없음 (맥에서 돌릴 때 권장)
   * - sdk:        Claude Agent SDK + ANTHROPIC_API_KEY (종량제, 서버에서 돌릴 때)
   */
  AGENT_RUNNER: z.enum(["claude-cli", "sdk"]).default("claude-cli"),
  /** claude-cli 러너가 실행할 바이너리 경로 */
  CLAUDE_BIN: z.string().default("claude"),
  /** sdk 러너에서 한 번의 코드 수정 작업에 쓸 수 있는 최대 비용(USD) */
  AGENT_MAX_BUDGET_USD: z.coerce.number().default(10),
  /** 큰 코드 수정을 하위 에이전트로 나눠 병렬로 처리하게 할지 (작은 작업은 에이전트가 혼자 한다, docs/plans/0028) */
  AGENT_PARALLEL: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  /** 새 기능·동작 변경은 현황·추천안을 보여 주고 확인받은 뒤 개발할지 (docs/plans/0029) */
  CHANGE_CONFIRM: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  /**
   * 관리자(SLACK_ALLOWED_USERS)가 요청한 변경을 검사·리비 리뷰 통과 뒤 자동으로 머지·배포할지 (docs/plans/0033).
   * false 면 예전처럼 [배포] 버튼으로만 머지한다. 리비가 꺼져 있으면 true 여도 버튼으로만.
   */
  AUTO_MERGE: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  // GitHub
  GITHUB_TOKEN: z.string().min(1),
  /** 새 앱 레포가 만들어질 owner (개인 계정 또는 org) */
  GITHUB_OWNER: z.string().min(1),
  /**
   * 새 앱마다 GitHub Project 보드를 만들 때 쓰는 토큰 (선택).
   * 개인 계정 Project 는 fine-grained PAT 로 만들 수 없어 classic PAT(scope: project, repo)가 필요하다.
   * 비우면 GITHUB_TOKEN 으로 시도하고, 실패하면 보드 없이 진행한다.
   */
  GITHUB_PROJECT_TOKEN: z.string().optional(),
  /** false 면 GitHub Project 보드를 만들지 않는다 */
  GITHUB_PROJECTS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  GITHUB_PRIVATE_REPOS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  // Vercel
  VERCEL_TOKEN: z.string().min(1),
  VERCEL_TEAM_ID: z.string().optional(),

  // AWS (선택: 백엔드가 필요한 앱만)
  AWS_REGION: z.string().default("ap-northeast-2"),
  /** infra/bootstrap 에서 만든 GitHub Actions OIDC 배포 역할 */
  AWS_DEPLOY_ROLE_ARN: z.string().optional(),
  /** infra/bootstrap 에서 만든 Terraform state 버킷 */
  AWS_TF_STATE_BUCKET: z.string().optional(),

  // 앱 백엔드를 어디에 올릴지 (docs/plans/0008)
  /** ec2 = 기존 EC2(이 봇 서버) + shared-postgres (기본, 추가 비용 없음). lambda = AWS Lambda + DynamoDB (Terraform) */
  APPS_BACKEND: z.enum(["ec2", "lambda"]).default("ec2"),
  /** 앱 API 주소 도메인: https://api-<slug>.<APPS_DOMAIN> (Cloudflare Tunnel) */
  APPS_DOMAIN: z.string().default("earnandrich.co.kr"),
  /**
   * 서버 준비(deploy/apps-setup.sh, Cloudflare Tunnel)가 끝났으면 true. false 면 출시 때 백엔드 코드만 만들고 서버 배포는 건너뛴다.
   */
  APPS_EC2_READY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** 루트로 앱 백엔드를 배포하는 명령 (sudoers 로 이것만 허용). 인자: <slug> <port> <backend 폴더> */
  APPS_DEPLOY_COMMAND: z.string().default("sudo -n /usr/local/sbin/pipeline-app-deploy"),
  /** 앱 상태(집계·가린 로그)를 읽는 명령 (deploy/ops-setup.sh 가 설치, docs/plans/0032). 인자: stats <slug> | logs <slug> <분> <줄 수> */
  APPS_OPS_COMMAND: z.string().default("sudo -n /usr/local/sbin/pipeline-app-ops"),
  /** 앱 백엔드 포트는 APPS_PORT_BASE + 앱 id */
  APPS_PORT_BASE: z.coerce.number().int().default(4100),

  // 휴대폰 앱 출시 준비 (선택, docs/plans/0022). 파피가 앱 레포 Secrets 로 복사한다
  /** expo.dev 로봇 토큰. 없으면 `앱 출시 준비` 를 시작하지 않는다 */
  EXPO_TOKEN: z.string().optional().or(z.literal("").transform(() => undefined)),
  /** 새 Expo 프로젝트를 만들 계정 (app.json 에 owner 가 있으면 그것) */
  EXPO_ACCOUNT: z.string().default("ohusai"),
  /** 구글 서비스 계정 키 JSON 파일 경로 (600). 없으면 안드로이드만 막힌다 */
  GOOGLE_PLAY_KEY_FILE: z.string().optional().or(z.literal("").transform(() => undefined)),

  // App Store Connect API (선택, docs/plans/0025). 스토어 정보 반영·빌드 선택에 쓴다
  /** `키ID:발급자ID` 목록 (쉼표). 키 파일은 ASC_KEY_DIR/AuthKey_<키ID>.p8 (pipeline 소유, 600). 앱마다 그 앱을 볼 수 있는 키를 고른다 */
  ASC_KEYS: csv,
  ASC_KEY_DIR: z.string().default("/home/pipeline/asc"),
  /** 심사 연락처 전화번호 (App Store Connect 심사 정보에 필수, 공개되지 않음). 레포에는 넣지 않는다 */
  ASC_REVIEW_PHONE: z.string().optional().or(z.literal("").transform(() => undefined)),
  /** 심사 상태 확인 주기(분, docs/plans/0027). 0 이면 끈다 */
  ASC_REVIEW_POLL_MINUTES: z.coerce.number().int().min(0).default(30),

  // 새 앱 약관·개인정보처리방침에 들어가는 사업자 정보 (docs/plans/0023). 비밀값 아님, 약관에 공개된다.
  // `/newapp` 때 앱 레포 legal.json 으로 복사된다. 없으면 [상호] 같은 자리표시자로 남는다
  LEGAL_COMPANY: z.string().optional().or(z.literal("").transform(() => undefined)),
  LEGAL_OWNER: z.string().optional().or(z.literal("").transform(() => undefined)),
  LEGAL_EMAIL: z.string().optional().or(z.literal("").transform(() => undefined)),

  // 앱인토스 (선택: 토스 미니앱으로 내는 앱)
  /** 앱인토스 콘솔 워크스페이스 → '키' 메뉴에서 발급한 API 키. 없으면 번들 업로드를 건너뛴다 */
  APPS_IN_TOSS_API_KEY: z.string().optional(),
  /** true 면 PR마다 테스트 번들을 올려 토스앱 테스트 링크를 스레드에 남긴다 (출시는 콘솔에서 사람이) */
  APPS_IN_TOSS_PR_UPLOADS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /**
   * true 면 서버 Claude Code 에 등록·로그인된 앱인토스 콘솔 MCP 를 쓴다: Slack `@파피 토스 …` 콘솔 작업,
   * API 키가 없을 때 번들 업로드. 등록·로그인은 deploy/README '앱인토스 콘솔 MCP'.
   */
  TOSS_CONSOLE_MCP: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  /** 봇을 부르는 한글 이름 (쉼표 구분). `@파피 …`, `파피야 …` 로 시작하는 채널 메시지를 멘션처럼 받는다 */
  BOT_CALL_NAMES: z
    .string()
    .default("파피")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),

  // 리뷰어 (선택: 두 번째 Slack 앱 + Codex). 토큰 두 개가 다 있으면 켜진다. docs/REVIEWER.md
  /** 리뷰어 Slack 앱의 Bot User OAuth Token */
  REVIEWER_SLACK_BOT_TOKEN: z.string().startsWith("xoxb-").optional().or(z.literal("").transform(() => undefined)),
  /** 리뷰어 Slack 앱의 App-Level Token (connections:write) */
  REVIEWER_SLACK_APP_TOKEN: z.string().startsWith("xapp-").optional().or(z.literal("").transform(() => undefined)),
  /** 리뷰어가 실행할 Codex CLI */
  CODEX_BIN: z.string().default("codex"),
  /** 비우면 ~/.codex/config.toml 의 기본 모델 */
  CODEX_MODEL: z.string().optional(),
  /** 리뷰 → 파피 자동 수정을 몇 번까지 주고받을지 (사람이 다시 요청하면 처음부터) */
  REVIEW_MAX_ROUNDS: z.coerce.number().int().min(0).max(5).default(2),
  /** 리뷰어(리비)를 부르는 한글 이름 (쉼표 구분). `리비야 봐줘` 처럼 쓰면 멘션처럼 받는다 */
  REVIEWER_CALL_NAMES: z
    .string()
    .default("리비,리뷰어")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),

  // 디피 (선택: 세 번째 Slack 앱). 스토리 → 상세페이지 초안. 토큰 두 개가 다 있으면 켜진다. docs/DESIGNER.md
  /** 디피 Slack 앱의 Bot User OAuth Token */
  DESIGNER_SLACK_BOT_TOKEN: z.string().startsWith("xoxb-").optional().or(z.literal("").transform(() => undefined)),
  /** 디피 Slack 앱의 App-Level Token (connections:write) */
  DESIGNER_SLACK_APP_TOKEN: z.string().startsWith("xapp-").optional().or(z.literal("").transform(() => undefined)),
  /** 디피를 부르는 한글 이름 (쉼표 구분). `디피야 …` 로 시작하면 멘션처럼 받는다 */
  DESIGNER_CALL_NAMES: z
    .string()
    .default("디피")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),

  /** /newapp 진행 상황을 남길 채널 ID (없으면 요청자 DM) */
  SLACK_LAUNCH_CHANNEL: z.string().optional(),

  /**
   * 스크린샷용 헤드리스 Chromium 실행 파일 (docs/plans/0011). 비우면 playwright-core 가 받아 둔 것
   * (~/.cache/ms-playwright, deploy/update.sh 가 설치)을 쓴다.
   */
  BROWSER_EXECUTABLE: z.string().optional().or(z.literal("").transform(() => undefined)),

  // 로컬 경로
  // 절대경로로 바꿔 둔다: 상대경로면 하위 프로세스(예: codex --cd)가 자기 cwd 기준으로 다시 풀어 엉뚱한 곳을 찾는다
  DATA_DIR: z.string().default("./data").transform((p) => resolve(p)),
  WORKSPACE_DIR: z.string().default("./workspaces").transform((p) => resolve(p)),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`환경변수 설정이 올바르지 않습니다 (.env.example 참고):\n${lines.join("\n")}`);
  }
  if (parsed.data.AGENT_RUNNER === "sdk" && !parsed.data.ANTHROPIC_API_KEY) {
    throw new Error("AGENT_RUNNER=sdk 에는 ANTHROPIC_API_KEY 가 필요해요. 로컬 Claude Code 를 쓰려면 AGENT_RUNNER=claude-cli");
  }
  return parsed.data;
}

export const reviewerEnabled = (c: Config) => Boolean(c.REVIEWER_SLACK_BOT_TOKEN && c.REVIEWER_SLACK_APP_TOKEN);

export const designerEnabled = (c: Config) => Boolean(c.DESIGNER_SLACK_BOT_TOKEN && c.DESIGNER_SLACK_APP_TOKEN);

export const awsEnabled = (c: Config) => Boolean(c.AWS_DEPLOY_ROLE_ARN && c.AWS_TF_STATE_BUCKET);

/** 새 앱의 백엔드를 어디에 만들지. lambda 인데 AWS 설정이 없으면 만들 수 없다(null). */
export function backendTarget(c: Config): "ec2" | "lambda" | null {
  if (c.APPS_BACKEND === "ec2") return "ec2";
  return awsEnabled(c) ? "lambda" : null;
}

export const appApiUrl = (c: Pick<Config, "APPS_DOMAIN">, slug: string) => `https://api-${slug}.${c.APPS_DOMAIN}`;

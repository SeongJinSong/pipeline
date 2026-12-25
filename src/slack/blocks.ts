import type { ChangePlan } from "../flows/propose.js";
import type { AppSpec } from "../integrations/claude.js";
import type { AppRecord, ChangeRecord } from "../store.js";
import type { ConsoleAction } from "../integrations/tossconsole.js";

export const ACTION_APPROVE = "change_approve";
export const ACTION_REJECT = "change_reject";
export const ACTION_PROPOSAL_GO = "proposal_go";
export const ACTION_PROPOSAL_STOP = "proposal_stop";
export const ACTION_DELETE = "app_delete";
export const ACTION_DRAFT_LAUNCH = "draft_launch";
export const ACTION_DRAFT_CANCEL = "draft_cancel";
export const ACTION_DRAFT_SHOW = "draft_show";
export const ACTION_TOSS_RUN = "toss_console_run";
export const ACTION_IDEA_CONFIRM = "idea_confirm";
export const ACTION_IDEA_DECLINE = "idea_decline";
export const ACTION_TOSS_CANCEL = "toss_console_cancel";
export const ACTION_IOS_BUILD = "ios_build_run";
export const ACTION_IOS_BUILD_CANCEL = "ios_build_cancel";
export const ACTION_APP_SETUP = "app_setup_run";
export const ACTION_APP_SETUP_CANCEL = "app_setup_cancel";
export const ACTION_FIRST_IOS_DONE = "first_ios_done";
export const ACTION_RELEASE_FIX = "release_fix_run";
export const ACTION_STORE_DRAFT = "store_draft_run";
export const ACTION_STORE_SYNC = "store_sync_run";
export const ACTION_STORE_BUILD = "store_build_pick";
export const ACTION_REVIEW_SUBMIT = "store_review_submit";
export const ACTION_REVIEW_CANCEL = "store_review_cancel";
export const ACTION_REVIEW_RELEASE = "store_review_release";
export const ACTION_REVIEW_SWAP = "store_review_swap";
export const ACTION_BUNDLE_GO = "bundle_go";
export const ACTION_BACKEND_DEPLOY = "backend_deploy_run";
export const ACTION_BACKEND_DEPLOY_CANCEL = "backend_deploy_cancel";

const section = (text: string) => ({
  type: "section",
  text: { type: "mrkdwn", text: text.slice(0, 2900) },
});

const VERDICT: Record<AppSpec["advice"]["verdict"], string> = {
  build: "🛠 직접 만드는 게 좋아요",
  buy: "🛒 기존 서비스를 쓰는 게 나아요",
  hybrid: "🧩 핵심만 만들고 어려운 부분은 기존 서비스",
  drop: "✋ 하지 않는 게 나을 수 있어요",
};

export function adviceBlocks(advice: AppSpec["advice"]): unknown[] {
  const alts = advice.alternatives.map(
    (a) =>
      `• ${a.url ? `<${a.url}|${a.name}>` : `*${a.name}*`}: ${a.what} (${a.price})`,
  );
  return [
    section(`*${VERDICT[advice.verdict]}*\n${advice.summary}`),
    ...(alts.length
      ? [section(`*쓸 만한 기존 서비스*\n${alts.join("\n")}`)]
      : []),
    ...(advice.hard_parts.length
      ? [
          section(
            `*어려운 부분*\n${advice.hard_parts.map((h) => `• ${h}`).join("\n")}`,
          ),
        ]
      : []),
    { type: "divider" },
  ];
}

export function specBlocks(spec: AppSpec): unknown[] {
  return [
    section(`*${spec.name}* — ${spec.one_liner}\n_대상: ${spec.target_users}_`),
    section(
      `*핵심 기능*\n${spec.core_features.map((f) => `• ${f}`).join("\n")}`,
    ),
    section(
      `*페이지*\n${spec.pages.map((p) => `• \`${p.path}\` ${p.purpose}`).join("\n")}`,
    ),
    section(
      `*백엔드*: ${spec.needs_backend ? "필요 (기존 EC2 + 공용 Postgres)" : "없음 (Vercel만)"}\n` +
        `*배포*: ${spec.platform === "toss" ? "웹(Vercel) + 앱인토스(토스 미니앱)" : "웹(Vercel)"}`,
    ),
    ...(spec.open_questions.length
      ? [
          section(
            `*결정이 필요한 것*\n${spec.open_questions.map((q) => `• ${q}`).join("\n")}`,
          ),
        ]
      : []),
  ];
}

export function changeBlocks(args: {
  change: ChangeRecord;
  summary: string;
  prUrl: string;
  previewUrl: string | null;
  previewState: string;
  costUsd: number;
}): unknown[] {
  const preview = args.previewUrl
    ? `<${args.previewUrl}|프리뷰 열기>`
    : args.previewState === "NONE"
      ? "머지하면 자동 배포"
      : `프리뷰 ${args.previewState === "TIMEOUT" ? "대기 시간 초과" : args.previewState}`;
  return [
    section(args.summary || "작업을 마쳤어요."),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `<${args.prUrl}|PR #${args.change.pr_number}> · ${preview} · 토큰 환산 $${args.costUsd.toFixed(2)} · 스레드에 답하면 이어서 수정`,
        },
      ],
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: ACTION_APPROVE,
          style: "primary",
          text: { type: "plain_text", text: "🚀 배포 (머지)" },
          value: String(args.change.id),
          confirm: {
            title: { type: "plain_text", text: "프로덕션에 배포할까요?" },
            text: {
              type: "mrkdwn",
              text: "PR을 main에 머지하면 Vercel(및 AWS 백엔드)이 바로 배포돼요.",
            },
            confirm: { type: "plain_text", text: "배포" },
            deny: { type: "plain_text", text: "취소" },
          },
        },
        {
          type: "button",
          action_id: ACTION_REJECT,
          style: "danger",
          text: { type: "plain_text", text: "닫기" },
          value: String(args.change.id),
        },
      ],
    },
  ];
}

/** "배포해줘" 처럼 말로 요청했을 때 다시 띄우는 [배포] 버튼 (말만으로는 머지하지 않는다, docs/plans/0012) */
export function deployOfferBlocks(args: { change: ChangeRecord; prUrl: string; previewUrl: string | null }): unknown[] {
  const blocks = changeBlocks({
    change: args.change,
    summary: `<${args.prUrl}|PR #${args.change.pr_number}> 을 배포할까요? 아래 [배포] 를 누르면 main 에 머지되고 운영에 올라가요.`,
    prUrl: args.prUrl,
    previewUrl: args.previewUrl,
    previewState: args.previewUrl ? "READY" : "NONE",
    costUsd: args.change.cost_usd ?? 0,
  });
  // 비용·이어서 수정 안내 줄은 빼고 버튼만
  return [blocks[0], blocks[2]];
}

export function deleteConfirmBlocks(app: AppRecord): unknown[] {
  if (app.connected) {
    return [
      section(`*${app.name}* 은 연결한 기존 레포라 \`${app.repo}\` 와 배포는 건드리지 않고 *이 채널과의 연결만* 끊어요.`),
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: ACTION_DELETE,
            text: { type: "plain_text", text: "🔌 연결 끊기" },
            value: String(app.id),
          },
        ],
      },
    ];
  }
  const items = [
    `• GitHub 레포 \`${app.repo}\` *삭제* (되돌릴 수 없어요)`,
    app.vercel_project_id ? "• Vercel 프로젝트 *삭제*" : null,
    app.slack_channel_id
      ? `• <#${app.slack_channel_id}> 채널 *보관* (기록은 남아요)`
      : null,
    app.needs_backend ? "• ⚠️ AWS 백엔드는 자동으로 지워지지 않아요" : null,
  ].filter(Boolean);
  return [
    section(
      `*${app.name}* (\`${app.slug}\`, ${app.status}) 을(를) 지울까요?\n${items.join("\n")}`,
    ),
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: ACTION_DELETE,
          style: "danger",
          text: { type: "plain_text", text: "🗑 삭제" },
          value: String(app.id),
          confirm: {
            title: { type: "plain_text", text: "정말 지울까요?" },
            text: {
              type: "mrkdwn",
              text: `\`${app.repo}\` 레포와 Vercel 프로젝트가 영구 삭제돼요.`,
            },
            confirm: { type: "plain_text", text: "삭제" },
            deny: { type: "plain_text", text: "취소" },
          },
        },
      ],
    },
  ];
}

/** PRD 스레드의 PRD 카드: 스펙 + [🚀 이대로 출시] [접기] */
/** 전체 PRD 카드. 스레드 맨 위에 한 번 올리고, 고칠 때마다 이 메시지를 최신 버전으로 바꿔 둔다. */
export function draftBlocks(spec: AppSpec, draftId: number, opts: { version: number }): unknown[] {
  return [
    section(`📋 *PRD v${opts.version}*`),
    ...adviceBlocks(spec.advice),
    ...specBlocks(spec),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text:
            spec.advice.verdict === "buy" || spec.advice.verdict === "drop"
              ? "이 스레드에 답하면 같이 더 따져보거나 방향을 바꿀 수 있어요. 그래도 만들겠다면 출시를 눌러주세요."
              : "이 스레드에 답하면 PRD를 고쳐요 (질문해도 돼요). 고친 내용은 바뀐 점만 보여드리고, 이 메시지는 늘 최신 PRD로 바꿔 둘게요.",
        },
      ],
    },
    draftActions(draftId, false),
  ];
}

/**
 * 스레드에서 PRD를 고친 뒤의 답: 대화하듯 답 + 바뀐 점만. 전체 PRD는 다시 올리지 않는다.
 * changes 가 비면 스펙은 그대로라 답만 보낸다.
 */
export function revisionBlocks(
  draftId: number,
  opts: { reply: string; changes: string[]; from: number; to: number },
): unknown[] {
  if (!opts.changes.length) return [section(opts.reply)];
  const shown = opts.changes.slice(0, 15);
  const more = opts.changes.length - shown.length;
  return [
    section(opts.reply),
    section(
      `*바뀐 점* (PRD v${opts.from} → v${opts.to})\n${shown.join("\n")}${more > 0 ? `\n…외 ${more}개` : ""}`,
    ),
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: "스레드 맨 위 PRD 메시지를 최신 버전으로 바꿔 뒀어요." }],
    },
    draftActions(draftId, true),
  ];
}

function draftActions(draftId: number, showFull: boolean): unknown {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: ACTION_DRAFT_LAUNCH,
        style: "primary",
        text: { type: "plain_text", text: "🚀 이대로 출시" },
        value: String(draftId),
        confirm: {
          title: { type: "plain_text", text: "이 PRD로 출시할까요?" },
          text: {
            type: "mrkdwn",
            text: "GitHub 레포, Slack 채널, Vercel 프로젝트를 만들고 MVP 구현을 시작해요.",
          },
          confirm: { type: "plain_text", text: "출시" },
          deny: { type: "plain_text", text: "취소" },
        },
      },
      ...(showFull
        ? [
            {
              type: "button",
              action_id: ACTION_DRAFT_SHOW,
              text: { type: "plain_text", text: "📋 전체 PRD 보기" },
              value: String(draftId),
            },
          ]
        : []),
      {
        type: "button",
        action_id: ACTION_DRAFT_CANCEL,
        text: { type: "plain_text", text: "접기" },
        value: String(draftId),
      },
    ],
  };
}

/** 앱인토스 콘솔에서 바뀌는 작업: 계획 + [실행]/[취소] */
export function tossOpBlocks(opId: string, answer: string, actions: ConsoleAction[]): unknown[] {
  const list = actions.map((a) => `• \`${a.tool}\` ${a.summary}`).join("\n");
  return [
    ...(answer ? [section(answer)] : []),
    section(`*실행하면 콘솔에서 이 작업을 해요*\n${list}`),
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: ACTION_TOSS_RUN,
          style: "primary",
          text: { type: "plain_text", text: "실행" },
          value: opId,
          confirm: {
            title: { type: "plain_text", text: "앱인토스 콘솔에서 실행할까요?" },
            text: { type: "mrkdwn", text: "연결된 토스 계정 권한으로 콘솔이 바뀌어요. 검토 요청처럼 되돌리기 어려운 작업일 수 있어요." },
            confirm: { type: "plain_text", text: "실행" },
            deny: { type: "plain_text", text: "취소" },
          },
        },
        {
          type: "button",
          action_id: ACTION_TOSS_CANCEL,
          text: { type: "plain_text", text: "취소" },
          value: opId,
        },
      ],
    },
  ];
}

/** 앱 채널 밖 멘션: PRD 를 만들지 먼저 묻는다 */
export function ideaConfirmBlocks(id: string, idea: string, opts: { console: boolean }): unknown[] {
  const quoted = idea.slice(0, 500).replace(/\n/g, "\n> ");
  const other = [
    "앱 아이디어가 아니라면 [아니요]를 눌러 주세요.",
    opts.console ? "앱인토스 콘솔 확인은 `@파피 콘솔 …`" : null,
    "만든 앱 목록은 `/myapps`",
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    section(`이 내용을 새 앱 아이디어로 보고 PRD를 만들까요?\n> ${quoted}`),
    { type: "context", elements: [{ type: "mrkdwn", text: other }] },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: ACTION_IDEA_CONFIRM,
          style: "primary",
          text: { type: "plain_text", text: "📝 PRD 만들기" },
          value: id,
        },
        {
          type: "button",
          action_id: ACTION_IDEA_DECLINE,
          text: { type: "plain_text", text: "아니요" },
          value: id,
        },
      ],
    },
  ];
}

/** 개발 전 추천안: 현재 상황 → 추천 → 다른 방법, [이대로 개발] [그만두기] (docs/plans/0029) */
export function proposalBlocks(id: number, plan: ChangePlan, head?: string): unknown[] {
  const list = (items: string[]) => items.map((i) => `• ${i}`).join("\n");
  const intro = [head, plan.reply].filter(Boolean).join("\n");
  return [
    ...(intro ? [section(intro)] : []),
    section(`*현재*\n${plan.current}`),
    section(`*추천*\n${plan.recommendation}`),
    ...(plan.notes.length ? [section(`*알아 두실 점*\n${list(plan.notes)}`)] : []),
    ...(plan.alternatives.length ? [section(`*다른 방법*\n${list(plan.alternatives)}`)] : []),
    { type: "context", elements: [{ type: "mrkdwn", text: "바꾸고 싶은 게 있으면 이 스레드에 답해 주세요. 추천안을 고쳐서 다시 보여 드려요." }] },
    {
      type: "actions",
      elements: [
        { type: "button", action_id: ACTION_PROPOSAL_GO, style: "primary", text: { type: "plain_text", text: "이대로 개발" }, value: String(id) },
        { type: "button", action_id: ACTION_PROPOSAL_STOP, text: { type: "plain_text", text: "그만두기" }, value: String(id) },
      ],
    },
  ];
}

/** iOS 빌드 확인: main 의 버전·최근 커밋을 보여 주고 [빌드]/[취소] */
/** 앱 빌드 대상 하나 (iOS·Android). src/flows/iosbuild.ts 의 BUILD_TARGETS */
export interface BuildChoice {
  key: string;
  label: string;
  available: boolean;
  /** 못 고르는 이유 (워크플로 없음·이미 빌드 중) */
  note?: string;
  /** 같은 워크플로를 쓰는 대상 묶음 ([모두] 는 묶음마다 하나) */
  group?: string;
  /** 빌드가 아니라 [모두] 에 넣지 않는다 (EAS 업데이트) */
  solo?: boolean;
  /** 누르기 전에 띄울 확인 창 문구 */
  confirm?: string;
}

/**
 * 앱 빌드 고르기 카드 (docs/plans/0016, 0018). 고를 수 있는 대상마다 버튼, 둘 이상이면 [모두].
 * action_id 는 한 actions 블록 안에서 달라야 해서 `ios_build_run:<대상>` 으로 붙인다.
 */
export function iosBuildBlocks(id: string, info: { repo: string; version?: string; commits: string[]; choices?: BuildChoice[] }): unknown[] {
  const choices = info.choices ?? [{ key: "ios", label: "🍎 iOS → TestFlight", available: true }];
  const ready = choices.filter((c) => c.available);
  const lines = [
    `*앱 빌드* (${info.repo}, main${info.version ? `, 버전 ${info.version}` : ""})`,
    info.commits.length ? `최근 커밋:\n${info.commits.map((c) => `• \`${c}\``).join("\n")}` : "",
  ].filter(Boolean);
  const notes = choices.filter((c) => !c.available && c.note).map((c) => `${c.label}: ${c.note}`);
  const buttons = ready.map((c, i) => ({
    type: "button",
    action_id: `${ACTION_IOS_BUILD}:${c.key}`,
    ...(i === 0 ? { style: "primary" } : {}),
    text: { type: "plain_text", text: c.label },
    value: `${id}:${c.key}`,
    ...(c.confirm
      ? {
          confirm: {
            title: { type: "plain_text", text: c.label.slice(0, 100) },
            text: { type: "mrkdwn", text: c.confirm },
            confirm: { type: "plain_text", text: "올리기" },
            deny: { type: "plain_text", text: "취소" },
          },
        }
      : {}),
  }));
  if (new Set(ready.filter((c) => !c.solo).map((c) => c.group ?? c.key)).size > 1) {
    buttons.push({ type: "button", action_id: `${ACTION_IOS_BUILD}:all`, text: { type: "plain_text", text: "모두 빌드" }, value: `${id}:all` });
  }
  return [
    section(lines.join("\n")),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: [
            "main 에 합쳐진 코드만 빌드해요. 테스트 배포(TestFlight·Play 내부 테스트·폰 설치용 APK)까지만 만들고, 스토어 정식 출시는 사람이 해요.",
            ...(choices.some((c) => c.key === "ota" && c.available)
              ? ["⚡ EAS 업데이트는 새로 빌드하지 않고 이미 깔린 앱에 화면·로직 코드만 보내요 (1~3분). 권한·네이티브 라이브러리가 바뀌었으면 빌드가 필요해요."]
              : []),
            ...notes,
          ].join("\n"),
        },
      ],
    },
    {
      type: "actions",
      elements: [...buttons, { type: "button", action_id: ACTION_IOS_BUILD_CANCEL, text: { type: "plain_text", text: "취소" }, value: id }],
    },
  ];
}

/** 앱 출시 준비 카드 (docs/plans/0022). 값에 앱 id 와 대상만 있어 봇이 재시작돼도 눌린다 */
export function appSetupBlocks(
  appId: number,
  info: { repo: string; name: string; expo: string; bundleId?: string; packageName?: string; targets: Array<{ key: "ios" | "android"; blocked?: string }> },
): unknown[] {
  const names = { ios: "🍎 iOS", android: "🤖 안드로이드" };
  const ready = info.targets.filter((t) => !t.blocked);
  const keys = [...ready.map((t) => ({ key: t.key as string, text: names[t.key] })), ...(ready.length > 1 ? [{ key: "all", text: "모두" }] : [])];
  const blocked = info.targets.filter((t) => t.blocked).map((t) => `⚠️ ${names[t.key]}: ${t.blocked}`);
  return [
    section(
      [
        `*앱 출시 준비* (${info.repo})`,
        `• 앱 이름: ${info.name}`,
        `• iOS 번들 ID: ${info.bundleId ? `\`${info.bundleId}\`` : "없음"}`,
        `• 안드로이드 패키지: ${info.packageName ? `\`${info.packageName}\`` : "없음"}`,
        `• Expo 프로젝트: \`${info.expo}\``,
      ].join("\n"),
    ),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: ["번들 ID 와 패키지 이름은 스토어에 한 번 올리면 바꿀 수 없어요. 누르면 레포 Secrets 에 키를 넣고 Expo 프로젝트와 설정 PR 을 만들어요.", ...blocked].join("\n"),
        },
      ],
    },
    {
      type: "actions",
      elements: [
        ...keys.map((k, i) => ({
          type: "button",
          action_id: `${ACTION_APP_SETUP}:${k.key}`,
          ...(i === 0 ? { style: "primary" } : {}),
          text: { type: "plain_text", text: `${k.text} 준비 시작` },
          value: `${appId}:${k.key}`,
        })),
        { type: "button", action_id: ACTION_APP_SETUP_CANCEL, text: { type: "plain_text", text: "취소" }, value: String(appId) },
      ],
    },
  ];
}

/** 첫 iOS 빌드 안내와 [완료] (docs/plans/0022) */
export function firstIosBuildBlocks(appId: number, [prepare, build]: string[]): unknown[] {
  return [
    section(
      "*첫 iOS 빌드는 맥에서 한 번* 실행해 주세요. 애플 로그인을 물으면 이 앱을 낼 개발자 계정으로 로그인해요. 인증서와 제출 키는 EAS 에 저장되고, App Store Connect 앱도 이때 만들어져요.",
    ),
    section(`*1.* 터미널에 붙여 넣어 앱 코드를 받아요.\n\`\`\`${prepare}\`\`\``),
    section(`*2.* 끝나면 같은 창에서 빌드해요.\n\`\`\`${build}\`\`\``),
    { type: "context", elements: [{ type: "mrkdwn", text: "TestFlight 제출까지 끝나면 [완료] 를 눌러 주세요. 다음 빌드부터는 Slack 버튼으로 돼요." }] },
    {
      type: "actions",
      elements: [{ type: "button", action_id: ACTION_FIRST_IOS_DONE, style: "primary", text: { type: "plain_text", text: "완료" }, value: String(appId) }],
    },
  ];
}

/** 출시 필수 기능 점검표 (docs/plans/0023). 빠진 게 있을 때만 버튼. 값은 앱 id */
export function releaseCheckBlocks(appId: number, text: string, withButton: boolean): unknown[] {
  return [
    section(text),
    ...(withButton
      ? [
          {
            type: "actions",
            elements: [{ type: "button", action_id: ACTION_RELEASE_FIX, text: { type: "plain_text", text: "빠진 필수 기능 만들기" }, value: String(appId) }],
          },
        ]
      : []),
  ];
}

/**
 * App Store 제출 준비 점검표 (docs/plans/0024·0025). 초안으로 고칠 게 있으면 [스토어 정보 초안 만들기],
 * 반영할 준비가 됐으면 [App Store Connect 에 반영] (확인 창). 값은 앱 id
 */
export function storeCheckBlocks(appId: number, text: string, o: { draft: boolean; sync?: boolean }): unknown[] {
  const elements = [
    ...(o.draft ? [{ type: "button", action_id: ACTION_STORE_DRAFT, text: { type: "plain_text", text: "스토어 정보 초안 만들기" }, value: String(appId) }] : []),
    ...(o.sync
      ? [
          {
            type: "button",
            action_id: ACTION_STORE_SYNC,
            ...(o.draft ? {} : { style: "primary" }),
            text: { type: "plain_text", text: "App Store Connect 에 반영" },
            value: String(appId),
            confirm: {
              title: { type: "plain_text", text: "App Store Connect 에 반영할까요?" },
              text: { type: "mrkdwn", text: "레포 main 의 `store/` 내용으로 스토어 문구·카테고리·연령 등급·심사 정보·스크린샷을 덮어써요. 심사 제출은 하지 않아요." },
              confirm: { type: "plain_text", text: "반영" },
              deny: { type: "plain_text", text: "취소" },
            },
          },
        ]
      : []),
  ];
  return [section(text), ...(elements.length ? [{ type: "actions", elements }] : [])];
}

/** 반영 결과와 빌드 고르기 (docs/plans/0025). 값은 storesync.buildValue */
export function storeBuildBlocks(text: string, builds: Array<{ number: string; version: string; uploaded: string; value: string }>, current?: string): unknown[] {
  return [
    section(text),
    ...(builds.length
      ? [
          {
            type: "actions",
            elements: builds.slice(0, 5).map((b, i) => ({
              type: "button",
              action_id: `${ACTION_STORE_BUILD}:${i}`,
              ...(i === 0 && b.number !== current ? { style: "primary" } : {}),
              text: { type: "plain_text", text: `${b.version ? `${b.version} ` : ""}(${b.number})${b.number === current ? " ✓" : ""}`.slice(0, 70) },
              value: b.value,
            })),
          },
          { type: "context", elements: [{ type: "mrkdwn", text: builds.slice(0, 5).map((b) => `빌드 ${b.number}: ${b.uploaded} UTC 업로드`).join(" · ") }] },
        ]
      : [{ type: "context", elements: [{ type: "mrkdwn", text: "처리가 끝난 빌드가 없어요. `@파피 iOS 빌드해줘` 로 빌드를 낸 뒤 다시 눌러 주세요." }] }]),
  ];
}

const confirmDialog = (title: string, text: string, ok: string) => ({
  title: { type: "plain_text", text: title },
  text: { type: "mrkdwn", text },
  confirm: { type: "plain_text", text: ok },
  deny: { type: "plain_text", text: "닫기" },
});

/** 제출 전 검사 결과와 [심사 제출] (docs/plans/0027). value 가 없으면 버튼 없이 */
export function reviewSubmitBlocks(text: string, value?: string): unknown[] {
  return [
    section(text),
    ...(value
      ? [
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: ACTION_REVIEW_SUBMIT,
                style: "primary",
                text: { type: "plain_text", text: "심사 제출" },
                value,
                confirm: confirmDialog("애플 심사에 제출할까요?", "지금 App Store Connect 에 있는 문구·스크린샷·빌드 그대로 애플 심사에 보내요. 심사 중에는 내용을 고칠 수 없어요 (취소는 [제출 취소]).", "제출"),
              },
            ],
          },
        ]
      : []),
  ];
}

/** 심사 상태 알림과 [제출 취소]·[출시] (docs/plans/0027). 값은 store_reviews id */
export function reviewStatusBlocks(text: string, o: { cancel?: string; release?: string }): unknown[] {
  const elements = [
    ...(o.release
      ? [
          {
            type: "button",
            action_id: ACTION_REVIEW_RELEASE,
            style: "primary",
            text: { type: "plain_text", text: "출시" },
            value: o.release,
            confirm: confirmDialog("App Store 에 출시할까요?", "누르면 몇 시간 안에 모든 사람이 App Store 에서 받을 수 있어요. 되돌리려면 판매 중단을 해야 해요.", "출시"),
          },
        ]
      : []),
    ...(o.cancel
      ? [
          {
            type: "button",
            action_id: ACTION_REVIEW_CANCEL,
            style: "danger",
            text: { type: "plain_text", text: "제출 취소" },
            value: o.cancel,
            confirm: confirmDialog("심사 제출을 취소할까요?", "애플 심사 대기열에서 빠져요. 다시 제출하면 처음부터 기다려요.", "취소하기"),
          },
        ]
      : []),
  ];
  return [section(text), ...(elements.length ? [{ type: "actions", elements }] : [])];
}

export const settledNote = (text: string): unknown[] => [section(text)];

/** 백엔드 운영 배포 확인 카드 (docs/plans/0019) */
export function backendDeployBlocks(id: string, info: { repo: string; slug: string; port: number; commits: string[] }): unknown[] {
  return [
    section(
      [
        `*백엔드 운영 배포* (${info.repo} main → 서버 \`app-${info.slug}\`, 포트 ${info.port})`,
        `최근 커밋:\n${info.commits.map((c) => `• \`${c}\``).join("\n")}`,
      ].join("\n"),
    ),
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: "마이그레이션 → 재시작 → /health 확인. 실패하면 이전 버전으로 되돌려요 (DB 마이그레이션은 되돌리지 않아요)." }],
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: ACTION_BACKEND_DEPLOY,
          style: "primary",
          text: { type: "plain_text", text: "🖥 운영 배포" },
          value: id,
          confirm: {
            title: { type: "plain_text", text: "운영에 배포할까요?" },
            text: { type: "mrkdwn", text: "main 의 backend/ 가 바로 운영 서버에 올라가요." },
            confirm: { type: "plain_text", text: "배포" },
            deny: { type: "plain_text", text: "취소" },
          },
        },
        { type: "button", action_id: ACTION_BACKEND_DEPLOY_CANCEL, text: { type: "plain_text", text: "취소" }, value: id },
      ],
    },
  ];
}

/** 묶어 내기 목록과 [이대로 내기] (docs/plans/0040). value 가 없으면 목록만 */
export function bundleBlocks(parts: string[], value?: string): unknown[] {
  const button = {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: ACTION_BUNDLE_GO,
        style: "primary",
        text: { type: "plain_text", text: "이대로 내기" },
        value,
        confirm: confirmDialog("이대로 낼까요?", "목록의 PR 을 머지하고 서버와 앱까지 내보내요. ⚠️ 표시한 변경도 함께 확인한 것으로 봐요.", "내기"),
      },
    ],
  };
  return [...parts.slice(0, 40).map(section), ...(value ? [button] : [])];
}

/** 심사 대기 중인 빌드를 새 빌드로 (docs/plans/0040) */
export function reviewSwapBlocks(parts: string[], value?: string): unknown[] {
  const button = {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: ACTION_REVIEW_SWAP,
        style: "primary",
        text: { type: "plain_text", text: "이 빌드로 심사 바꾸기" },
        value,
        confirm: confirmDialog("심사 중인 빌드를 바꿀까요?", "지금 제출을 취소하고 새 빌드로 다시 제출해요. 심사 대기 순서는 처음부터예요.", "바꾸기"),
      },
    ],
  };
  return [...parts.slice(0, 40).map(section), ...(value ? [button] : [])];
}

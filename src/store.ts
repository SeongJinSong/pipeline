import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type AppStatus = "creating" | "ready" | "failed";
export type ChangeStatus = "running" | "preview" | "merged" | "closed" | "failed";

export interface AppRecord {
  id: number;
  slug: string;
  name: string;
  idea: string;
  spec_json: string;
  repo: string; // owner/name
  vercel_project_id: string | null;
  production_url: string | null;
  slack_channel_id: string;
  needs_backend: number;
  /** 백엔드를 올린 곳: 'lambda' | 'ec2' | null(없음·옛 앱은 needs_backend 이면 lambda) */
  backend_host: string | null;
  /** 백엔드 포트를 직접 정한 앱 (서버에 이미 돌던 연결 앱). null 이면 APPS_PORT_BASE + id */
  backend_port: number | null;
  /** 1 = /connectapp 으로 연결한 기존 레포 (봇이 만든 게 아니라 지우지 않는다) */
  connected: number;
  /** GitHub Project(v2) 보드 (만들지 못했으면 null) */
  project_id: string | null;
  project_url: string | null;
  /** App Store 심사가 끝나면 보낼 앱 업데이트를 기다리는 스레드 (없으면 null, docs/plans/0033) */
  update_pending: string | null;
  /** 파피가 운영 서버에 마지막으로 올린 main 커밋 (docs/plans/0040) */
  deployed_sha: string | null;
  status: AppStatus;
  created_by: string;
  created_at: string;
}

export interface ChangeRecord {
  id: number;
  app_id: number;
  slack_thread_ts: string;
  requested_by: string;
  request: string;
  branch: string;
  pr_number: number | null;
  /** 이 요청을 기록한 GitHub 이슈 (이슈를 못 만들었으면 null) */
  issue_number: number | null;
  preview_url: string | null;
  status: ChangeStatus;
  summary: string | null;
  cost_usd: number;
  /** 리뷰어가 이 변경을 리뷰한 횟수 (사람이 새로 요청하면 0 으로) */
  review_rounds: number;
  /** 1 = 관리자만 요청했고 머지하지 말라는 말이 없었다: 검사·리뷰 통과 시 자동 머지 (docs/plans/0033) */
  auto_ok: number;
  /** main 에 들어간 커밋과 시각 (되돌리기용) */
  merge_sha: string | null;
  merged_at: string | null;
  /** 이 변경이 되돌리는 변경 id */
  reverts: number | null;
  /** 1 = 되돌렸다 */
  reverted: number;
  created_at: string;
}

/** 리뷰어(Codex)가 남긴 리뷰 한 건. 다음 라운드 리뷰어·파피 프롬프트에 넣어 맥락을 잇는다 */
export interface ReviewRecord {
  id: number;
  change_id: number;
  round: number;
  verdict: "approve" | "changes_requested";
  summary: string;
  findings_json: string;
  /** 리뷰 뒤 파피가 남긴 반영 요약 (반영 안 했으면 null) */
  fix_summary: string | null;
  head_sha: string;
  created_at: string;
}

/** /newapp 또는 @파피 아이디어로 시작한 PRD 스레드 */
export type DraftStatus = "drafting" | "launching" | "launched" | "cancelled";

export interface DraftRecord {
  id: number;
  channel_id: string;
  thread_ts: string;
  idea: string;
  spec_json: string;
  /** SpecTurn[] JSON: 스레드에서 오간 대화 (맥락 유지용) */
  history_json: string;
  /** 스레드 맨 위 '전체 PRD' 메시지 ts. 고칠 때마다 이 메시지를 최신 버전으로 바꿔 둔다 (옛 draft 는 null) */
  prd_ts: string | null;
  /** 지금 PRD 버전 (스펙이 실제로 바뀔 때만 오른다) */
  prd_version: number;
  status: DraftStatus;
  app_id: number | null;
  created_by: string;
  created_at: string;
}

/** 개발 전에 보여 준 추천안 (docs/plans/0029). revising: 사람 말대로 고치는 중이라 버튼을 받지 않는다 */
export type ProposalStatus = "open" | "revising" | "approved" | "cancelled";

export interface ProposalRecord {
  id: number;
  app_id: number;
  slack_thread_ts: string;
  requested_by: string;
  /** 처음 요청 */
  request: string;
  /** ChangePlan JSON (지금 추천안) */
  plan_json: string;
  /** ProposalTurn[] JSON: 추천안을 두고 오간 대화 */
  history_json: string;
  /** 요청에 붙은 이미지 (Slack 파일 정보 JSON 배열) */
  images_json: string;
  /** 버튼이 달린 추천안 메시지 ts */
  message_ts: string | null;
  status: ProposalStatus;
  created_at: string;
}

/** 디피 상세페이지 스레드 (docs/plans/0013) */
export interface DesignRecord {
  id: number;
  channel_id: string;
  thread_ts: string;
  /** 처음 받은 스토리 */
  story: string;
  /** DetailPage JSON (아직 못 만들었으면 '{}') */
  page_json: string;
  /** DesignTurn[] JSON */
  history_json: string;
  /** 스레드에 붙인 제품 사진 (Slack 파일 정보 JSON 배열). 고칠 때마다 다시 받는다 */
  files_json: string;
  /** 올린 초안 버전 (0 = 아직 없음) */
  version: number;
  created_by: string;
  created_at: string;
}

/** App Store 심사 제출 추적 (docs/plans/0027). 파피가 제출했거나 `심사 상태` 로 지켜보기 시작한 것 */
/** 아이폰 테스터 초대 (docs/plans/0034) */
export interface TesterInviteRecord {
  id: number;
  app_id: number;
  email: string;
  last_name: string;
  first_name: string;
  thread_ts: string;
  /** 1: 팀 초대는 사람이 직접 보내야 한다 (키 권한 부족) */
  manual: number;
  /** waiting | done | closed */
  status: string;
  created_at: string;
}

export interface StoreReviewRecord {
  id: number;
  app_id: number;
  asc_app_id: string;
  /** reviewSubmissions id (없으면 버전만 본다) */
  submission_id: string | null;
  version_id: string;
  version_string: string;
  channel_id: string;
  thread_ts: string;
  /** 마지막으로 알린 상태 (`제출:버전` 상태를 이어 붙인 값) */
  last_state: string;
  /** watching | closed */
  status: string;
  /** [이 빌드로 심사 바꾸기] 를 이미 보여 준 빌드 번호 */
  offered_build: string | null;
  created_at: string;
}

export class Store {
  private db: Database.Database;

  constructor(dataDir: string) {
    if (dataDir !== ":memory:") mkdirSync(dataDir, { recursive: true });
    this.db = new Database(dataDir === ":memory:" ? ":memory:" : join(dataDir, "pipeline.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        idea TEXT NOT NULL,
        spec_json TEXT NOT NULL DEFAULT '{}',
        repo TEXT NOT NULL,
        vercel_project_id TEXT,
        production_url TEXT,
        slack_channel_id TEXT NOT NULL DEFAULT '',
        needs_backend INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'creating',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES apps(id),
        slack_thread_ts TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        request TEXT NOT NULL,
        branch TEXT NOT NULL,
        pr_number INTEGER,
        preview_url TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        summary TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS changes_thread ON changes(app_id, slack_thread_ts);
      CREATE TABLE IF NOT EXISTS drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        idea TEXT NOT NULL,
        spec_json TEXT NOT NULL DEFAULT '{}',
        history_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'drafting',
        app_id INTEGER,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(channel_id, thread_ts)
      );
      CREATE TABLE IF NOT EXISTS reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        change_id INTEGER NOT NULL REFERENCES changes(id),
        round INTEGER NOT NULL,
        verdict TEXT NOT NULL,
        summary TEXT NOT NULL,
        findings_json TEXT NOT NULL DEFAULT '[]',
        fix_summary TEXT,
        head_sha TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS reviews_change ON reviews(change_id);
      CREATE TABLE IF NOT EXISTS proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES apps(id),
        slack_thread_ts TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        request TEXT NOT NULL,
        plan_json TEXT NOT NULL DEFAULT '{}',
        history_json TEXT NOT NULL DEFAULT '[]',
        images_json TEXT NOT NULL DEFAULT '[]',
        message_ts TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS proposals_thread ON proposals(app_id, slack_thread_ts);
      CREATE TABLE IF NOT EXISTS designs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        story TEXT NOT NULL,
        page_json TEXT NOT NULL DEFAULT '{}',
        history_json TEXT NOT NULL DEFAULT '[]',
        files_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(channel_id, thread_ts)
      );
      CREATE TABLE IF NOT EXISTS store_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        asc_app_id TEXT NOT NULL,
        submission_id TEXT,
        version_id TEXT NOT NULL,
        version_string TEXT NOT NULL DEFAULT '',
        channel_id TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        last_state TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'watching',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS tester_invites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        last_name TEXT NOT NULL,
        first_name TEXT NOT NULL,
        thread_ts TEXT NOT NULL,
        manual INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'waiting',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    // 고치던 중에 봇이 꺼졌으면 앞의 추천안으로 되돌린다
    this.db.exec("UPDATE proposals SET status = 'open' WHERE status = 'revising'");
    // 이전 버전 DB 마이그레이션
    const appCols = (this.db.prepare("PRAGMA table_info(apps)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!appCols.includes("connected")) this.db.exec("ALTER TABLE apps ADD COLUMN connected INTEGER NOT NULL DEFAULT 0");
    if (!appCols.includes("project_id")) this.db.exec("ALTER TABLE apps ADD COLUMN project_id TEXT");
    if (!appCols.includes("backend_host")) this.db.exec("ALTER TABLE apps ADD COLUMN backend_host TEXT");
    if (!appCols.includes("backend_port")) this.db.exec("ALTER TABLE apps ADD COLUMN backend_port INTEGER");
    if (!appCols.includes("project_url")) this.db.exec("ALTER TABLE apps ADD COLUMN project_url TEXT");
    const changeCols = (this.db.prepare("PRAGMA table_info(changes)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!changeCols.includes("issue_number")) this.db.exec("ALTER TABLE changes ADD COLUMN issue_number INTEGER");
    const draftCols = (this.db.prepare("PRAGMA table_info(drafts)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!draftCols.includes("prd_ts")) this.db.exec("ALTER TABLE drafts ADD COLUMN prd_ts TEXT");
    if (!draftCols.includes("prd_version")) {
      this.db.exec("ALTER TABLE drafts ADD COLUMN prd_version INTEGER NOT NULL DEFAULT 1");
      // 예전엔 답할 때마다 버전이 올랐다: 이어서 보이도록 그 번호부터 시작
      const rows = this.db.prepare("SELECT id, history_json FROM drafts").all() as Array<{ id: number; history_json: string }>;
      const set = this.db.prepare("UPDATE drafts SET prd_version = ? WHERE id = ?");
      for (const r of rows) {
        const turns = (JSON.parse(r.history_json) as Array<{ role: string }>).filter((t) => t.role === "assistant").length;
        set.run(turns + 1, r.id);
      }
    }
    if (!changeCols.includes("review_rounds")) {
      this.db.exec("ALTER TABLE changes ADD COLUMN review_rounds INTEGER NOT NULL DEFAULT 0");
    }
    for (const [name, type] of [["auto_ok", "INTEGER NOT NULL DEFAULT 0"], ["merge_sha", "TEXT"], ["merged_at", "TEXT"], ["reverts", "INTEGER"], ["reverted", "INTEGER NOT NULL DEFAULT 0"]]) {
      if (!changeCols.includes(name)) this.db.exec(`ALTER TABLE changes ADD COLUMN ${name} ${type}`);
    }
    if (!appCols.includes("deployed_sha")) this.db.exec("ALTER TABLE apps ADD COLUMN deployed_sha TEXT");
    const reviewCols = (this.db.prepare("PRAGMA table_info(store_reviews)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!reviewCols.includes("offered_build")) this.db.exec("ALTER TABLE store_reviews ADD COLUMN offered_build TEXT");
    if (!appCols.includes("update_pending")) this.db.exec("ALTER TABLE apps ADD COLUMN update_pending TEXT");
  }

  createApp(
    a: Pick<AppRecord, "slug" | "name" | "idea" | "repo" | "created_by"> & { connected?: boolean },
  ): AppRecord {
    const info = this.db
      .prepare(`INSERT INTO apps (slug, name, idea, repo, created_by, connected) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(a.slug, a.name, a.idea, a.repo, a.created_by, a.connected ? 1 : 0);
    return this.getApp(Number(info.lastInsertRowid))!;
  }

  updateApp(id: number, patch: Partial<Omit<AppRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE apps SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  getApp(id: number): AppRecord | undefined {
    return this.db.prepare(`SELECT * FROM apps WHERE id = ?`).get(id) as AppRecord | undefined;
  }

  getAppBySlug(slug: string): AppRecord | undefined {
    return this.db.prepare(`SELECT * FROM apps WHERE slug = ?`).get(slug) as AppRecord | undefined;
  }

  getAppByChannel(channelId: string): AppRecord | undefined {
    return this.db.prepare(`SELECT * FROM apps WHERE slack_channel_id = ?`).get(channelId) as
      | AppRecord
      | undefined;
  }

  getAppByRepo(repo: string): AppRecord | undefined {
    return this.db.prepare(`SELECT * FROM apps WHERE lower(repo) = lower(?)`).get(repo) as AppRecord | undefined;
  }

  listApps(): AppRecord[] {
    return this.db.prepare(`SELECT * FROM apps ORDER BY id DESC`).all() as AppRecord[];
  }

  createChange(
    c: Pick<ChangeRecord, "app_id" | "slack_thread_ts" | "requested_by" | "request" | "branch">,
  ): ChangeRecord {
    const info = this.db
      .prepare(
        `INSERT INTO changes (app_id, slack_thread_ts, requested_by, request, branch) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(c.app_id, c.slack_thread_ts, c.requested_by, c.request, c.branch);
    return this.getChange(Number(info.lastInsertRowid))!;
  }

  updateChange(id: number, patch: Partial<Omit<ChangeRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE changes SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  getChange(id: number): ChangeRecord | undefined {
    return this.db.prepare(`SELECT * FROM changes WHERE id = ?`).get(id) as ChangeRecord | undefined;
  }

  /** 같은 Slack 스레드에서 아직 열려 있는 변경(= 같은 브랜치에 이어서 수정) */
  getOpenChangeByThread(appId: number, threadTs: string): ChangeRecord | undefined {
    return this.db
      .prepare(
        `SELECT * FROM changes WHERE app_id = ? AND slack_thread_ts = ? AND status IN ('running','preview','failed') ORDER BY id DESC LIMIT 1`,
      )
      .get(appId, threadTs) as ChangeRecord | undefined;
  }

  /** 스레드에서 PR 까지 간 가장 최근 작업 (머지·닫힘 포함) */
  getLatestChangeByThread(appId: number, threadTs: string): ChangeRecord | undefined {
    return this.db
      .prepare(`SELECT * FROM changes WHERE app_id = ? AND slack_thread_ts = ? AND pr_number IS NOT NULL ORDER BY id DESC LIMIT 1`)
      .get(appId, threadTs) as ChangeRecord | undefined;
  }

  /** 마지막으로 머지된 변경 (이미 되돌린 것은 뺀다). threadTs 를 주면 그 스레드에서만 */
  getLastMerged(appId: number, threadTs?: string): ChangeRecord | undefined {
    return this.db
      .prepare(
        `SELECT * FROM changes WHERE app_id = ? AND status = 'merged' AND reverted = 0 AND pr_number IS NOT NULL AND (? IS NULL OR slack_thread_ts = ?)
         ORDER BY merged_at IS NULL, merged_at DESC, id DESC LIMIT 1`,
      )
      .get(appId, threadTs ?? null, threadTs ?? null) as ChangeRecord | undefined;
  }

  getChangeByPr(appId: number, prNumber: number): ChangeRecord | undefined {
    return this.db.prepare(`SELECT * FROM changes WHERE app_id = ? AND pr_number = ? ORDER BY id DESC LIMIT 1`).get(appId, prNumber) as ChangeRecord | undefined;
  }

  /** PR 이 main 에 들어갔다. 되돌리는 변경이면 원래 변경에 표시한다 */
  markMerged(id: number, sha: string | null): void {
    this.db.prepare(`UPDATE changes SET status = 'merged', merge_sha = ?, merged_at = ? WHERE id = ?`).run(sha, new Date().toISOString(), id);
    this.db.prepare(`UPDATE changes SET reverted = 1 WHERE id = (SELECT reverts FROM changes WHERE id = ?)`).run(id);
  }

  createProposal(p: Pick<ProposalRecord, "app_id" | "slack_thread_ts" | "requested_by" | "request">): ProposalRecord {
    const info = this.db
      .prepare(`INSERT INTO proposals (app_id, slack_thread_ts, requested_by, request) VALUES (?, ?, ?, ?)`)
      .run(p.app_id, p.slack_thread_ts, p.requested_by, p.request);
    return this.getProposal(Number(info.lastInsertRowid))!;
  }

  updateProposal(id: number, patch: Partial<Omit<ProposalRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE proposals SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  /** 상태가 from 일 때만 to 로 바꾼다. 바꿨으면 true (버튼 두 번 누르기 방지) */
  moveProposal(id: number, from: ProposalStatus, to: ProposalStatus): boolean {
    return this.db.prepare(`UPDATE proposals SET status = ? WHERE id = ? AND status = ?`).run(to, id, from).changes === 1;
  }

  getProposal(id: number): ProposalRecord | undefined {
    return this.db.prepare(`SELECT * FROM proposals WHERE id = ?`).get(id) as ProposalRecord | undefined;
  }

  /** 이 스레드에서 답을 기다리는 추천안 */
  getOpenProposal(appId: number, threadTs: string): ProposalRecord | undefined {
    return this.db
      .prepare(`SELECT * FROM proposals WHERE app_id = ? AND slack_thread_ts = ? AND status IN ('open','revising') ORDER BY id DESC LIMIT 1`)
      .get(appId, threadTs) as ProposalRecord | undefined;
  }

  addReview(r: Pick<ReviewRecord, "change_id" | "round" | "verdict" | "summary" | "findings_json" | "head_sha">): ReviewRecord {
    const info = this.db
      .prepare(
        `INSERT INTO reviews (change_id, round, verdict, summary, findings_json, head_sha) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(r.change_id, r.round, r.verdict, r.summary, r.findings_json, r.head_sha);
    return this.db.prepare(`SELECT * FROM reviews WHERE id = ?`).get(Number(info.lastInsertRowid)) as ReviewRecord;
  }

  setReviewFix(reviewId: number, fixSummary: string): void {
    this.db.prepare(`UPDATE reviews SET fix_summary = ? WHERE id = ?`).run(fixSummary, reviewId);
  }

  listReviews(changeId: number): ReviewRecord[] {
    return this.db.prepare(`SELECT * FROM reviews WHERE change_id = ? ORDER BY id`).all(changeId) as ReviewRecord[];
  }

  createDraft(d: Pick<DraftRecord, "channel_id" | "thread_ts" | "idea" | "created_by">): DraftRecord {
    const info = this.db
      .prepare(`INSERT INTO drafts (channel_id, thread_ts, idea, created_by) VALUES (?, ?, ?, ?)`)
      .run(d.channel_id, d.thread_ts, d.idea, d.created_by);
    return this.getDraft(Number(info.lastInsertRowid))!;
  }

  updateDraft(id: number, patch: Partial<Omit<DraftRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE drafts SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  getDraft(id: number): DraftRecord | undefined {
    return this.db.prepare(`SELECT * FROM drafts WHERE id = ?`).get(id) as DraftRecord | undefined;
  }

  getDraftByThread(channelId: string, threadTs: string): DraftRecord | undefined {
    return this.db.prepare(`SELECT * FROM drafts WHERE channel_id = ? AND thread_ts = ?`).get(channelId, threadTs) as
      | DraftRecord
      | undefined;
  }

  createDesign(d: Pick<DesignRecord, "channel_id" | "thread_ts" | "story" | "created_by">): DesignRecord {
    const info = this.db
      .prepare(`INSERT INTO designs (channel_id, thread_ts, story, created_by) VALUES (?, ?, ?, ?)`)
      .run(d.channel_id, d.thread_ts, d.story, d.created_by);
    return this.db.prepare(`SELECT * FROM designs WHERE id = ?`).get(Number(info.lastInsertRowid)) as DesignRecord;
  }

  updateDesign(id: number, patch: Partial<Omit<DesignRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE designs SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  getDesignByThread(channelId: string, threadTs: string): DesignRecord | undefined {
    return this.db.prepare(`SELECT * FROM designs WHERE channel_id = ? AND thread_ts = ?`).get(channelId, threadTs) as
      | DesignRecord
      | undefined;
  }

  /** 앱과 그 작업 기록을 지운다 (/deleteapp). 같은 이름을 다시 쓸 수 있게 된다. */
  deleteApp(id: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM reviews WHERE change_id IN (SELECT id FROM changes WHERE app_id = ?)").run(id);
      this.db.prepare("DELETE FROM changes WHERE app_id = ?").run(id);
      this.db.prepare("DELETE FROM proposals WHERE app_id = ?").run(id);
      this.db.prepare("UPDATE drafts SET app_id = NULL WHERE app_id = ?").run(id);
      this.db.prepare("DELETE FROM apps WHERE id = ?").run(id);
    })();
  }

  /** 같은 버전을 이미 지켜보고 있으면 그 기록의 스레드·제출 id 를 새것으로 바꾼다 */
  watchStoreReview(r: Pick<StoreReviewRecord, "app_id" | "asc_app_id" | "submission_id" | "version_id" | "version_string" | "channel_id" | "thread_ts" | "last_state">): StoreReviewRecord {
    const cur = this.db.prepare(`SELECT * FROM store_reviews WHERE app_id = ? AND version_id = ? AND status = 'watching'`).get(r.app_id, r.version_id) as StoreReviewRecord | undefined;
    if (cur) {
      this.updateStoreReview(cur.id, { submission_id: r.submission_id ?? cur.submission_id, channel_id: r.channel_id, thread_ts: r.thread_ts, last_state: r.last_state });
      return this.getStoreReview(cur.id)!;
    }
    const info = this.db
      .prepare(`INSERT INTO store_reviews (app_id, asc_app_id, submission_id, version_id, version_string, channel_id, thread_ts, last_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.app_id, r.asc_app_id, r.submission_id, r.version_id, r.version_string, r.channel_id, r.thread_ts, r.last_state);
    return this.getStoreReview(Number(info.lastInsertRowid))!;
  }

  updateStoreReview(id: number, patch: Partial<Omit<StoreReviewRecord, "id">>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = @${k}`).join(", ");
    this.db.prepare(`UPDATE store_reviews SET ${sets} WHERE id = @id`).run({ ...patch, id });
  }

  getStoreReview(id: number): StoreReviewRecord | undefined {
    return this.db.prepare(`SELECT * FROM store_reviews WHERE id = ?`).get(id) as StoreReviewRecord | undefined;
  }

  listWatchedStoreReviews(): StoreReviewRecord[] {
    return this.db.prepare(`SELECT * FROM store_reviews WHERE status = 'watching' ORDER BY id`).all() as StoreReviewRecord[];
  }

  /** 같은 앱에 같은 사람을 기다리고 있으면 새 기록으로 바꾼다 */
  addTesterInvite(r: Pick<TesterInviteRecord, "app_id" | "email" | "last_name" | "first_name" | "thread_ts" | "manual">): void {
    this.db.prepare(`DELETE FROM tester_invites WHERE app_id = ? AND email = ? AND status = 'waiting'`).run(r.app_id, r.email);
    this.db.prepare(`INSERT INTO tester_invites (app_id, email, last_name, first_name, thread_ts, manual) VALUES (@app_id, @email, @last_name, @first_name, @thread_ts, @manual)`).run(r);
  }

  /** 끝난 초대는 이메일·이름을 지운다 (더 쓸 일이 없다) */
  finishTesterInvite(id: number, status: "done" | "closed"): void {
    this.db.prepare(`UPDATE tester_invites SET status = ?, email = '', last_name = '', first_name = '' WHERE id = ?`).run(status, id);
  }

  listWaitingTesterInvites(): TesterInviteRecord[] {
    return this.db.prepare(`SELECT * FROM tester_invites WHERE status = 'waiting' ORDER BY id`).all() as TesterInviteRecord[];
  }

  close(): void {
    this.db.close();
  }
}

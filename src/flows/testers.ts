import { AscError, type AscClient, type AscResource } from "../integrations/appstoreconnect.js";
import type { AppRecord, TesterInviteRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import type { Deps } from "./context.js";
import { ascAppIdOf } from "./storereview.js";
import { keysClient } from "./storesync.js";

/**
 * 아이폰 테스터 초대 (docs/plans/0034). 관리자가 말하면 바로 보낸다.
 * 내부 테스터는 App Store Connect 팀 사용자여야 해서 두 단계다: 팀 초대 메일 → 본인이 수락 → 이 앱의 내부 그룹에 추가.
 * 수락은 심사 상태를 볼 때 같이 확인한다 (startReviewPoller).
 */
const ROLE = "MARKETING";
const WAIT_DAYS = 14;
/** 두 글자 성. 나머지는 한 글자 성으로 본다 */
const LONG_SURNAME = /^(남궁|황보|제갈|선우|독고|사공|서문)/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const clean = (text: string) => text.replace(/<mailto:([^|>]+)(\|[^>]*)?>/g, "$1").replace(/\s+/g, " ").trim();

/** "테스터 초대 홍길동 a@b.com". 이메일 없이 짧게 말한 것도 받아 방법을 알려 준다 */
export function isTesterRequest(text: string): boolean {
  const t = clean(text);
  if (t.length > 120 || /(화면|기능|버튼|만들|고쳐|수정|하지\s*마|취소)/.test(t)) return false;
  return /테스터/.test(t) && /(초대|추가|넣어|등록)/.test(t) && (EMAIL_ONE.test(t) || t.length <= 25);
}
const EMAIL_ONE = new RegExp(EMAIL.source);

export interface Tester {
  email: string;
  lastName: string;
  firstName: string;
}

/** 한 사람의 이메일과 이름. 못 알아들으면 이유 */
export function parseTester(text: string): Tester | string {
  const t = clean(text);
  const emails = [...new Set((t.match(EMAIL) ?? []).map((e) => e.toLowerCase()))];
  const how = "`@파피 테스터 초대 홍길동 hong@example.com` 처럼 이름과 이메일을 같이 적어 주세요.";
  if (!emails.length) return how;
  if (emails.length > 1) return "한 번에 한 명씩 초대할게요. " + how;
  const rest = t
    .replace(EMAIL, " ")
    .replace(/(아이폰|ios|test\s*flight|테스트\s*플라이트|내부|테스터|초대|추가|등록|넣어|해\s*줘|해\s*주세요|줘|주세요)/gi, " ")
    .replace(/[(),:<>|]/g, " ")
    .split(" ")
    .filter((w) => w && !/^(로|으로|를|을|에|에게|좀|님|이메일은?|이름은?)$/.test(w));
  const ko = rest.length === 1 ? rest[0].replace(/(님|씨)$/, "") : "";
  if (/^[가-힣]{2,5}$/.test(ko)) {
    const n = LONG_SURNAME.test(ko) && ko.length > 2 ? 2 : 1;
    return { email: emails[0], lastName: ko.slice(0, n), firstName: ko.slice(n) };
  }
  if (rest.length === 2 && rest.every((w) => /^[가-힣]{1,4}$/.test(w))) return { email: emails[0], lastName: rest[0], firstName: rest[1] };
  if (rest.length === 2 && rest.every((w) => /^[A-Za-z'-]+$/.test(w))) return { email: emails[0], lastName: rest[1], firstName: rest[0] };
  return "이름을 알아듣지 못했어요. " + how;
}

const rel = (type: string, id: string) => ({ type, id });
const enc = encodeURIComponent;
const same = (a: unknown, b: string) => String(a ?? "").toLowerCase() === b;

/** 팀 사용자. 키가 사용자 목록을 볼 수 없으면 "denied" */
async function findUser(c: AscClient, email: string): Promise<AscResource | undefined | "denied"> {
  try {
    return (await c.list(`/v1/users?filter[username]=${enc(email)}&limit=10`, 1)).find((u) => same(u.attributes?.username, email));
  } catch (err) {
    if (err instanceof AscError && err.status === 403) return "denied";
    throw err;
  }
}

async function findInvitation(c: AscClient, email: string): Promise<AscResource | undefined> {
  return (await c.list(`/v1/userInvitations?filter[email]=${enc(email)}&limit=10`, 1)).find((u) => same(u.attributes?.email, email));
}

/** 이 앱의 내부 그룹에 넣는다. 그룹 이름을 돌려준다 */
async function joinGroup(c: AscClient, ascAppId: string, t: Tester, user?: AscResource): Promise<string> {
  // 다른 앱만 볼 수 있던 팀원이면 이 앱도 볼 수 있어야 내부 테스터가 된다. 모든 앱을 보는 사람은 그대로 둔다
  if (user && user.attributes?.allAppsVisible !== true) {
    const apps = await c.list(`/v1/users/${enc(user.id)}/visibleApps?limit=200`, 1);
    if (!apps.some((a) => a.id === ascAppId)) await c.post(`/v1/users/${enc(user.id)}/relationships/visibleApps`, { data: [rel("apps", ascAppId)] });
  }
  const groups = (await c.list(`/v1/betaGroups?filter[app]=${enc(ascAppId)}&limit=50`, 1)).filter((g) => g.attributes?.isInternalGroup === true);
  // 새 빌드가 저절로 보이는 그룹 먼저
  const group = groups.find((g) => g.attributes?.hasAccessToAllBuilds === true) ?? groups[0];
  if (!group) throw new Error("이 앱의 TestFlight 에 내부 그룹이 없어요. App Store Connect → TestFlight → 내부 테스트에서 그룹을 하나 만들어 주세요");
  const name = String(group.attributes?.name ?? "내부 그룹");
  const members = await c.list(`/v1/betaTesters?filter[email]=${enc(t.email)}&filter[betaGroups]=${enc(group.id)}&limit=5`, 1);
  if (members.some((m) => same(m.attributes?.email, t.email))) return name;
  const known = (await c.list(`/v1/betaTesters?filter[email]=${enc(t.email)}&limit=5`, 1)).find((m) => same(m.attributes?.email, t.email));
  if (known) await c.post(`/v1/betaGroups/${enc(group.id)}/relationships/betaTesters`, { data: [rel("betaTesters", known.id)] });
  else {
    await c.post("/v1/betaTesters", {
      data: { type: "betaTesters", attributes: { email: t.email, firstName: t.firstName, lastName: t.lastName }, relationships: { betaGroups: { data: [rel("betaGroups", group.id)] } } },
    });
  }
  return name;
}

const joined = (app: AppRecord, t: Tester, group: string) =>
  `✅ ${t.lastName}${t.firstName} 님을 *${app.name}* TestFlight \`${group}\` 그룹에 넣었어요. 애플 메일의 안내대로 TestFlight 앱에서 설치하면 돼요.`;

export async function inviteTester(deps: Deps, app: AppRecord, threadTs: string, text: string): Promise<void> {
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  if (/(안드로이드|android|플레이|play|구글)/i.test(clean(text).replace(EMAIL, ""))) {
    await say("안드로이드 테스터는 구글이 이메일 목록을 바꾸는 API 를 열어 두지 않아 사람이 넣어야 해요. <https://play.google.com/console|Play Console> → 앱 → 테스트 → 비공개 테스트 → 테스터에서 이메일 목록에 추가해 주세요.");
    return;
  }
  const t = parseTester(text);
  if (typeof t === "string") {
    await say(t);
    return;
  }
  try {
    const ascAppId = await ascAppIdOf(deps, app);
    if (!ascAppId) throw new Error("`mobile/eas.json` 에 App Store Connect 앱 번호가 없어요");
    const c = await keysClient(deps, ascAppId);
    const wait = (manual: number) => deps.store.addTesterInvite({ app_id: app.id, email: t.email, last_name: t.lastName, first_name: t.firstName, thread_ts: threadTs, manual });
    const user = await findUser(c, t.email);
    if (user && user !== "denied") {
      await say(joined(app, t, await joinGroup(c, ascAppId, t, user)));
      return;
    }
    try {
      if (await findInvitation(c, t.email)) {
        wait(0);
        await say(`${t.lastName}${t.firstName} 님은 이미 팀 초대를 받았고 아직 수락하지 않았어요. 수락하면 *${app.name}* 테스터에 넣고 알려 드릴게요.`);
        return;
      }
      await c.post("/v1/userInvitations", {
        data: {
          type: "userInvitations",
          attributes: { email: t.email, firstName: t.firstName, lastName: t.lastName, roles: [ROLE], allAppsVisible: false, provisioningAllowed: false },
          relationships: { visibleApps: { data: [rel("apps", ascAppId)] } },
        },
      });
    } catch (err) {
      if (!(err instanceof AscError) || err.status !== 403) throw err;
      wait(1);
      await say(
        `파피의 App Store Connect 키로는 팀 초대를 보낼 수 없어요 (권한 부족). <https://appstoreconnect.apple.com/access/users|사용자 및 액세스> 에서 ${t.lastName}${t.firstName} 님을 역할 '마케팅', 앱 '${app.name}' 만으로 초대해 주세요. 그 뒤 수락하면 TestFlight 그룹에는 제가 넣을게요 (${WAIT_DAYS}일 동안 확인).`,
      );
      return;
    }
    wait(0);
    await say(`✉️ ${t.lastName}${t.firstName} 님에게 App Store Connect 팀 초대 메일을 보냈어요 (역할 마케팅, 이 앱만). 메일에서 수락하면 TestFlight 그룹에 넣고 여기에 알려 드릴게요.`);
  } catch (err) {
    console.error("[testers]", err instanceof AscError ? err.status : describeError(err).split("\n")[0]);
    await say(`⚠️ 초대하지 못했어요: ${describeError(err).split("\n")[0].slice(0, 300)}`);
  }
}

async function check(deps: Deps, app: AppRecord, rec: TesterInviteRecord): Promise<void> {
  const say = (text: string) => deps.notifier.post(app.slack_channel_id, text, { threadTs: rec.thread_ts });
  const t: Tester = { email: rec.email, lastName: rec.last_name, firstName: rec.first_name };
  const old = Date.now() - Date.parse(`${rec.created_at.replace(" ", "T")}Z`) > WAIT_DAYS * 24 * 3600 * 1000;
  const giveUp = async (why: string) => {
    deps.store.finishTesterInvite(rec.id, "closed");
    await say(`⌛ ${t.lastName}${t.firstName} 님 초대: ${why} 다시 초대하려면 같은 말을 한 번 더 해 주세요.`);
  };
  const ascAppId = await ascAppIdOf(deps, app);
  const c = await keysClient(deps, ascAppId);
  const user = await findUser(c, t.email);
  if (user) {
    try {
      const group = await joinGroup(c, ascAppId, t, user === "denied" ? undefined : user);
      deps.store.finishTesterInvite(rec.id, "done");
      await say(joined(app, t, group));
      return;
    } catch (err) {
      // 사용자 목록을 볼 수 없는 키면, 아직 수락 전이라 거절된 것일 수 있다
      if (!(user === "denied" && err instanceof AscError && (err.status === 409 || err.status === 422)) && !old) throw err;
    }
  } else if (!rec.manual && !(await findInvitation(c, t.email))) {
    // 방금 수락해서 초대는 사라지고 사용자 목록에는 아직 없을 수 있다: 하루는 더 본다
    if (Date.now() - Date.parse(`${rec.created_at.replace(" ", "T")}Z`) > 24 * 3600 * 1000) await giveUp("수락하지 않아 만료됐거나 취소됐어요.");
    return;
  }
  if (old) await giveUp(`${WAIT_DAYS}일 동안 수락되지 않아 확인을 멈췄어요.`);
}

/** 수락한 사람을 그룹에 넣는다. 심사 상태를 볼 때 같이 돈다 */
export async function pollTesterInvites(deps: Deps): Promise<void> {
  for (const rec of deps.store.listWaitingTesterInvites()) {
    const app = deps.store.getApp(rec.app_id);
    if (!app) {
      deps.store.finishTesterInvite(rec.id, "closed");
      continue;
    }
    await check(deps, app, rec).catch((err: unknown) => console.error(`[testers] ${rec.id}: ${err instanceof AscError ? err.status : describeError(err).split("\n")[0]}`));
  }
}

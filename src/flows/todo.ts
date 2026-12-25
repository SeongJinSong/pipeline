import type { AppRecord } from "../store.js";
import { describeError } from "../util/errors.js";
import type { Deps } from "./context.js";
import { addToBoard } from "./tracking.js";

/**
 * 나중에 할 일 (docs/plans/0039). 앱 레포의 `todo` 라벨 이슈가 원본이라 Slack 밖에서도 보인다.
 * 앱 자체에 할일 기능이 있을 수 있어("할일 추가 버튼이 안 돼") 정해진 말 모양만 받는다.
 */

export const TODO_LABEL = { name: "todo", color: "c5def5", description: "나중에 할 일 (Slack 에서 저장)" };

export type TodoCommand = { kind: "add"; text: string } | { kind: "list" } | { kind: "done"; number: number };

const NAME = "(?:나중에\\s*)?(?:할\\s*일|todo|투두)";
const SAVE = "(?:넣어|추가해|저장해|적어|올려)\\s*(?:줘|둬|놔|주세요)?";

export function parseTodo(raw: string): TodoCommand | null {
  const text = raw.trim();
  const done = text.match(new RegExp(`^${NAME}\\s*#?(\\d+)\\s*번?\\s*(?:은|는)?\\s*(?:끝|완료|다\\s*했|지워|빼)\\S*[.!~]*$`, "i"));
  if (done) return { kind: "done", number: Number(done[1]) };
  // "할 일: 내용", "할 일에 넣어줘: 내용" (내용은 여러 줄 가능)
  const head = text.match(new RegExp(`^${NAME}\\s*(?:에|로)?\\s*(?:${SAVE})?\\s*[:：]\\s*([\\s\\S]+)$`, "i"));
  if (head) return { kind: "add", text: head[1].trim() };
  // "내용 할 일에 넣어줘", "내용\ntodo 에 넣어줘"
  const tail = text.match(new RegExp(`^([\\s\\S]*?\\S)[\\s,.]+${NAME}\\s*(?:에|로)\\s*${SAVE}[.!~]*$`, "i"));
  if (tail) return { kind: "add", text: tail[1].trim() };
  if (new RegExp(`^${NAME}\\s*(?:목록|리스트)?\\s*(?:좀\\s*)?(?:보여\\s*줘|알려\\s*줘|뭐\\s*(?:가\\s*)?(?:있어|남았어)|뭐야)?[?.!~]*$`, "i").test(text)) return { kind: "list" };
  return null;
}

export interface Todo {
  number: number;
  title: string;
  url: string;
}

function split(repo: string) {
  const [owner, name] = repo.split("/");
  return { owner, repo: name };
}

export async function listTodos(deps: Pick<Deps, "github">, app: AppRecord): Promise<Todo[]> {
  const { data } = await deps.github.octokit.issues.listForRepo({ ...split(app.repo), labels: TODO_LABEL.name, state: "open", sort: "created", direction: "asc", per_page: 50 });
  return data.filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title, url: i.html_url }));
}

/** 추천안·질문 에이전트에게 넘길 할 일. 못 읽으면 빈 글 (답은 이어서 한다) */
export async function todosPrompt(deps: Pick<Deps, "github">, app: AppRecord): Promise<string> {
  try {
    const todos = await listTodos(deps, app);
    return todos.length ? `\n\n[저장해 둔 나중에 할 일] (GitHub 이슈, 남은 일을 물으면 docs/ops.md 와 함께 본다)\n${todos.map((t) => `- #${t.number} ${t.title}`).join("\n")}` : "";
  } catch (err) {
    console.warn(`[todo] ${describeError(err).split("\n")[0]}`);
    return "";
  }
}

export async function handleTodo(deps: Deps, app: AppRecord, args: { threadTs: string; userId: string; command: TodoCommand }): Promise<void> {
  const { command: c, threadTs, userId } = args;
  const say = (t: string) => deps.notifier.post(app.slack_channel_id, t, { threadTs });
  try {
    if (c.kind === "list") {
      const todos = await listTodos(deps, app);
      await say(todos.length ? `📝 나중에 할 일 ${todos.length}개\n${todos.map((t) => `• <${t.url}|#${t.number}> ${t.title}`).join("\n")}\n끝난 것은 \`@파피 할 일 ${todos[0].number}번 끝\` 이라고 해 주세요.` : "📝 저장해 둔 할 일이 없어요. `@파피 할 일: 내용` 으로 저장해요.");
      return;
    }
    if (c.kind === "add") {
      await deps.github.ensureLabel(app.repo, TODO_LABEL.name, TODO_LABEL.color, TODO_LABEL.description);
      const link = await deps.notifier.permalink?.(app.slack_channel_id, threadTs).catch(() => undefined);
      const title = c.text.split("\n")[0].slice(0, 80);
      const body = [`나중에 하기로 한 일. 아직 시작하지 않는다.${link ? ` ([Slack 스레드](${link}))` : ""} 저장한 사람 Slack ID: \`${userId}\``, "", ...c.text.split("\n").map((l) => `> ${l}`)].join("\n");
      const number = await deps.github.createIssue(app.repo, title, body, [TODO_LABEL.name]);
      await addToBoard(deps, app, number, "Todo");
      await say(`📝 할 일 #${number} 로 저장했어요: ${title}`);
      return;
    }
    // 다른 이슈를 실수로 닫지 않게 할 일 목록에 있는 번호만
    const todo = (await listTodos(deps, app)).find((t) => t.number === c.number);
    if (!todo) {
      await say(`할 일 목록에 #${c.number} 가 없어요. \`@파피 할 일 보여줘\` 로 번호를 확인해 주세요.`);
      return;
    }
    await deps.github.closeIssue(app.repo, todo.number, "completed");
    await say(`✅ 할 일 #${todo.number} 을 끝냈어요: ${todo.title}`);
  } catch (err) {
    console.error("[todo]", err);
    await say(`⚠️ 할 일을 처리하지 못했어요: ${describeError(err).split("\n")[0].slice(0, 200)}`);
  }
}

import { type AgentToolContext, defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { type Decision, type DecisionInput, type Report, STOP_KINDS, type Todo, type TodoInput, type WorkRequest, decisionInputSchema, isBlockedReport, reportInputSchema, todoInputSchema } from "../shared/model";
import type { PaseoApi } from "./paseo-api";
import { type StateStore, nextId } from "./store";
import type { Language } from "../shared/settings";

export const RECORD_DECISION_TOOL = "record_decision";
export const ADD_FOLLOWUP_TOOL = "add_followup";
export const REPORT_WORK_TOOL = "report_work";
export const REQUEST_ACTION_TOOL = "request_action";
export const AGENT_TOOL_NAMES = [RECORD_DECISION_TOOL, ADD_FOLLOWUP_TOOL, REPORT_WORK_TOOL, REQUEST_ACTION_TOOL];

/** 플러그인 도구는 daemon 의 "paseo" MCP 서버로 나가서, Claude 에서는 이 접두사가 붙은 이름이 된다. */
export const PLUGIN_MCP_PREFIX = "mcp__paseo__";

/**
 * 이 플러그인 도구의 이름인지. 이름 끝만 비교하면 다른 MCP 서버의 같은 이름 도구도 걸린다. 권한 허용과 잃은 호출 되살리기가 같은
 * 기준을 쓴다.
 */
export function isPluginTool(name: string, tool: string): boolean {
  return name === tool || name === `${PLUGIN_MCP_PREFIX}${tool}`;
}

/**
 * 사람이 정할 결정. 범위, 데이터 구조, 공개 인터페이스, 사용자에게 보이는 동작은 종류만으로 멈춘다. 되돌리기 어렵거나 확인하지 않은
 * 가정에 기대는 결정도 멈춘다. 나머지는 기록하고 진행해서 나중에 몰아서 확인한다. 에이전트가 아니라 플러그인이 판정해서 기준이 흔들리지 않는다.
 */
export function shouldStop(input: Pick<DecisionInput, "kind" | "reversible" | "restsOnAssumption">): boolean {
  return STOP_KINDS.includes(input.kind) || input.reversible !== "easy" || input.restsOnAssumption;
}

/**
 * 에이전트 지침. 결정 기록 도구와 함께 붙는다. 이 문구로 claude opus·sonnet 은 결정을 구현하기 전에 기록하고, 멈출 결정은 모아서
 * 한 번에 묻고, 답을 받은 뒤 같은 결정을 다시 기록하지 않는다. 문구를 바꾸면 실제 에이전트로 이 세 가지를 다시 확인한다.
 */
export function agentInstructions(language: Language | null): string {
  return `${AGENT_INSTRUCTIONS}\n\n${decisionLanguageLine(language)}`;
}

/**
 * 결정 기록과 추가 요청 제안은 코디네이터 화면에 그대로 보인다. 언어를 정하지 않으면 에이전트는 영어 지침을 따라 영어로 쓰고, 사람의
 * 말에서 가져온 낱말만 그 언어로 남아 한 문장에 두 언어가 섞인다. 화면 언어를 아직 모르면 사람이 쓰는 언어를 따르게 한다.
 */
export function decisionLanguageLine(language: Language | null): string {
  const target = language === "ko" ? "Korean" : language === "en" ? "English" : "the language the user writes to you in";
  return `Write the text of ${RECORD_DECISION_TOOL} (title, decision, why, alternatives, evidence), ${ADD_FOLLOWUP_TOOL}, ${REPORT_WORK_TOOL} and ${REQUEST_ACTION_TOOL} in ${target}; the person reads them on screen in that language. Keep code identifiers, file paths, commands and quoted output as they are.`;
}

const AGENT_INSTRUCTIONS = `## Decision log (Coordinator plugin)

The person who asked for this work reviews your decisions afterwards, often across many workspaces at once. Call ${RECORD_DECISION_TOOL} for each choice that the user's messages and the repository (code, docs, conventions, tests) do not already settle, before you act on it. Examples: what the change covers beyond what was asked, a data shape or storage format, a public interface or error format, user-visible behavior, adding a dependency, choosing between two reasonable designs.

Do not record steps the request or the repository already dictates, mechanical work (reading files, running tests, formatting), or a choice the user already answered.

Give each decision a short title (one line, under 80 characters) that names the choice, such as "Persist todos in a JSON file", and put the details in decision. In evidence, mark an item "verified" only if you checked it: cite file:line, a command and its output, or a doc. Anything you believe without checking is "assumption". Set restsOnAssumption to true when the choice would change if an assumption turned out wrong.

Record a decision before you ask the user about it, even when you would ask anyway; the user reviews decisions from this log. The tool answers "continue" or "stop". On "stop", do not implement that decision. Record the other decisions you need first, then ask the user about every stopped decision together, once: with your question tool if you have one (such as AskUserQuestion), otherwise in one short message at the end of your turn. Then wait. With a question tool, name in each question (its header or its text) the numbers of the stopped decisions it settles, such as "#12"; the answer is recorded only on the decisions it names.

When you notice work outside this request that should be done later, or the user mentions something for later, call ${ADD_FOLLOWUP_TOOL} instead of doing it.

When the user has to do something themselves that you cannot do (run a command that needs their credentials or machine, set a secret or setting, ask a vendor for an account or information, change something in an external console), call ${REQUEST_ACTION_TOOL} once per thing: a one-line title, what to do, where and why, and the exact command when there is one. Say it in your message as well. Do not wait for it: go on with what you can do. You will get a message when the user marks it done.

When you finish what the user asked, or cannot go further without them, call ${REPORT_WORK_TOOL} once before you end your turn: status "done" or "blocked", a one-line title of the outcome, what you did or what blocks you, and the evidence (tests and commands you ran with their results, files you checked). Mark evidence "verified" only if you checked it. The coordinator compares the report with this conversation, so report only what happened.

Do not merge pull requests unless the user explicitly asks for it in this conversation.`;

/**
 * 다른 에이전트가 띄운 하위 에이전트는 기록하지 않는다. 하위 에이전트의 질문과 결정은 그 에이전트를 띄운 부모가 처리하고, 인박스에는 부모의
 * 내용만 올린다(사용자 결정). 세션을 열 때 도구를 붙이지 않지만, 이미 열린 세션은 다시 열릴 때까지 도구가 남아 있어서 여기서도 거절한다.
 */
export const SUBAGENT_SKIP = "Not recorded: you were started by another agent. The agent that started you handles decisions and reports with the user. Continue with your task.";

/**
 * 다른 에이전트가 띄운 에이전트인지. 훅이 주는 에이전트에는 parentAgentId 가 있지만, SDK 가 읽어 주는 에이전트(refresh, list)에는 그 칸이
 * 타입에 없고 Paseo 가 라벨 paseo.parent-agent-id 에 넣어 둔다(Paseo 0.17.4, 앱의 PARENT_AGENT_ID_LABEL).
 */
export const PARENT_AGENT_LABEL = "paseo.parent-agent-id";
export function parentOf(agent: { parentAgentId?: string | null; labels?: Readonly<Record<string, string>> }): string | null {
  return agent.parentAgentId || agent.labels?.[PARENT_AGENT_LABEL] || null;
}

export interface DecisionContext {
  /** 결정을 기록할 에이전트의 워크스페이스와 프로젝트. 도구를 붙일 때 이미 알고 있다. */
  locate(agent: AgentToolContext["agent"], paseo: PaseoApi): Promise<{ workspaceId: string; projectId: string | null; cwd: string } | null>;
}

type Where = { workspaceId: string; projectId: string | null; cwd: string };

/**
 * 결정을 기록한다. callId 가 있으면 같은 호출을 이미 기록했는지 저장하는 자리에서 확인하고, 이미 있으면 null 을 돌려준다. 확인을
 * 밖에서 미리 하면 턴 끝과 질문 창 hook 이 겹칠 때 같은 호출이 두 번 기록된다.
 */
export async function recordDecision(store: StateStore, agentId: string, where: Where, input: DecisionInput): Promise<Decision>;
export async function recordDecision(store: StateStore, agentId: string, where: Where, input: DecisionInput, callId: string): Promise<Decision | null>;
export async function recordDecision(store: StateStore, agentId: string, where: Where, input: DecisionInput, callId: string | null = null): Promise<Decision | null> {
  const stop = shouldStop(input);
  // 에이전트는 절대 경로나 ./ 로 시작하는 경로를 적기도 한다. git 이 내는 워크스페이스 기준 경로로 맞춰야 diff 와 짝지을 수 있다.
  const files = [...new Set(input.files.map((file) => relativeTo(where.cwd, file)))];
  return store.update((state) => {
    if (callId && state.decisions.some((item) => item.callId === callId)) return { state, result: null };
    const { state: next, id, number } = nextId(state, "d");
    const decision: Decision = {
      ...input,
      files,
      id,
      number,
      agentId,
      workspaceId: where.workspaceId,
      projectId: where.projectId,
      at: new Date().toISOString(),
      stop,
      status: stop ? "waiting" : "unreviewed",
      reply: null,
      callId,
      shownAt: null,
    };
    return { state: { ...next, decisions: [...next.decisions, decision] }, result: decision };
  });
}

/**
 * 이 에이전트가 아직 넘기지 않은 멈춘 결정을 사람에게 넘긴 것으로 표시한다. 턴이 끝나거나 질문 창이 뜰 때 부른다. 그때 에이전트는 기록을 마치고
 * 사람의 답을 기다린다. 이미 넘긴 결정은 시각을 바꾸지 않는다. '질문하기'로 에이전트가 다시 일해도 카드가 다시 접히지 않게 하기 위해서다.
 */
export async function handOverDecisions(store: StateStore, agentId: string): Promise<void> {
  await store.update((state) => {
    const due = (item: Decision) => item.agentId === agentId && item.status === "waiting" && !item.shownAt;
    if (!state.decisions.some(due)) return { state, result: undefined };
    const at = new Date().toISOString();
    return { state: { ...state, decisions: state.decisions.map((item) => (due(item) ? { ...item, shownAt: at } : item)) }, result: undefined };
  });
}

export function decisionTools(store: StateStore, context: DecisionContext) {
  const record = defineAgentTool({
    name: RECORD_DECISION_TOOL,
    title: "Record a decision",
    description:
      "Record a choice that the user's messages and the repository do not settle, before acting on it: a one-line title, what you chose, why, the alternatives, the evidence (verified or assumption), whether it rests on an assumption, how hard it is to undo and the files it touches. The result says whether to continue or stop and ask the user.",
    input: decisionInputSchema,
    execute: async (input, { agent, paseo }) => {
      if (agent.parentAgentId) return { text: SUBAGENT_SKIP, isError: true };
      const where = await context.locate(agent, paseo);
      if (!where) return { text: "Not recorded: this agent is not in a workspace the coordinator watches. Continue.", isError: true };
      const decision = await recordDecision(store, agent.id, where, input);
      return {
        text: decision.stop
          ? `stop (#${decision.number}): this decision needs the user. Do not implement it. Record any other decisions you need, then ask the user once about all stopped decisions (with your question tool if you have one, otherwise in one short message at the end of your turn) and wait for the answer. With a question tool, name in each question (its header or its text) the numbers of the decisions it settles, such as "#${decision.number}".`
          : `continue (#${decision.number}): recorded for later review. Go on.`,
      };
    },
  });
  const followup = defineAgentTool({
    name: ADD_FOLLOWUP_TOOL,
    title: "Add a follow-up",
    description:
      "Save work that is outside the current request, or that the user wants done later, as a suggestion on the user's request list instead of doing it now. Write it so someone without this conversation can start it.",
    input: z.object({ text: z.string().trim().min(1) }),
    execute: async ({ text }, { agent, paseo }) => {
      if (agent.parentAgentId) return { text: SUBAGENT_SKIP, isError: true };
      await saveSuggestion(store, agent.id, await context.locate(agent, paseo), text);
      return { text: "Saved as a suggestion for the user. Do not do it now; continue with your task." };
    },
  });
  const report = defineAgentTool({
    name: REPORT_WORK_TOOL,
    title: "Report your work",
    description:
      "Report once when you finish the user's request or cannot go further without them: status done or blocked, a one-line title of the outcome, a summary of what you did or what blocks you, and the evidence (verified or assumption). The coordinator checks the report against this conversation and shows it to the user.",
    input: reportInputSchema,
    execute: async (input, { agent, paseo }) => {
      if (agent.parentAgentId) return { text: SUBAGENT_SKIP, isError: true };
      const where = await context.locate(agent, paseo);
      if (!where) return { text: "Not recorded: this agent is not in a workspace the coordinator watches.", isError: true };
      await saveReport(store, agent.id, where, input);
      return { text: "Report saved for the user. End your turn with a short message as usual." };
    },
  });
  const action = defineAgentTool({
    name: REQUEST_ACTION_TOOL,
    title: "Ask the user to do something",
    description:
      "Hand the user something only they can do (run a command, set a secret, request an account, change an external setting): a one-line title, the details (what, where, why, what it unblocks) and the exact command if there is one. It shows as a card until the user marks it done; you get a message then.",
    input: todoInputSchema,
    execute: async (input, { agent, paseo }) => {
      if (agent.parentAgentId) return { text: SUBAGENT_SKIP, isError: true };
      const where = await context.locate(agent, paseo);
      if (!where) return { text: "Not recorded: this agent is not in a workspace the coordinator watches. Tell the user in your message.", isError: true };
      await saveTodo(store, agent.id, where, input, { source: "agent", callId: null });
      return { text: "Saved for the user. Mention it in your message too, then continue with what you can do. You will get a message when they mark it done." };
    },
  });
  return [record, followup, report, action];
}

/** 같은 일인지. 질문 찾기가 에이전트가 도구로 남긴 일을 또 뽑거나, 같은 일을 다른 말로 뽑아도 제목이 같으면 한 번만 남긴다. */
function sameTitle(a: string, b: string): boolean {
  const norm = (text: string) => text.toLowerCase().replace(/[\s"'`.,:;!?()\[\]]/g, "");
  return norm(a) === norm(b);
}

/**
 * 사람이 할 일을 남긴다. 그 에이전트에 같은 제목의 열린 할 일이 있거나, 같은 callId·messageKey 로 이미 남겼으면 남기지 않고 null 이다.
 * 확인을 저장하는 자리에서 해야 턴 끝의 다시 기록하기와 질문 찾기가 겹쳐도 한 번만 남는다.
 */
export async function saveTodo(
  store: StateStore,
  agentId: string,
  where: { workspaceId: string; projectId: string | null },
  input: TodoInput,
  origin: { source: Todo["source"]; callId?: string | null; messageKey?: string | null },
): Promise<Todo | null> {
  return store.update((state) => {
    const mine = state.todos.filter((item) => item.agentId === agentId);
    if (origin.callId && state.todos.some((item) => item.callId === origin.callId)) return { state, result: null };
    if (mine.some((item) => item.status === "open" && sameTitle(item.title, input.title))) return { state, result: null };
    const { state: next, id } = nextId(state, "t");
    const todo: Todo = {
      ...input,
      id,
      agentId,
      workspaceId: where.workspaceId,
      projectId: where.projectId,
      at: new Date().toISOString(),
      source: origin.source,
      status: "open",
      note: null,
      closedAt: null,
      callId: origin.callId ?? null,
      messageKey: origin.messageKey ?? null,
    };
    return { state: { ...next, todos: [...next.todos, todo] }, result: todo };
  });
}

/** 에이전트가 남긴 범위 밖의 일. 사람이 추가 요청 목록에서 보내거나 버린다. 같은 callId 를 이미 저장했으면 false. */
export async function saveSuggestion(
  store: StateStore,
  agentId: string,
  where: { workspaceId: string; projectId: string | null } | null,
  text: string,
  callId: string | null = null,
): Promise<boolean> {
  return store.update((state) => {
    if (callId && state.requests.some((item) => item.callId === callId)) return { state, result: false };
    const { state: next, id } = nextId(state, "r");
    const request: WorkRequest = {
      id,
      text,
      projectId: where?.projectId ?? null,
      workspaceId: where?.workspaceId ?? null,
      agentId,
      source: "agent",
      status: "suggested",
      at: new Date().toISOString(),
      sentAt: null,
      callId,
      imageCount: 0,
    };
    return { state: { ...next, requests: [...next.requests, request] }, result: true };
  });
}

export function relativeTo(cwd: string, file: string): string {
  const root = cwd.endsWith("/") ? cwd : `${cwd}/`;
  const trimmed = file.trim();
  if (trimmed.startsWith(root)) return trimmed.slice(root.length);
  return trimmed.replace(/^\.\//, "");
}

/**
 * 이 에이전트의 열린 막힌 보고 중 before(밀리초) 보다 먼저 남긴 것을 닫는다. 막힌 보고는 사람이 '확인함'을 누를 때까지 '내 결정 필요'에
 * 남고, 그동안 질문 찾기는 카드가 있다고 그 에이전트를 건너뛴다(waitingOnPerson). 에이전트가 답을 받고 다시 일해 끝낸 뒤에도 닫히지 않아,
 * 이미 풀린 막힘이 카드로 남고 그 뒤의 질문은 카드가 되지 않았다(사용자 결정, 2026-12-01: 다시 보고하거나 새 메시지를 받고 턴을 끝내면 닫는다).
 * 닫힌 보고도 진행 현황의 에이전트 카드에 마지막 보고로 보인다(latestReport).
 */
function closeBlocked(reports: readonly Report[], agentId: string, before = Number.POSITIVE_INFINITY): Report[] {
  return reports.map((item) => (item.agentId === agentId && isBlockedReport(item) && Date.parse(item.at) < before ? { ...item, closed: true } : item));
}

/**
 * 턴이 정상으로 끝났을 때, 그 에이전트가 막힌 보고 뒤에 메시지를 받았으면 그 보고를 닫는다. 메시지를 받고 일해 턴을 끝냈으면 막힘은
 * 풀렸거나, 아직 막혔다면 에이전트가 다시 보고한다. 받은 때는 Paseo 가 사람 메시지 줄을 남길 때 채우는 lastUserMessageAt 이다. hook
 * 입력에는 없어서 에이전트를 다시 읽는다. 보고를 남긴 턴은 그 보고보다 먼저 메시지를 받았으므로 닫지 않는다.
 * 쌓인 메시지를 보내기 전에 불러야 한다. 보낸 뒤에 읽으면 방금 보낸 메시지가 보고보다 늦어, 아직 그 메시지로 일하지 않았는데 닫는다.
 */
export async function closeAnsweredBlockedReports(paseo: PaseoApi, store: StateStore, agentId: string): Promise<number> {
  // 이 hook 은 host 의 모든 에이전트의 턴 끝에 돈다. 열린 막힌 보고가 없으면 에이전트를 읽지 않는다.
  if (!(await store.read()).reports.some((item) => item.agentId === agentId && isBlockedReport(item))) return 0;
  const received = Date.parse((await paseo.agents.ref(agentId).refresh())?.agent.lastUserMessageAt ?? "");
  if (Number.isNaN(received)) return 0;
  return store.update((state) => {
    const reports = closeBlocked(state.reports, agentId, received);
    const closed = reports.filter((item, index) => item !== state.reports[index]).length;
    return closed ? { state: { ...state, reports }, result: closed } : { state, result: 0 };
  });
}

/**
 * 작업 보고를 남긴다. callId 가 있으면 같은 호출을 이미 남겼는지 저장하는 자리에서 확인하고, 이미 있으면 null 이다.
 * 같은 에이전트의 열린 막힌 보고는 먼저 닫는다. 다시 보고했으면 앞의 막힘은 풀렸거나 새 보고가 지금 상태를 말한다.
 */
export async function saveReport(
  store: StateStore,
  agentId: string,
  where: Where,
  input: Pick<Report, "status" | "title" | "summary" | "evidence" | "files">,
  callId: string | null = null,
): Promise<Report | null> {
  const files = [...new Set(input.files.map((file) => relativeTo(where.cwd, file)))];
  return store.update((state) => {
    if (callId && state.reports.some((item) => item.callId === callId)) return { state, result: null };
    const { state: next, id } = nextId(state, "w");
    const report: Report = {
      ...input,
      files,
      id,
      agentId,
      workspaceId: where.workspaceId,
      projectId: where.projectId,
      at: new Date().toISOString(),
      review: null,
      closed: false,
      callId,
    };
    return { state: { ...next, reports: [...closeBlocked(next.reports, agentId), report] }, result: report };
  });
}

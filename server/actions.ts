import { answerMessage, askMessage, redoMessage, requestMessage, revertMessage, todoDoneMessage } from "../shared/messages";
import { ANSWERED_IN_QUESTION_WINDOW, type Ask, type Decision, REVIEWABLE_STATUSES, type WorkRequest } from "../shared/model";
import { CoordinatorError } from "../shared/errors";
import type { MessageImage } from "../shared/images";
import { AgentGoneError, type Outbox } from "./outbox";
import type { PaseoApi } from "./paseo-api";
import { type StateStore, nextId } from "./store";
import type { Exchange } from "./timeline";

// 에이전트에게 가는 문장은 shared/messages.ts 에서 만든다. 화면이 같은 파일로 그 문장을 다시 알아본다.

const REVIEWABLE = new Set<Decision["status"]>(REVIEWABLE_STATUSES);

/** 사람이 카드에서 하는 일. 상태를 바꾸고, 에이전트에게 보낼 말이 있으면 outbox 로 보낸다. */
export class Actions {
  constructor(
    private readonly store: StateStore,
    private readonly outbox: Outbox,
  ) {}

  /**
   * 에이전트의 멈춘 결정에 한 번에 답한다. 에이전트는 멈출 때 모든 결정을 한 메시지로 물었으므로 답도 한 메시지로 간다.
   * 사진은 그 메시지에 붙어 가고, 결정에는 장 수만 남는다.
   */
  async answer(paseo: PaseoApi, agentId: string, text: string, images: readonly MessageImage[] = []): Promise<{ delivery: "sent" | "queued" }> {
    await this.outbox.ensureReachable(paseo, agentId);
    const at = new Date().toISOString();
    const answered = await this.store.update((state) => {
      const waiting = state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting");
      if (!waiting.length) return { state, result: [] as Decision[] };
      const ids = new Set(waiting.map((item) => item.id));
      return {
        state: {
          ...state,
          decisions: state.decisions.map((item) => (ids.has(item.id) ? { ...item, status: "answered" as const, reply: { text, at, imageCount: images.length } } : item)),
        },
        result: waiting,
      };
    });
    if (!answered.length) throw new CoordinatorError("noWaitingDecision", "This agent has no decision waiting for an answer.");
    return { delivery: await this.outbox.deliver(paseo, agentId, answerMessage(answered, text), { images }) };
  }

  /**
   * 기록하고 진행한 결정을 확인한다. approved 는 그대로 둔다. revert 는 그 결정으로 바뀐 것을 원래대로 돌리라고 보내고,
   * undo 는 사람이 쓴 방식으로 바꿔서 다시 하라고 보낸다. 에이전트마다 메시지 하나로 간다.
   */
  async review(
    paseo: PaseoApi,
    input: { decisionIds: string[]; verdict: "approved" | "revert" | "undo"; text: string | null; images?: readonly MessageImage[] },
  ): Promise<{ delivery: "sent" | "queued" | "none" }> {
    const note = input.text?.trim() || null;
    const images = input.verdict === "approved" ? [] : (input.images ?? []);
    if (input.verdict === "undo" && !note) throw new Error("Write what to do instead.");
    const at = new Date().toISOString();
    const wanted = new Set(input.decisionIds);
    if (input.verdict !== "approved") {
      const agents = new Set((await this.store.read()).decisions.filter((item) => wanted.has(item.id)).map((item) => item.agentId));
      for (const agentId of agents) await this.outbox.ensureReachable(paseo, agentId);
    }
    const changed = await this.store.update((state) => {
      const targets = state.decisions.filter((item) => wanted.has(item.id) && REVIEWABLE.has(item.status));
      if (!targets.length) return { state, result: [] as Decision[] };
      const ids = new Set(targets.map((item) => item.id));
      return {
        state: {
          ...state,
          decisions: state.decisions.map((item) =>
            ids.has(item.id) ? { ...item, status: input.verdict, reply: input.verdict === "approved" ? item.reply : { text: note ?? "", at, imageCount: images.length } } : item,
          ),
        },
        result: targets,
      };
    });
    if (!changed.length) throw new CoordinatorError("notReviewable", "These decisions cannot be reviewed now.");
    if (input.verdict === "approved") return { delivery: "none" };
    const byAgent = new Map<string, Decision[]>();
    for (const item of changed) byAgent.set(item.agentId, [...(byAgent.get(item.agentId) ?? []), item]);
    let delivery: "sent" | "queued" = "sent";
    for (const [agentId, decisions] of byAgent) {
      const message = input.verdict === "revert" ? revertMessage(decisions, note) : redoMessage(decisions, note ?? "");
      if ((await this.outbox.deliver(paseo, agentId, message, { images })) === "queued") delivery = "queued";
    }
    return { delivery };
  }

  /** 워크스페이스에 추가 요청을 넣는다. 에이전트가 쉬면 바로 받고, 일하는 중이면 턴이 끝난 뒤 순서대로 받는다. */
  async addRequest(paseo: PaseoApi, input: { workspaceId: string; agentId: string; text: string; projectId: string | null; images?: readonly MessageImage[] }) {
    const images = input.images ?? [];
    // 화면이 고른 에이전트와 워크스페이스가 어긋나면 요청은 한 워크스페이스에 기록되고 다른 워크스페이스의 에이전트가 받는다.
    const snapshot = await this.outbox.ensureReachable(paseo, input.agentId);
    if (snapshot.agent.workspaceId !== input.workspaceId) {
      throw new CoordinatorError("agentNotInWorkspace", "This agent is not in the workspace the request is for. Nothing was sent.");
    }
    const id = await this.store.update((state) => {
      const { state: next, id } = nextId(state, "r");
      const request: WorkRequest = {
        id,
        text: input.text,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        source: "human",
        status: "queued",
        at: new Date().toISOString(),
        sentAt: null,
        callId: null,
        imageCount: images.length,
      };
      return { state: { ...next, requests: [...next.requests, request] }, result: id };
    });
    return { delivery: await this.outbox.deliver(paseo, input.agentId, requestMessage(input.text), { requestId: id, images }) };
  }

  /** 에이전트가 남긴 제안을 사람이 고른 에이전트에게 추가 요청으로 보낸다. */
  async sendSuggestion(paseo: PaseoApi, id: string, agentId: string) {
    await this.outbox.ensureReachable(paseo, agentId);
    const request = await this.store.update((state) => {
      const found = state.requests.find((item) => item.id === id);
      if (!found || found.status !== "suggested") return { state, result: null };
      return {
        state: { ...state, requests: state.requests.map((item) => (item.id === id ? { ...item, status: "queued" as const, agentId } : item)) },
        result: found,
      };
    });
    if (!request) throw new CoordinatorError("suggestionClosed", "This suggestion is no longer open.");
    return { delivery: await this.outbox.deliver(paseo, agentId, requestMessage(request.text), { requestId: id }) };
  }

  /** 받기 전의 요청을 취소하거나 제안을 버린다. 이미 보낸 요청은 취소할 수 없다. */
  async dismissRequest(id: string): Promise<Record<string, never>> {
    const request = (await this.store.read()).requests.find((item) => item.id === id);
    if (!request || (request.status !== "queued" && request.status !== "suggested")) throw new CoordinatorError("requestClosed", "This request was already sent or closed.");
    if (request.status === "queued" && !(await this.outbox.withdraw(id))) throw new CoordinatorError("requestSent", "This request was already sent.");
    await this.store.update((state) => ({
      state: { ...state, requests: state.requests.map((item) => (item.id === id ? { ...item, status: "dismissed" as const } : item)) },
      result: undefined,
    }));
    return {};
  }

  async markSent(requestIds: readonly string[]): Promise<void> {
    const ids = new Set(requestIds);
    const at = new Date().toISOString();
    await this.store.update((state) => ({
      state: { ...state, requests: state.requests.map((item) => (ids.has(item.id) ? { ...item, status: "sent" as const, sentAt: at } : item)) },
      result: undefined,
    }));
  }

  /**
   * 결정하기 전에 에이전트에게 묻는다. 에이전트가 질문 창으로 묻는 중이면 그 질문 창을 이 질문으로 돌려보낸다(답하고 다시 물으라고).
   * 아니면 쉴 때 메시지로 보낸다. 에이전트의 다음 응답이 답으로 카드에 붙는다(index.server.ts 의 턴·권한 hook).
   * 질문 창의 답(respondToPermission)에는 사진 칸이 없다. 사진을 버리고 글만 보내면 사람은 사진도 갔다고 믿으므로, 그때는 보내지 않는다.
   */
  async ask(paseo: PaseoApi, agentId: string, text: string, images: readonly MessageImage[] = []): Promise<Record<string, never>> {
    const snapshot = await paseo.agents.ref(agentId).refresh();
    if (!snapshot || snapshot.agent.archivedAt) throw new AgentGoneError(agentId);
    const question = (snapshot.agent.pendingPermissions ?? []).find((request) => request.kind === "question");
    if (question && images.length) throw new CoordinatorError("imagesInQuestionWindow", "Photos cannot go into the agent's question window. Nothing was sent.");
    await this.store.update((state) => {
      const { state: next, id } = nextId(state, "q");
      const ask: Ask = { id, agentId, text, at: new Date().toISOString(), answer: null, answeredAt: null, imageCount: images.length };
      return { state: { ...next, asks: [...next.asks, ask] }, result: undefined };
    });
    const message = askMessage(text);
    if (question) {
      await paseo.agents.ref(agentId).respondToPermission({ requestId: question.id, response: { behavior: "deny", message } });
    } else {
      await this.outbox.deliver(paseo, agentId, message, { images });
    }
    return {};
  }

  /**
   * 코디네이터 판정 카드에서 사람이 쓴 답장(추천을 그대로 두거나 고친 것)을 보낸다. 사람의 말이라 그대로 보낸다.
   * 판정은 먼저 내린다. 같은 답장이 두 번 가지 않게 하고, 보낸 뒤 대화가 바뀌어 판정이 낡기 때문이다.
   */
  async replyJudgment(paseo: PaseoApi, agentId: string, text: string, images: readonly MessageImage[] = []): Promise<{ delivery: "sent" | "queued" }> {
    await this.outbox.ensureReachable(paseo, agentId);
    const had = await this.store.update((state) => {
      if (!state.judgments.some((item) => item.agentId === agentId && item.kind !== "idle")) return { state, result: false };
      return { state: { ...state, judgments: state.judgments.filter((item) => item.agentId !== agentId) }, result: true };
    });
    if (!had) throw new CoordinatorError("noJudgment", "This judgment is no longer open.");
    return { delivery: await this.outbox.deliver(paseo, agentId, text, { images }) };
  }

  async dismissJudgment(agentId: string): Promise<Record<string, never>> {
    await this.store.update((state) =>
      state.judgments.some((item) => item.agentId === agentId)
        ? { state: { ...state, judgments: state.judgments.filter((item) => item.agentId !== agentId) }, result: undefined }
        : { state, result: undefined },
    );
    return {};
  }

  async closeReport(id: string): Promise<Record<string, never>> {
    const closed = await this.store.update((state) => {
      if (!state.reports.some((item) => item.id === id && !item.closed)) return { state, result: false };
      return { state: { ...state, reports: state.reports.map((item) => (item.id === id ? { ...item, closed: true } : item)) }, result: true };
    });
    if (!closed) throw new CoordinatorError("reportClosed", "This report is already closed.");
    return {};
  }

  /**
   * 사람이 할 일을 했다고 닫고 그 에이전트에게 알린다. 에이전트가 쉴 때 받는다. 에이전트는 그 일을 기다리지 않고 진행했을 수 있어서,
   * 됐는지 확인하고 이어 가라고 한다. 받을 에이전트가 없으면 닫지 않는다. 닫은 뒤 보내지 못하면 사람은 했다는 말이 갔다고 믿는다.
   */
  async doneTodo(paseo: PaseoApi, id: string, note: string, images: readonly MessageImage[] = []): Promise<{ delivery: "sent" | "queued" }> {
    const found = (await this.store.read()).todos.find((item) => item.id === id);
    if (!found || found.status !== "open") throw new CoordinatorError("todoClosed", "This task is already closed.");
    await this.outbox.ensureReachable(paseo, found.agentId);
    const at = new Date().toISOString();
    const text = note.trim() || null;
    const closed = await this.store.update((state) => {
      if (!state.todos.some((item) => item.id === id && item.status === "open")) return { state, result: false };
      return { state: { ...state, todos: state.todos.map((item) => (item.id === id ? { ...item, status: "done" as const, note: text, closedAt: at } : item)) }, result: true };
    });
    if (!closed) throw new CoordinatorError("todoClosed", "This task is already closed.");
    return { delivery: await this.outbox.deliver(paseo, found.agentId, todoDoneMessage(found.title, text), { images }) };
  }

  async dismissTodo(id: string): Promise<Record<string, never>> {
    const at = new Date().toISOString();
    const closed = await this.store.update((state) => {
      if (!state.todos.some((item) => item.id === id && item.status === "open")) return { state, result: false };
      return { state: { ...state, todos: state.todos.map((item) => (item.id === id ? { ...item, status: "dismissed" as const, closedAt: at } : item)) }, result: true };
    });
    if (!closed) throw new CoordinatorError("todoClosed", "This task is already closed.");
    return {};
  }

  /**
   * 답을 기다리는 물음에 에이전트의 답을 붙인다. 에이전트가 턴을 끝내거나 다시 질문 창을 띄울 때 부른다. 물음마다 askReply 로 답을 고른다.
   * 질문 창이 뜰 때는 questions 에 그 질문 창의 질문을 준다. 물음이 닿은 뒤 에이전트가 말 없이 곧바로 질문 창을 띄웠으면, 물음에 대한
   * 대답이 그 질문에 들어 있으므로 그것을 답으로 남긴다(사용자 결정). 남기지 않으면 물음이 열린 채 남는다.
   */
  async recordAskAnswer(agentId: string, exchanges: readonly Exchange[], questions: readonly string[] = []): Promise<void> {
    const at = new Date().toISOString();
    await this.store.update((state) => {
      let changed = false;
      const asks = state.asks.map((item) => {
        if (item.agentId !== agentId || item.answer) return item;
        const reply = askReply(exchanges, item);
        const text = reply === null ? "" : reply || questions.join("\n").trim();
        if (!text) return item;
        changed = true;
        return { ...item, answer: text, answeredAt: at };
      });
      return { state: changed ? { ...state, asks } : state, result: undefined };
    });
  }
}

/**
 * 질문하기 한 건의 답이 될 에이전트의 말. 물음이 담긴 사람 줄(쉴 때 보낸 메시지, 또는 질문 창을 거절하며 보낸 글. 후자는
 * withQuestionWindows 가 대화에 끼워 넣는다) 다음부터 그다음 사람 줄 전까지 에이전트가 쓴 말이다. 대화의 마지막 에이전트 메시지를 답으로
 * 쓰면 두 가지가 틀렸다. 일하는 중에 물으면 물음이 outbox 에서 기다리는 동안 턴이 끝나, 물음이 닿기 전의 말(코드 리뷰 결과)이 답이
 * 됐다. 같은 턴에서 이어 물으면 앞 답까지 함께 붙었다.
 * 물음이 아직 닿지 않았으면 null, 닿았지만 에이전트가 아직 아무 말도 하지 않았으면 빈 글이다. 같은 글로 두 번 물었을 수 있어서,
 * 물은 시각보다 이른 줄은 그 물음으로 보지 않는다.
 */
export function askReply(exchanges: readonly Exchange[], ask: Pick<Ask, "text" | "at">): string | null {
  const message = askMessage(ask.text).trim();
  const since = Date.parse(ask.at);
  const start = exchanges.findIndex(
    (item) => item.role === "user" && item.text.includes(message) && (!item.at || Number.isNaN(Date.parse(item.at)) || Date.parse(item.at) >= since),
  );
  if (start < 0) return null;
  const reply: string[] = [];
  for (const item of exchanges.slice(start + 1)) {
    if (item.role === "user" || item.role === "answer") break;
    if (item.role === "agent") reply.push(item.text);
  }
  return reply.join("\n").trim();
}

/** 질문 창의 질문 하나와 그 답. numbers 는 그 질문이 가리킨 결정 번호(#12)다. */
interface AnsweredQuestion {
  line: string;
  numbers: ReadonlySet<number>;
}

/** 글에 쓴 결정 번호(#12). #12 가 #123 에 걸리지 않도록 숫자 전체를 읽는다. */
function decisionNumbers(texts: readonly string[]): Set<number> {
  const numbers = new Set<number>();
  for (const text of texts) for (const match of text.matchAll(/#(\d+)/g)) numbers.add(Number(match[1]));
  return numbers;
}

/**
 * 질문 창의 답을 질문마다 읽는다. answers 의 키는 질문 문장이거나 header 다(Paseo 앱은 header 로, 이 플러그인의 카드는 질문 문장으로
 * 보낸다). 에이전트는 결정 번호를 header 에 쓰기도 하고 질문 문장에 쓰기도 해서, updatedInput.questions 가 있으면 키와 같은 질문을
 * 찾아 그 질문의 header 와 문장에서도 번호를 읽는다.
 */
function answeredQuestions(updatedInput: unknown): AnsweredQuestion[] {
  const input = (updatedInput ?? {}) as { answers?: Record<string, unknown>; questions?: unknown };
  const asked = (Array.isArray(input.questions) ? input.questions : []) as { question?: unknown; header?: unknown }[];
  return Object.entries(input.answers ?? {}).map(([key, answer]) => {
    const match = asked.find((item) => item.question === key || item.header === key);
    const texts = [key, match?.header, match?.question].filter((text): text is string => typeof text === "string");
    return { line: `${key}: ${String(answer)}`, numbers: decisionNumbers(texts) };
  });
}

/**
 * 질문 창에서 받은 답을 멈춘 결정에 남긴다. 에이전트는 답을 질문 창으로 이미 받았으므로 따로 보내지 않는다. 답은 질문마다
 * "질문: 답" 으로 적는다.
 * 질문 창에는 어느 결정을 묻는지 적는 칸이 없다. 예전에는 그 에이전트의 멈춘 결정 모두에 같은 답을 남겨서, 권한 모드만 물은 질문
 * 창의 답이 묻지도 않은 결정(#300)에도 남았다. 그래서 에이전트에게 질문마다 결정 번호(#12)를 쓰게 하고(AGENT_INSTRUCTIONS), 답한
 * 질문이 모두 이 에이전트의 답 대기 결정 번호를 하나 이상 가리킬 때만 좁힌다. 가리킨 결정은 그 결정을 가리킨 줄만 답으로 남기고,
 * 어느 질문도 가리키지 않은 결정은 답 대기로 남아 카드에서 답한다(사용자 결정, 2026-12-01). 번호가 없거나 답 대기가 아닌 번호만
 * 가리키는 질문이 하나라도 있으면 어느 결정의 답인지 알 수 없으므로 예전처럼 모든 답 대기 결정에 모든 줄을 남긴다. 번호를 쓰지 않는
 * 에이전트나 지침이 바뀌기 전에 열린 세션에서 답이 사라지지 않게 하기 위해서다.
 */
export async function answerFromQuestion(store: StateStore, agentId: string, updatedInput: unknown): Promise<number> {
  const answered = answeredQuestions(updatedInput);
  const at = new Date().toISOString();
  return store.update((state) => {
    const waiting = state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting");
    if (!waiting.length) return { state, result: 0 };
    const waitingNumbers = new Set(waiting.map((item) => item.number));
    const narrowed = answered.length > 0 && answered.every((item) => [...item.numbers].some((number) => waitingNumbers.has(number)));
    const replies = new Map<string, string>();
    for (const decision of waiting) {
      const lines = answered.filter((item) => !narrowed || item.numbers.has(decision.number)).map((item) => item.line);
      if (narrowed && !lines.length) continue;
      replies.set(decision.id, lines.join("\n") || ANSWERED_IN_QUESTION_WINDOW);
    }
    return {
      state: {
        ...state,
        decisions: state.decisions.map((item) => {
          const text = replies.get(item.id);
          return text === undefined ? item : { ...item, status: "answered" as const, reply: { text, at, imageCount: 0 } };
        }),
      },
      result: replies.size,
    };
  });
}

import { answerMessage, askMessage, redoMessage, requestMessage, revertMessage, todoDoneMessage } from "../shared/messages";
import { ANSWERED_IN_QUESTION_WINDOW, type Decision, REVIEWABLE_STATUSES, type WorkRequest } from "../shared/model";
import { CoordinatorError } from "../shared/errors";
import { AgentGoneError, type Outbox } from "./outbox";
import type { PaseoApi } from "./paseo-api";
import { type StateStore, nextId } from "./store";

// 에이전트에게 가는 문장은 shared/messages.ts 에서 만든다. 화면이 같은 파일로 그 문장을 다시 알아본다.

const REVIEWABLE = new Set<Decision["status"]>(REVIEWABLE_STATUSES);

/** 사람이 카드에서 하는 일. 상태를 바꾸고, 에이전트에게 보낼 말이 있으면 outbox 로 보낸다. */
export class Actions {
  constructor(
    private readonly store: StateStore,
    private readonly outbox: Outbox,
  ) {}

  /** 에이전트의 멈춘 결정에 한 번에 답한다. 에이전트는 멈출 때 모든 결정을 한 메시지로 물었으므로 답도 한 메시지로 간다. */
  async answer(paseo: PaseoApi, agentId: string, text: string): Promise<{ delivery: "sent" | "queued" }> {
    await this.outbox.ensureReachable(paseo, agentId);
    const at = new Date().toISOString();
    const answered = await this.store.update((state) => {
      const waiting = state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting");
      if (!waiting.length) return { state, result: [] as Decision[] };
      const ids = new Set(waiting.map((item) => item.id));
      return {
        state: {
          ...state,
          decisions: state.decisions.map((item) => (ids.has(item.id) ? { ...item, status: "answered" as const, reply: { text, at } } : item)),
        },
        result: waiting,
      };
    });
    if (!answered.length) throw new CoordinatorError("noWaitingDecision", "This agent has no decision waiting for an answer.");
    return { delivery: await this.outbox.deliver(paseo, agentId, answerMessage(answered, text)) };
  }

  /**
   * 기록하고 진행한 결정을 확인한다. approved 는 그대로 둔다. revert 는 그 결정으로 바뀐 것을 원래대로 돌리라고 보내고,
   * undo 는 사람이 쓴 방식으로 바꿔서 다시 하라고 보낸다. 에이전트마다 메시지 하나로 간다.
   */
  async review(
    paseo: PaseoApi,
    input: { decisionIds: string[]; verdict: "approved" | "revert" | "undo"; text: string | null },
  ): Promise<{ delivery: "sent" | "queued" | "none" }> {
    const note = input.text?.trim() || null;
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
            ids.has(item.id) ? { ...item, status: input.verdict, reply: input.verdict === "approved" ? item.reply : { text: note ?? "", at } } : item,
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
      if ((await this.outbox.deliver(paseo, agentId, message)) === "queued") delivery = "queued";
    }
    return { delivery };
  }

  /** 워크스페이스에 추가 요청을 넣는다. 에이전트가 쉬면 바로 받고, 일하는 중이면 턴이 끝난 뒤 순서대로 받는다. */
  async addRequest(paseo: PaseoApi, input: { workspaceId: string; agentId: string; text: string; projectId: string | null }) {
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
      };
      return { state: { ...next, requests: [...next.requests, request] }, result: id };
    });
    return { delivery: await this.outbox.deliver(paseo, input.agentId, requestMessage(input.text), id) };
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
    return { delivery: await this.outbox.deliver(paseo, agentId, requestMessage(request.text), id) };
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
   */
  async ask(paseo: PaseoApi, agentId: string, text: string): Promise<Record<string, never>> {
    const snapshot = await paseo.agents.ref(agentId).refresh();
    if (!snapshot || snapshot.agent.archivedAt) throw new AgentGoneError(agentId);
    await this.store.update((state) => {
      const { state: next, id } = nextId(state, "q");
      return { state: { ...next, asks: [...next.asks, { id, agentId, text, at: new Date().toISOString(), answer: null, answeredAt: null }] }, result: undefined };
    });
    const message = askMessage(text);
    const question = (snapshot.agent.pendingPermissions ?? []).find((request) => request.kind === "question");
    if (question) {
      await paseo.agents.ref(agentId).respondToPermission({ requestId: question.id, response: { behavior: "deny", message } });
    } else {
      await this.outbox.deliver(paseo, agentId, message);
    }
    return {};
  }

  /**
   * 코디네이터 판정 카드에서 사람이 쓴 답장(추천을 그대로 두거나 고친 것)을 보낸다. 사람의 말이라 그대로 보낸다.
   * 판정은 먼저 내린다. 같은 답장이 두 번 가지 않게 하고, 보낸 뒤 대화가 바뀌어 판정이 낡기 때문이다.
   */
  async replyJudgment(paseo: PaseoApi, agentId: string, text: string): Promise<{ delivery: "sent" | "queued" }> {
    await this.outbox.ensureReachable(paseo, agentId);
    const had = await this.store.update((state) => {
      if (!state.judgments.some((item) => item.agentId === agentId && item.kind !== "idle")) return { state, result: false };
      return { state: { ...state, judgments: state.judgments.filter((item) => item.agentId !== agentId) }, result: true };
    });
    if (!had) throw new CoordinatorError("noJudgment", "This judgment is no longer open.");
    return { delivery: await this.outbox.deliver(paseo, agentId, text) };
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
  async doneTodo(paseo: PaseoApi, id: string, note: string): Promise<{ delivery: "sent" | "queued" }> {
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
    return { delivery: await this.outbox.deliver(paseo, found.agentId, todoDoneMessage(found.title, text)) };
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
   * 답을 기다리는 질문에 에이전트의 응답을 붙인다. 에이전트가 턴을 끝내거나 다시 질문 창을 띄울 때 부른다.
   * 질문 창이 떠 있을 때 물으면 질문 창을 거절하는 것으로 전해져 대화에 사람 메시지가 남지 않는다. 그래서 같은 턴에서 두 번 물으면
   * 앞 답과 새 답이 이어진 에이전트 메시지로 합쳐져 읽힌다(mergeRuns). 앞 물음의 답으로 시작하면 그 부분을 떼고 새로 쓴 것만 붙인다.
   * 떼고 남은 것이 없으면 아직 새 답을 쓰지 않은 것이다.
   */
  async recordAskAnswer(agentId: string, answer: string | null): Promise<void> {
    if (!answer?.trim()) return;
    const at = new Date().toISOString();
    await this.store.update((state) => {
      const open = state.asks.filter((item) => item.agentId === agentId && !item.answer);
      if (!open.length) return { state, result: undefined };
      const answered = state.asks.filter((item) => item.agentId === agentId && item.answer && item.answeredAt);
      const previous = answered.length ? answered.reduce((a, b) => (b.answeredAt! >= a.answeredAt! ? b : a)).answer : null;
      const text = previous && answer.trim().startsWith(previous) ? answer.trim().slice(previous.length).trim() : answer.trim();
      if (!text) return { state, result: undefined };
      const ids = new Set(open.map((item) => item.id));
      return { state: { ...state, asks: state.asks.map((item) => (ids.has(item.id) ? { ...item, answer: text, answeredAt: at } : item)) }, result: undefined };
    });
  }
}

/**
 * 질문 창에서 받은 답을 멈춘 결정에 남긴다. 에이전트는 답을 질문 창으로 이미 받았으므로 따로 보내지 않는다. 답은 질문마다
 * "질문: 답" 으로 적는다. 질문 창에 어느 결정이 들어 있는지는 알 수 없어서, 그 에이전트의 멈춘 결정 모두에 같은 답을 남긴다.
 */
export async function answerFromQuestion(store: StateStore, agentId: string, updatedInput: unknown): Promise<number> {
  const answers = (updatedInput as { answers?: Record<string, unknown> } | undefined)?.answers ?? {};
  const text = Object.entries(answers)
    .map(([question, answer]) => `${question}: ${String(answer)}`)
    .join("\n");
  const at = new Date().toISOString();
  return store.update((state) => {
    const waiting = state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting");
    if (!waiting.length) return { state, result: 0 };
    const ids = new Set(waiting.map((item) => item.id));
    return {
      state: {
        ...state,
        decisions: state.decisions.map((item) => (ids.has(item.id) ? { ...item, status: "answered" as const, reply: { text: text || ANSWERED_IN_QUESTION_WINDOW, at } } : item)),
      },
      result: waiting.length,
    };
  });
}

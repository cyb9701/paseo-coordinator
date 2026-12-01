import { readSentMessage } from "../shared/messages";
import type { CoordinatorState, QuestionWindow } from "../shared/model";
import type { StateStore } from "./store";
import type { Exchange } from "./timeline";

/** 글에 쓴 결정 번호(#12). 에이전트는 질문 창의 머리말이나 질문 문장에 묻는 결정의 번호를 쓴다(AGENT_INSTRUCTIONS). */
export function decisionNumbers(texts: readonly string[]): Set<number> {
  const numbers = new Set<number>();
  for (const text of texts) for (const match of text.matchAll(/#(\d+)/g)) numbers.add(Number(match[1]));
  return numbers;
}

/** 질문 창 요청에서 질문 문장을 꺼낸다. Paseo 는 provider 와 관계없이 input.questions[].question(없으면 header)으로 준다. */
export function questionsOf(input: unknown): string[] {
  const questions = (input as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions)) return [];
  return questions
    .map((item) => {
      const entry = item as { question?: unknown; header?: unknown };
      return typeof entry.question === "string" ? entry.question : typeof entry.header === "string" ? entry.header : "";
    })
    .filter((text) => text.trim());
}

/** 질문 창이 뜨면 남긴다. 답은 agent.permission.after 에서 같은 requestId 로 채운다. */
export async function rememberQuestionWindow(store: StateStore, agentId: string, request: { id: string; input?: unknown }): Promise<void> {
  const questions = questionsOf(request.input);
  await store.update((state) => {
    if (state.questionWindows.some((item) => item.id === request.id && item.agentId === agentId)) return { state, result: undefined };
    const window: QuestionWindow = { id: request.id, agentId, questions, askedAt: new Date().toISOString(), outcome: null, text: null, resolvedAt: null };
    return { state: { ...state, questionWindows: [...state.questionWindows, window] }, result: undefined };
  });
}

/**
 * 질문 창이 닫히면 결과를 남긴다. 답(answers)의 키는 질문 문장이나 header 이고 값은 고른 답이다(Paseo 앱과 이 플러그인의 카드가
 * 같은 모양으로 보낸다). 거절은 함께 보낸 글을 남긴다. 코디네이터의 '질문하기'도 질문 창을 그 질문으로 거절한다(actions.ask).
 * 남겨 둔 적 없는 요청(플러그인이 꺼져 있던 동안 뜬 질문 창)은 무엇을 물었는지 모르므로 남기지 않는다.
 */
export async function resolveQuestionWindow(
  store: StateStore,
  agentId: string,
  requestId: string,
  resolution: { behavior: "allow"; updatedInput?: unknown } | { behavior: "deny"; message?: string },
): Promise<void> {
  const at = new Date().toISOString();
  await store.update((state) => {
    const open = state.questionWindows.find((item) => item.id === requestId && item.agentId === agentId && item.outcome === null);
    if (!open) return { state, result: undefined };
    let resolved: QuestionWindow;
    if (resolution.behavior === "allow") {
      const answers = (resolution.updatedInput as { answers?: unknown } | undefined)?.answers;
      const lines =
        answers && typeof answers === "object" && !Array.isArray(answers)
          ? Object.entries(answers as Record<string, unknown>).map(([question, answer]) => `${question}: ${Array.isArray(answer) ? answer.join(", ") : String(answer)}`)
          : [];
      resolved = { ...open, outcome: "answered", text: lines.length ? lines.join("\n") : null, resolvedAt: at };
    } else {
      resolved = { ...open, outcome: "declined", text: resolution.message?.trim() || null, resolvedAt: at };
    }
    return { state: { ...state, questionWindows: state.questionWindows.map((item) => (item === open ? resolved : item)) }, result: undefined };
  });
}

/**
 * 사람이 질문 창에 답하지 않고 대화로 방향을 바꾼 결정을 닫는다. 질문 창이 떠 있을 때 사람이 메시지를 보내면 Paseo 는 그 창을 거절로
 * 닫고, 에이전트는 새 메시지대로 일하며 그 결정을 다시 묻지 않는다. 그러면 답이나 archive 말고는 닫을 길이 없어 '내 결정 필요'에 지난
 * 결정이 영영 남았다(#425, 2026-12-01). 턴이 정상으로 끝났을 때 아래가 모두 맞으면 dropped 로 내린다(사용자 결정, 2026-12-01).
 * - 그 결정의 번호를 쓴 마지막 질문 창이 거절로 닫혔다. 코디네이터의 '질문하기'로 돌려보낸 창은 빼는데, 에이전트가 답한 뒤 다시 묻기 때문이다.
 * - 대화의 마지막 사람 메시지가 사람이 직접 쓴 말(또는 추가 요청)이고 그 창이 뜬 뒤에 왔다. 건너뛰기만 누른 창은 카드에서 답하도록 남긴다.
 * - 그 메시지 뒤의 에이전트 말이 그 번호를 쓰지 않았다. 턴 끝 메시지로 다시 물었으면 남긴다.
 * 사람의 말이 그 결정의 답이었는지 새 지시였는지는 가를 수 없다. 어느 쪽이든 에이전트는 그 말대로 움직였으므로 카드로 다시 물을 것이 없다.
 * 대화는 거를 결정이 있을 때만 읽는다(readConversation).
 */
export async function dropOverriddenDecisions(store: StateStore, agentId: string, readConversation: () => Promise<readonly Exchange[]>): Promise<number> {
  const lastWindowOf = (state: CoordinatorState, number: number) =>
    state.questionWindows.findLast((item) => item.agentId === agentId && decisionNumbers(item.questions).has(number));
  const declinedByPerson = (window: QuestionWindow | undefined): window is QuestionWindow =>
    window?.outcome === "declined" && !readSentMessage(window.text ?? "").some((part) => part.kind === "ask");
  const candidates = (state: CoordinatorState) =>
    state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting" && declinedByPerson(lastWindowOf(state, item.number)));
  if (!candidates(await store.read()).length) return 0;
  const conversation = await readConversation();
  const lastPerson = conversation.findLastIndex((item) => item.role === "user");
  const person = conversation[lastPerson];
  if (!person?.at || !readSentMessage(person.text).some((part) => part.kind === "text" || part.kind === "request")) return 0;
  const spokeAt = Date.parse(person.at);
  const askedAgain = decisionNumbers(conversation.slice(lastPerson + 1).filter((item) => item.role === "agent").map((item) => item.text));
  return store.update((state) => {
    const drop = new Set(
      candidates(state)
        .filter((item) => spokeAt >= Date.parse(lastWindowOf(state, item.number)!.askedAt) && !askedAgain.has(item.number))
        .map((item) => item.id),
    );
    if (!drop.size) return { state, result: 0 };
    return {
      state: { ...state, decisions: state.decisions.map((item) => (drop.has(item.id) ? { ...item, status: "dropped" as const } : item)) },
      result: drop.size,
    };
  });
}

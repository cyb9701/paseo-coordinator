import type { QuestionWindow } from "../shared/model";
import type { StateStore } from "./store";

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
 * 같은 모양으로 보낸다). 거절은 함께 보낸 글을 남긴다. 코디네이터의 '먼저 묻기'도 질문 창을 그 질문으로 거절한다(actions.ask).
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

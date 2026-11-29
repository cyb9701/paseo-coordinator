import { describeSentMessage } from "../shared/messages";
import type { QuestionWindow } from "../shared/model";
import type { PaseoApi } from "./paseo-api";

type TimelinePage = Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["timeline"]["refetch"]>>;
export type TimelineEntry = TimelinePage["entries"][number];
export type TimelineItem = TimelineEntry["item"];

/** 읽지 못한 페이지(error)는 빈 목록으로 본다. 앞 상황이 조금 빠질 뿐 결정이나 답을 잘못 만들지는 않는다. */
export function timelineEntries(page: TimelinePage): readonly TimelineEntry[] {
  return page.error ? [] : page.entries;
}

/**
 * 요약과 화면에 넣을 대화. 도구 호출과 생각은 길고 사람이 판단하는 데 덜 필요해서, 사람과 에이전트가 주고받은 말과 에러만 남긴다.
 * - user: 사람이 보낸 말과 플러그인이 사람 대신 보낸 말.
 * - answer: 사람이 질문 창에서 고른 답(QuestionWindow). 사람이 한 일이지만 '요청받은 것'(사람이 시킨 일 목록)에는 넣지 않으려고 나눈다.
 * - relay: 다른 에이전트나 도구가 이 에이전트에게 보낸 말(하위 에이전트의 보고, 끝남 알림, 다른 에이전트가 맡긴 일). 사람의 말이 아니다.
 *   그 말을 받은 에이전트가 사람에게 올릴지 정하고, 올리면 에이전트의 메시지나 질문 창으로 다시 드러난다.
 */
export interface Exchange {
  role: "user" | "agent" | "answer" | "relay" | "error";
  text: string;
  at: string | null;
}

/** Paseo 가 사람 메시지에 붙이는 시스템 블록. 사람이 쓴 말이 아니라 결정의 앞 상황으로 보여 주지 않는다. */
const SYSTEM_BLOCK = /<paseo-system[\s\S]*?(<\/paseo-system>|$)/g;

/**
 * 글 전체가 태그 하나로 감싸인 사람 메시지. provider 의 도구가 하위 에이전트 보고나 작업 알림을 사람 메시지 자리에 넣을 때 이렇게 감싼다
 * (예: Claude Code 의 `<agent-message from="…">…</agent-message>`). Paseo 는 이것을 사람 메시지와 가리지 않아서, 태그 이름이 아니라
 * 모양으로 가린다. 사람이 메시지 전체를 태그 하나로 감싸 쓰는 일은 드물다고 본다(가정).
 */
const ENVELOPE = /^\s*<([A-Za-z][\w.:-]*)\b[^>]*>[\s\S]*<\/\1>\s*$/;

/**
 * 긴 글을 가운데에서 줄인다. 에이전트 메시지는 끝에 결론(다음에 할 일, 사람에게 묻는 말, 이미 한 일)이 오는데, 앞만 남기면 그 결론이
 * 잘린다. 여러 메시지가 한 덩어리로 합쳐진 경우가 특히 그렇다. 앞은 무슨 일인지 알아볼 만큼만 남기고 대부분을 끝에 쓴다.
 */
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.3);
  const tail = max - head;
  return `${text.slice(0, head)}\n…(${text.length - max} characters omitted)…\n${text.slice(text.length - tail)}`;
}

/**
 * 닫힌 질문 창 하나를 대화 한 줄로. 거절하며 보낸 글이 플러그인 메시지(코디네이터의 '먼저 묻기')면 사람이 한 일이므로 user 로 둔다.
 * 그래야 describeSentMessage 가 사람이 한 일 한 줄로 읽는다.
 */
function windowExchange(window: QuestionWindow): Exchange | null {
  if (!window.outcome || !window.resolvedAt) return null;
  const at = window.resolvedAt;
  if (window.outcome === "answered") return { role: "answer", text: window.text ?? window.questions.join("\n"), at };
  const message = window.text ?? "";
  if (message && describeSentMessage(message) !== message) return { role: "user", text: message, at };
  return { role: "answer", text: `(declined to answer)${message ? ` ${message}` : ""}`, at };
}

/**
 * 대화에 그 에이전트의 닫힌 질문 창을 시각 순서대로 끼워 넣는다. 대화의 첫 줄보다 먼저 닫힌 창은 읽은 범위 밖이라 뺀다.
 * 시각을 알 수 없는 줄은 앞뒤 순서를 그대로 둔다.
 */
export function withQuestionWindows(exchanges: readonly Exchange[], windows: readonly QuestionWindow[], agentId: string): Exchange[] {
  const time = (at: string | null) => (at ? Date.parse(at) : Number.NaN);
  const first = exchanges.map((item) => time(item.at)).find((value) => !Number.isNaN(value));
  const pending = windows
    .filter((item) => item.agentId === agentId)
    .map(windowExchange)
    .filter((item): item is Exchange => item !== null && (first === undefined || time(item.at) >= first))
    .sort((a, b) => time(a.at) - time(b.at));
  const out: Exchange[] = [];
  for (const item of exchanges) {
    const at = time(item.at);
    while (pending.length && !Number.isNaN(at) && time(pending[0]!.at) < at) out.push(pending.shift()!);
    out.push(item);
  }
  return [...out, ...pending];
}

/** 대화를 읽는다. windows 를 주면 그 에이전트의 질문 창 답을 끼워 넣는다. */
export async function recentExchanges(paseo: PaseoApi, agentId: string, limit = 200, windows: readonly QuestionWindow[] = []): Promise<Exchange[]> {
  const exchanges = exchangesOf(timelineEntries(await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit })));
  return windows.length ? withQuestionWindows(exchanges, windows, agentId) : exchanges;
}

/**
 * timeline 에서 대화만 남긴다. provider 마다 다른 도구 이름이나 결과 형식은 읽지 않고, Paseo 가 모든 provider 에 같은 모양으로 주는 칸만 본다
 * (user_message, assistant_message, error, 다른 에이전트가 보낸 말의 agentMessage).
 */
export function exchangesOf(entries: readonly TimelineEntry[]): Exchange[] {
  const out: Exchange[] = [];
  for (const { item, timestamp } of entries) {
    const at = timestamp ?? null;
    if (item.type === "user_message" && item.text) {
      const text = item.text.replace(SYSTEM_BLOCK, "").trim();
      if (text) out.push({ role: ENVELOPE.test(text) ? "relay" : "user", text, at });
    } else if (item.type === "tool_call" && item.agentMessage?.text?.trim()) {
      // Paseo 가 다른 에이전트의 말에 붙이는 출처(보낸 에이전트, 일감인지 끝남 알림인지). 하위 에이전트의 보고든 다른 에이전트가 맡긴
      // 일이든 사람의 말이 아니다.
      const sender = item.agentMessage.sender.title?.trim() || item.agentMessage.sender.id;
      out.push({ role: "relay", text: `(${item.agentMessage.event} from agent "${sender}") ${item.agentMessage.text.trim()}`, at });
    } else if (item.type === "assistant_message" && item.text.trim()) {
      out.push({ role: "agent", text: item.text.trim(), at });
    } else if (item.type === "error" && item.message) {
      out.push({ role: "error", text: item.message, at });
    }
  }
  return out;
}

/** 이어진 에이전트 메시지는 스트리밍 조각일 수 있어서 하나로 합친다. */
export function mergeRuns(exchanges: readonly Exchange[]): Exchange[] {
  const merged: Exchange[] = [];
  for (const item of exchanges) {
    const last = merged[merged.length - 1];
    if (last && last.role === item.role && item.role === "agent") last.text = `${last.text}\n${item.text}`;
    else merged.push({ ...item });
  }
  return merged;
}

/**
 * 판정·요약 프롬프트에 넣을 한 줄. 사람 쪽(user·answer)은 [user] 로, 다른 에이전트나 도구의 말은 [other agent] 로 보인다. 플러그인이 보낸
 * 긴 메시지는 사람이 한 일 한 줄로 줄인다. 긴 글은 가운데에서 줄여 끝의 결론을 남긴다.
 */
export function promptTurn(item: Exchange, max: number): { role: "user" | "agent" | "other agent" | "error"; text: string } {
  if (item.role === "user") return { role: "user", text: clipMiddle(describeSentMessage(item.text), max) };
  if (item.role === "answer") return { role: "user", text: `[answered the agent's question window] ${clipMiddle(item.text, max)}` };
  if (item.role === "relay") return { role: "other agent", text: clipMiddle(item.text, max) };
  return { role: item.role, text: clipMiddle(item.text, max) };
}

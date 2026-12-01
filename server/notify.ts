import type { PluginNotificationSendInput, PluginNotificationSendResult } from "@getpaseo/plugin/server";
import { type CoordinatorState, blockedReports, needsPersonReports, openDecisions, openTodos, unreviewedDecisions } from "../shared/model";
import type { Language } from "../shared/settings";
import type { StateStore } from "./store";

/**
 * 인박스·추가 요청에 새 카드가 생기면 Paseo 알림(데스크톱·웹, 자리를 비우면 모바일 푸시)을 보낸다(사용자 결정, 2026-12-01).
 *
 * 숫자가 아니라 카드를 비교한다. 하나가 처리되고 하나가 생기면 숫자는 같아서 새 카드를 놓치고, 확인 필요 카드에 결정이 더해지면 숫자만 늘어
 * 새 카드가 아닌데 알린다. 그래서 인박스가 카드를 그리는 단위(client/attention.ts)마다 키를 만들어 앞서 본 키와 비교한다.
 *
 * 권한 요청과 에러로 멈춘 에이전트의 카드는 상태 파일에 없고, Paseo 가 에이전트 이벤트로 이미 알린다. 플러그인도 보내면 같은 일로 두 번
 * 울리므로 Paseo 에 맡긴다(사용자 결정, 2026-12-01).
 */

export type CardKind = "react" | "todo" | "review" | "suggestion";

const KIND_ORDER: readonly CardKind[] = ["react", "todo", "review", "suggestion"];

/**
 * 상태에서 나오는 카드의 키와 인박스 구역. 멈춘 결정은 에이전트마다 한 장, 확인 필요 결정은 워크스페이스마다 한 장이다. 판정에는 id 가 없어
 * 판정 근거(evidenceId)로 가린다. 멈춘 결정이 있는 에이전트의 질문 판정은 그 결정 카드 안에 들어가므로 따로 카드가 아니다.
 */
export function stateCards(state: CoordinatorState): Map<string, CardKind> {
  const cards = new Map<string, CardKind>();
  const stopped = new Set(openDecisions(state).map((item) => item.agentId));
  for (const agentId of stopped) cards.set(`decision:${agentId}`, "react");
  for (const item of state.judgments) {
    if (item.kind === "question" && !stopped.has(item.agentId)) cards.set(`question:${item.agentId}:${item.evidenceId}`, "react");
  }
  for (const item of blockedReports(state)) cards.set(`report:${item.id}`, "react");
  for (const item of openTodos(state)) cards.set(`todo:${item.id}`, "todo");
  for (const item of unreviewedDecisions(state)) cards.set(`review:${item.workspaceId}`, "review");
  for (const item of needsPersonReports(state)) cards.set(`report:${item.id}`, "review");
  for (const item of state.requests) if (item.status === "suggested") cards.set(`request:${item.id}`, "suggestion");
  return cards;
}

/** before 에 없던 카드의 구역별 수. 구역 순서는 인박스·추가 요청 화면의 순서다. */
export function newCards(before: ReadonlySet<string>, after: ReadonlyMap<string, CardKind>): Map<CardKind, number> {
  const counts = new Map<CardKind, number>();
  for (const [key, kind] of after) if (!before.has(key)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return new Map(KIND_ORDER.filter((kind) => counts.has(kind)).map((kind) => [kind, counts.get(kind)!]));
}

const LABELS: Record<Language, Record<CardKind, string>> = {
  en: { react: "Needs my decision", todo: "Your task", review: "To review", suggestion: "Suggestion" },
  ko: { react: "내 결정 필요", todo: "내가 할 일", review: "확인 필요", suggestion: "추가 요청 제안" },
};

/** 탭하면 코디네이터 화면을 연다. 화면은 탭을 지정받지 않아 인박스로 열린다. */
export function cardNotification(counts: ReadonlyMap<CardKind, number>, language: Language | null): PluginNotificationSendInput {
  const lang = language ?? "en";
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const parts = [...counts].map(([kind, count]) => `${LABELS[lang][kind]} ${count}`).join(" · ");
  const head = lang === "ko" ? `새 카드 ${total}장` : `${total} new card${total === 1 ? "" : "s"}`;
  return { title: "Coordinator", body: `${head}: ${parts}`, open: { type: "screen", screenId: "main" } };
}

/** 에이전트가 결정을 연달아 기록하면 몇 초 사이에 카드가 여러 장 생긴다. 모아서 한 번 보낸다. Paseo 는 플러그인마다 10개, 이후 6초에 1개만 받는다. */
const GATHER_MS = 3_000;

export class CardNotifier {
  /** 앞서 본 카드. 플러그인이 시작할 때 이미 있던 카드는 알리지 않고 여기서 시작한다. */
  private seen: Set<string> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: StateStore,
    private readonly send: (input: PluginNotificationSendInput) => Promise<PluginNotificationSendResult>,
    private readonly gatherMs = GATHER_MS,
  ) {}

  start(): () => void {
    const unsubscribe = this.store.subscribe(() => this.schedule());
    this.store.read().then(
      (state) => {
        this.seen ??= new Set(stateCards(state).keys());
      },
      (error) => console.error("[coordinator] could not read state for notifications", error),
    );
    return () => {
      unsubscribe();
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    };
  }

  /** 모으는 동안 다시 바뀌어도 기다리는 시간을 늘리지 않는다. 계속 바뀌는 동안 알림이 밀리지 않게 하려는 것이다. */
  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch((error) => console.error("[coordinator] card notification failed", error));
    }, this.gatherMs);
  }

  async flush(): Promise<void> {
    const state = await this.store.read();
    const cards = stateCards(state);
    const before = this.seen;
    // 사라졌다 다시 생긴 카드(답한 뒤 같은 에이전트가 다시 멈춤)는 새 카드로 알리도록, 지금 있는 카드로 바꿔 둔다.
    this.seen = new Set(cards.keys());
    if (!before) return;
    const counts = newCards(before, cards);
    if (!counts.size) return;
    const result = await this.send(cardNotification(counts, state.appLanguage));
    if (result.status === "rate_limited") console.warn("[coordinator] card notification was rate limited by Paseo");
  }
}

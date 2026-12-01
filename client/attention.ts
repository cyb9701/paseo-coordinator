import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { type CoordinatorState, type Decision, type FactAnswer, type Judgment, type Report, type Todo, blockedReports, needsPersonReports, openDecisions, openTodos, unreviewedDecisions } from "../shared/model";
import { type AgentStateKey, agentState, isVisibleAgent, needsPerson } from "./agent-state";
import type { PermissionRequest } from "./permissions";

/**
 * 에이전트마다 대기 중인 권한 요청과 마지막 에러.
 *
 * 플러그인 snapshot(useAgents)에는 pendingPermissions 가 없고, 하위 에이전트는 권한 요청이 대기 중이어도 requiresAttention=false,
 * attentionReason=null 로 온다. 그래서 '멈춤' 판정은 daemon 의 전체 snapshot 에서 pendingPermissions 가 있는지로 직접 한다.
 */
export interface PendingDirectory {
  readonly ready: boolean;
  readonly pending: ReadonlyMap<string, readonly PermissionRequest[]>;
  readonly errors: ReadonlyMap<string, string>;
  /** 권한 요청이나 에러로 사람을 기다리기 시작한 시각. 인박스가 종류가 다른 카드를 오래 기다린 순으로 섞어 세울 때 쓴다. */
  readonly since: ReadonlyMap<string, string>;
  /** 목록 구독이 실패했다. 다시 붙을 때까지 권한 요청을 보지 못하므로 화면이 알린다. */
  readonly failure: string | null;
}

export interface AgentFacts {
  pending: readonly PermissionRequest[];
  lastError: string | null;
  /**
   * 이 권한 대기·에러를 처음 본 때의 에이전트 시각(attentionTimestamp, 없으면 updatedAt). sameFacts 가 같다고 보면 갱신하지 않으므로
   * 기다리기 시작한 시각으로 남는다.
   */
  since: string | null;
}

export const EMPTY_DIRECTORY: PendingDirectory = { ready: false, pending: new Map(), errors: new Map(), since: new Map(), failure: null };

export function factsOf(agent: { pendingPermissions?: unknown; lastError?: string | null; attentionTimestamp?: string | null; updatedAt?: string }): AgentFacts {
  return {
    pending: (Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions : []) as PermissionRequest[],
    lastError: agent.lastError ?? null,
    since: agent.attentionTimestamp ?? agent.updatedAt ?? null,
  };
}

/** 에이전트 갱신은 일하는 동안 계속 온다. 권한 대기나 에러가 실제로 바뀐 때만 다시 그리도록 비교한다. */
export function sameFacts(before: AgentFacts | undefined, after: AgentFacts): boolean {
  if (!before) return after.pending.length === 0 && !after.lastError;
  return (
    before.lastError === after.lastError &&
    before.pending.length === after.pending.length &&
    before.pending.every((request, index) => request.id === after.pending[index]?.id)
  );
}

export function toDirectory(facts: ReadonlyMap<string, AgentFacts>): PendingDirectory {
  const pending = new Map<string, readonly PermissionRequest[]>();
  const errors = new Map<string, string>();
  const since = new Map<string, string>();
  for (const [id, fact] of facts) {
    if (fact.pending.length > 0) pending.set(id, fact.pending);
    if (fact.lastError) errors.set(id, fact.lastError);
    if ((fact.pending.length > 0 || fact.lastError) && fact.since) since.set(id, fact.since);
  }
  return { ready: true, pending, errors, since, failure: null };
}

type StateFields = Pick<PluginAgentSnapshot, "id" | "status" | "attentionReason" | "requiresAttention">;

/**
 * 인박스에 올릴 것만 남긴 상태. 다른 에이전트가 띄운 하위 에이전트의 결정·판정·보고는 그 에이전트를 띄운 부모가 처리하므로 사람의 카드로
 * 올리지 않는다(사용자 결정). 서버는 하위 에이전트에 도구를 붙이지 않지만, 이전에 기록된 것이 남아 있을 수 있어 화면에서도 거른다.
 */
export function forPerson(state: CoordinatorState | null, subagents: ReadonlySet<string>): CoordinatorState | null {
  if (!state || subagents.size === 0) return state;
  const mine = (item: { agentId: string }) => !subagents.has(item.agentId);
  return {
    ...state,
    decisions: state.decisions.filter(mine),
    judgments: state.judgments.filter(mine),
    reports: state.reports.filter(mine),
    todos: state.todos.filter(mine),
  };
}

export interface Classifier {
  state(agent: StateFields): AgentStateKey;
  /** 권한 요청이나 에러로 멈춰 사람을 기다린다. 하위 에이전트의 권한 요청·질문·에러는 부모가 처리하므로 뺀다. */
  needsMyDecision(agent: Pick<PluginAgentSnapshot, "background" | "parentAgentId"> & StateFields): boolean;
}

export function classifierFor(directory: PendingDirectory): Classifier {
  const state = (agent: StateFields) => agentState(agent, directory.pending.has(agent.id));
  return { state, needsMyDecision: (agent) => isVisibleAgent(agent) && !agent.parentAgentId && needsPerson(state(agent)) };
}

/**
 * 한 에이전트에 대해 인박스가 그릴 권한 카드. 멈춘 결정이 있는 에이전트(folded)의 질문 창은 그 결정 카드 안에 들어가므로 뺀다.
 * hidden 이면 그 에이전트는 권한·에러 카드를 그리지 않는다(질문만 있었고 결정 카드로 들어갔다).
 * 배지 숫자와 인박스 카드가 같은 기준을 쓰도록 둘 다 이 함수로 정한다.
 */
export function attentionCards(directory: PendingDirectory, agentId: string, folded: boolean): { requests: readonly PermissionRequest[]; hidden: boolean } {
  const all = directory.pending.get(agentId) ?? [];
  const requests = folded ? all.filter((request) => request.kind !== "question") : all;
  return { requests, hidden: requests.length === 0 && all.length > 0 };
}

/**
 * '내 결정 필요'의 카드 수(인박스 머리). 멈춘 결정은 에이전트마다 한 장, 권한 요청은 요청마다 한 장,
 * 에러는 에이전트마다 한 장이다. 멈춘 결정이 있는 에이전트의 질문 창은 그 결정 카드 안에 들어가므로 따로 세지 않는다.
 * 코디네이터가 '사람이 답할 일'로 판정한 세션도 한 장이다. 그 에이전트는 사람의 답을 기다리며 쉬고 있다. 다른 카드가 이미 있는 에이전트는
 * 판정하지 않지만, 판정 뒤에 생긴 카드와 겹치면 한 번만 센다. 막힌 보고는 보고마다 한 장이다. 에이전트가 사람 없이 더 갈 수 없다.
 * 내가 할 일은 todoCount, 확인 필요는 reviewCount 가 따로 센다. 인박스 탭과 사이드바는 셋을 합친다(inboxCount, sidebarCount).
 */
export function reactionCount(state: CoordinatorState | null, reactingAgentIds: readonly string[], directory: PendingDirectory): number {
  const stopped = new Set(state ? openDecisions(state).map((item) => item.agentId) : []);
  let count = stopped.size;
  for (const agentId of reactingAgentIds) {
    const { requests, hidden } = attentionCards(directory, agentId, stopped.has(agentId));
    // 권한 요청이 없는데 사람을 기다리면 에러 카드(또는 요청을 읽는 중인 카드) 한 장이다.
    if (requests.length > 0) count += requests.length;
    else if (!hidden) count += 1;
  }
  const reacting = new Set(reactingAgentIds);
  if (state) count += questionJudgments(state, reacting).length + blockedReports(state).length;
  return count;
}

/** '내가 할 일'의 수(인박스 머리). 에이전트가 사람에게 맡기고 기다리지 않고 진행한 일, 한 건마다. */
export function todoCount(state: CoordinatorState | null): number {
  return state ? openTodos(state).length : 0;
}

/**
 * '확인 필요'의 수(인박스 머리). 에이전트가 기록하고 진행한 결정은 결정마다(카드 안에서 결정마다 맞음·되돌리기를 누른다),
 * 코디네이터가 대화와 어긋난다고 본 보고는 한 건마다 센다.
 */
export function reviewCount(state: CoordinatorState | null): number {
  const { review, needsPersonReports: reports } = inboxGroups(state);
  return review.reduce((total, [, items]) => total + items.length, 0) + reports.length;
}

/**
 * 인박스 탭의 숫자. 내 결정 필요, 내가 할 일, 확인 필요를 합친다. 확인 필요를 빼면 탭에 숫자가 없는데 인박스 안에 볼 것이 쌓여 있어, 탭만
 * 보고는 들어가 볼 일이 있는지 알 수 없었다(사용자 결정, 2026-11-30). 2026-12-01 에 확인 필요에서 사람이 할 일을 '내가 할 일'로 떼고
 * 완료 보고를 빼면서(사용자 결정) 셋을 더한다.
 */
export function inboxCount(state: CoordinatorState | null, reactingAgentIds: readonly string[], directory: PendingDirectory): number {
  return reactionCount(state, reactingAgentIds, directory) + todoCount(state) + reviewCount(state);
}

/** 추가 요청 탭의 숫자. 사람이 볼 것(에이전트의 제안)만 센다. 대기 중인 요청은 에이전트가 쉬면 알아서 나간다. */
export function suggestionCount(state: CoordinatorState | null): number {
  return (state?.requests ?? []).filter((item) => item.status === "suggested").length;
}

/** 사이드바 배지. 인박스 탭과 추가 요청 탭의 숫자를 합쳐, 화면을 열지 않아도 볼 것이 모두 몇 개인지 보인다(사용자 결정, 2026-11-30). */
export function sidebarCount(state: CoordinatorState | null, reactingAgentIds: readonly string[], directory: PendingDirectory): number {
  return inboxCount(state, reactingAgentIds, directory) + suggestionCount(state);
}

/**
 * 진행 현황에서 결정 기록 말고도 에이전트의 열을 정하는 것. 코디네이터의 질문 판정과 막힌 보고는 인박스의 '내 결정 필요'에, 대화와 어긋난
 * 보고는 '확인 필요'에 있다. 진행 현황이 결정 기록만 보면, 인박스에서 나를 기다리는 에이전트가 진행 현황에서는 '확인 필요'나 '대기'에
 * 보여 두 화면이 어긋났다(2026-12-01 데모에서 push 를 묻고 멈춘 에이전트가 '확인 필요' 칸에 있었다).
 */
export function agentSignals(state: CoordinatorState | null): { waiting: ReadonlySet<string>; review: ReadonlySet<string> } {
  if (!state) return { waiting: new Set(), review: new Set() };
  return {
    waiting: new Set([...state.judgments.filter((item) => item.kind === "question").map((item) => item.agentId), ...blockedReports(state).map((item) => item.agentId)]),
    review: new Set(needsPersonReports(state).map((item) => item.agentId)),
  };
}

/** 인박스에 그릴 질문 판정. 멈춘 결정·권한·에러 카드가 있는 에이전트는 그 카드로 답하므로 뺀다. */
export function questionJudgments(state: CoordinatorState, reacting: ReadonlySet<string>): Judgment[] {
  const stopped = new Set(openDecisions(state).map((item) => item.agentId));
  return state.judgments.filter((item) => item.kind === "question" && !stopped.has(item.agentId) && !reacting.has(item.agentId));
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return [...groups.entries()];
}

const oldestFirst = (a: [string, readonly { at: string }[]], b: [string, readonly { at: string }[]]) => a[1][0]!.at.localeCompare(b[1][0]!.at);

/**
 * 인박스의 세 구역에 들어갈 상태 기록(권한 요청·에러는 Paseo 상태라 여기 없다).
 * - 내 결정 필요: 멈춘 결정(에이전트마다 카드 한 장, 답이 한 메시지로 가기 때문), 막힌 보고(한 건에 한 장).
 * - 내가 할 일: 에이전트가 사람에게 맡긴 일(한 건에 한 장). 에이전트는 기다리지 않고 진행한다.
 * - 확인 필요: 에이전트가 스스로 정하고 진행한 결정(워크스페이스마다 한 장), 코디네이터가 대화와 어긋난다고 본 완료 보고.
 * '확인 필요'는 사람이 되돌리거나 방향을 바꿀 수 있는 것만 둔다(사용자 결정, 2026-12-01). 할 일과 모든 보고가 섞여 있을 때는
 * 보고 76건이 닫을 때까지 쌓여 정작 확인할 결정이 묻혔다. 검토하지 않은 완료 보고는 카드가 아니다.
 * 오래 기다린 것이 위로 온다.
 */
export function inboxGroups(state: CoordinatorState | null) {
  if (!state) {
    return {
      stopped: [] as [string, Decision[]][],
      blockedReports: [] as Report[],
      todos: [] as Todo[],
      review: [] as [string, Decision[]][],
      needsPersonReports: [] as Report[],
    };
  }
  return {
    stopped: groupBy(openDecisions(state), (item) => item.agentId).sort(oldestFirst),
    blockedReports: blockedReports(state),
    todos: openTodos(state),
    review: groupBy(unreviewedDecisions(state), (item) => item.workspaceId).sort(oldestFirst),
    needsPersonReports: needsPersonReports(state),
  };
}

/** 인박스에 보일 '대신 답한 사실' 수. 사람이 무엇이 오갔는지 훑는 자리라 최근 것만 둔다. */
const SHOWN_FACTS = 5;

/**
 * 플러그인이 에이전트의 사실 질문에 대신 답한 기록, 최근 것부터(사용자 결정, 2026-12-01). 사람이 할 일이 아니어서 어느 숫자에도 세지
 * 않는다. inboxCount 와 sidebarCount 는 이 목록을 보지 않는다.
 */
export function answeredFacts(state: CoordinatorState | null): FactAnswer[] {
  return [...(state?.facts ?? [])].sort((a, b) => b.at.localeCompare(a.at)).slice(0, SHOWN_FACTS);
}

/**
 * 인박스 카드를 오래 기다린 순으로 세운다. 종류(멈춘 결정, 권한, 에러, 질문 판정)로 묶어 두면 한 시간 기다린 에러가 방금 온 결정 아래에
 * 묻힌다(사용자 결정). 시각을 모르는 카드는 맨 아래에 두고, 같은 시각이면 들어온 순서를 지킨다.
 */
export function oldestFirstBy<T>(items: readonly T[], at: (item: T) => string | null): T[] {
  const time = (item: T) => {
    const value = at(item);
    const parsed = value ? Date.parse(value) : Number.NaN;
    return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
  };
  return items
    .map((item, index) => ({ item, index, time: time(item) }))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map((entry) => entry.item);
}

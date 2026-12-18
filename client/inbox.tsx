import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgents } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { View } from "react-native";
import type { Decision, Report } from "../shared/model";
import { AnsweredFacts } from "./answered-facts";
import { answeredFacts, forPerson, inboxGroups, oldestFirstBy, questionJudgments, reactionCount, reviewCount, todoCount } from "./attention";
import { reviewBadges } from "./card-badges";
import { CoordinatorBar, QuestionJudgmentCard, ReportCard } from "./coordinator-view";
import { TodoCard } from "./todo-card";
import { statusOf, useCoordinatorState, useSubagentIds, useWorkspaceStatuses } from "./coordinator-state";
import { AgentAttention } from "./permission-cards";
import { useClassifier, usePending } from "./pending-store";
import { InboxCard } from "./project-chip";
import { StoppedCard } from "./stopped-card";
import { WorkspaceReview } from "./workspace-review";
import { CONTENT_MAX_WIDTH, Muted, SPACE, SectionHeader, type ViewContext } from "./ui";

function oldestFirst(a: PluginAgentSnapshot, b: PluginAgentSnapshot): number {
  return Date.parse(a.lastActivityAt) - Date.parse(b.lastActivityAt);
}

function oldestAt(decisions: readonly Decision[]): string | null {
  return decisions.reduce<string | null>((min, item) => (min === null || item.at < min ? item.at : min), null);
}

/** 확인 필요 카드: 한 워크스페이스에서 에이전트가 기록하고 진행한 결정들. 판단 흐름을 그대로 펼쳐 보인다. */
function ReviewCard({ workspaceId, decisions, ctx }: { workspaceId: string; decisions: readonly Decision[]; ctx: ViewContext }) {
  const { state } = useCoordinatorState();
  const statuses = useWorkspaceStatuses(ctx.hostId);
  const all = (state?.decisions ?? []).filter((item) => item.workspaceId === workspaceId);
  // 결정마다 에이전트가 다를 수 있어 머리에 에이전트 이름은 두지 않는다. 시간은 가장 오래 기다린 결정 기준이다.
  return (
    <InboxCard
      head={{
        kind: "review",
        title: ctx.t("inbox.reviewTitle", { count: decisions.length }),
        workspaceId,
        badges: reviewBadges(decisions),
        since: oldestAt(decisions) ?? new Date(ctx.now).toISOString(),
      }}
      ctx={ctx}
    >
      <WorkspaceReview workspaceId={workspaceId} decisions={all} status={statusOf(statuses.data?.workspaces, workspaceId)} ctx={ctx} countShown />
    </InboxCard>
  );
}

/** 섞어 세울 카드 하나. 종류가 달라도 오래 기다린 순으로 놓기 위해 그리기 전에 시각과 함께 모은다. */
interface Entry {
  key: string;
  at: string | null;
  node: ReactNode;
}

/**
 * 인박스. 구역은 세 개다(사용자 결정, 2026-12-01).
 * - 내 결정 필요: 일이 멈춰 사람을 기다리는 것(멈춘 결정, 권한 요청, 질문, 에러, 막힌 보고). 카드에서 바로 답한다.
 * - 내가 할 일: 에이전트가 사람에게 맡긴 일. 에이전트는 기다리지 않고 진행하므로 결정과 섞지 않는다.
 * - 확인 필요: 에이전트가 스스로 정하고 진행한 결정과 코디네이터가 대화와 어긋난다고 본 보고. 사람이 되돌리거나 방향을 바꿀 것만 둔다.
 * 그 아래 '대신 답한 사실'은 구역이 아니라 기록이다. 사람이 할 일이 없어 숫자를 달지 않는다.
 */
export function InboxView({ ctx }: { ctx: ViewContext }) {
  const classify = useClassifier();
  const directory = usePending();
  const reacting = useAgents({ hosts: [ctx.hostId], where: (agent) => classify.needsMyDecision(agent), orderBy: oldestFirst });
  const { state: everything } = useCoordinatorState();
  const state = forPerson(everything, useSubagentIds(ctx.hostId));
  const { stopped, blockedReports, todos, review, needsPersonReports } = inboxGroups(state);
  const stoppedAgents = new Set(stopped.map(([agentId]) => agentId));
  const reactingIds = reacting.map((ref) => ref.id);
  const reactCount = reactionCount(state, reactingIds, directory);
  const questions = state ? questionJudgments(state, new Set(reactingIds)) : [];
  const myTodoCount = todoCount(state);
  const toReviewCount = reviewCount(state);
  const reportEntry = (report: Report): Entry => ({ key: `report:${report.id}`, at: report.at, node: <ReportCard key={`report:${report.id}`} report={report} ctx={ctx} /> });
  const blocked = oldestFirstBy<Entry>(
    [
      ...stopped.map(([agentId, decisions]) => ({
        key: `stopped:${agentId}`,
        at: oldestAt(decisions),
        node: <StoppedCard key={`stopped:${agentId}`} agentId={agentId} decisions={decisions} ctx={ctx} />,
      })),
      ...reacting.map((ref) => ({
        key: `agent:${ref.key}`,
        at: directory.since.get(ref.id) ?? null,
        node: <AgentAttention key={`agent:${ref.key}`} agentRef={ref} folded={stoppedAgents.has(ref.id)} ctx={ctx} />,
      })),
      ...questions.map((judgment) => ({
        key: `question:${judgment.agentId}:${judgment.evidenceId}`,
        at: judgment.at,
        node: <QuestionJudgmentCard key={`question:${judgment.agentId}:${judgment.evidenceId}`} judgment={judgment} ctx={ctx} />,
      })),
      ...blockedReports.map(reportEntry),
    ],
    (entry) => entry.at,
  );
  const toReview = oldestFirstBy<Entry>(
    [
      ...needsPersonReports.map(reportEntry),
      ...review.map(([workspaceId, decisions]) => ({
        key: `review:${workspaceId}`,
        at: oldestAt(decisions),
        node: <ReviewCard key={`review:${workspaceId}`} workspaceId={workspaceId} decisions={decisions} ctx={ctx} />,
      })),
    ],
    (entry) => entry.at,
  );
  return (
    <View style={{ gap: SPACE.xxl, maxWidth: CONTENT_MAX_WIDTH }}>
      <CoordinatorBar ctx={ctx} />
      <View style={{ gap: SPACE.lg }}>
        <SectionHeader title={ctx.t("inbox.react")} count={reactCount} hint={ctx.t("inbox.reactHint")} color={ctx.theme.colors.statusDanger} ctx={ctx} />
        {reactCount === 0 ? <Muted text={ctx.t("inbox.nothingBlocked")} ctx={ctx} /> : null}
        {blocked.map((entry) => entry.node)}
      </View>
      <View style={{ gap: SPACE.lg }}>
        <SectionHeader title={ctx.t("inbox.todos")} count={myTodoCount} hint={ctx.t("inbox.todosHint")} color={ctx.theme.colors.statusWarning} ctx={ctx} />
        {myTodoCount === 0 ? <Muted text={ctx.t("inbox.nothingToDo")} ctx={ctx} /> : null}
        {todos.map((todo) => (
          <TodoCard key={`todo:${todo.id}`} todo={todo} ctx={ctx} />
        ))}
      </View>
      <View style={{ gap: SPACE.lg }}>
        <SectionHeader title={ctx.t("inbox.review")} count={toReviewCount} hint={ctx.t("inbox.reviewHint")} color={ctx.theme.colors.statusWarning} ctx={ctx} />
        {toReviewCount === 0 ? <Muted text={ctx.t("inbox.nothingToReview")} ctx={ctx} /> : null}
        {toReview.map((entry) => entry.node)}
      </View>
      <AnsweredFacts facts={answeredFacts(state)} ctx={ctx} />
    </View>
  );
}

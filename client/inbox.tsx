import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgents } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { View } from "react-native";
import type { Decision } from "../shared/model";
import { forPerson, inboxGroups, oldestFirstBy, questionJudgments, reactionCount } from "./attention";
import { reviewBadges } from "./card-badges";
import { CoordinatorBar, QuestionJudgmentCard, ReportCard, ReviewJudgmentCard } from "./coordinator-view";
import { TodoCard } from "./todo-card";
import { statusOf, useCoordinatorState, useSubagentIds, useWorkspaceStatuses } from "./coordinator-state";
import { AgentAttention } from "./permission-cards";
import { useClassifier, usePending } from "./pending-store";
import { InboxCard } from "./project-chip";
import { StoppedCard } from "./stopped-card";
import { WorkspaceReview } from "./workspace-review";
import { Muted, SPACE, SectionHeader, type ViewContext } from "./ui";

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
 * 인박스. 내 결정 필요는 일이 멈춰 사람을 기다리는 것(멈춘 결정, 권한 요청, 질문, 에러)이고 카드에서 바로 답한다.
 * 확인 필요는 에이전트가 기록하고 진행한 결정이라 일은 멈추지 않았다. 워크스페이스마다 몰아서 확인한다.
 */
export function InboxView({ ctx }: { ctx: ViewContext }) {
  const classify = useClassifier();
  const directory = usePending();
  const reacting = useAgents({ hosts: [ctx.hostId], where: (agent) => classify.needsMyDecision(agent), orderBy: oldestFirst });
  const { state: everything } = useCoordinatorState();
  const state = forPerson(everything, useSubagentIds(ctx.hostId));
  const { stopped, review, checks, reports, todos } = inboxGroups(state);
  const stoppedAgents = new Set(stopped.map(([agentId]) => agentId));
  const reactingIds = reacting.map((ref) => ref.id);
  const reactCount = reactionCount(state, reactingIds, directory);
  const questions = state ? questionJudgments(state, new Set(reactingIds)) : [];
  const reviewCount = review.reduce((total, [, items]) => total + items.length, 0) + checks.length + reports.length + todos.length;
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
    ],
    (entry) => entry.at,
  );
  const toReview = oldestFirstBy<Entry>(
    [
      ...reports.map((report) => ({ key: `report:${report.id}`, at: report.at, node: <ReportCard key={`report:${report.id}`} report={report} ctx={ctx} /> })),
      ...todos.map((todo) => ({ key: `todo:${todo.id}`, at: todo.at, node: <TodoCard key={`todo:${todo.id}`} todo={todo} ctx={ctx} /> })),
      ...checks.map((judgment) => ({
        key: `check:${judgment.agentId}:${judgment.evidenceId}`,
        at: judgment.at,
        node: <ReviewJudgmentCard key={`check:${judgment.agentId}:${judgment.evidenceId}`} judgment={judgment} ctx={ctx} />,
      })),
      ...review.map(([workspaceId, decisions]) => ({
        key: `review:${workspaceId}`,
        at: oldestAt(decisions),
        node: <ReviewCard key={`review:${workspaceId}`} workspaceId={workspaceId} decisions={decisions} ctx={ctx} />,
      })),
    ],
    (entry) => entry.at,
  );
  return (
    <View style={{ gap: SPACE.xxl, maxWidth: 880 }}>
      <CoordinatorBar ctx={ctx} />
      <View style={{ gap: SPACE.lg }}>
        <SectionHeader title={ctx.t("inbox.react")} count={reactCount} hint={ctx.t("inbox.reactHint")} color={ctx.theme.colors.statusDanger} ctx={ctx} />
        {reactCount === 0 ? <Muted text={ctx.t("inbox.nothingBlocked")} ctx={ctx} /> : null}
        {blocked.map((entry) => entry.node)}
      </View>
      <View style={{ gap: SPACE.lg }}>
        <SectionHeader title={ctx.t("inbox.review")} count={reviewCount} hint={ctx.t("inbox.reviewHint")} color={ctx.theme.colors.statusWarning} ctx={ctx} />
        {reviewCount === 0 ? <Muted text={ctx.t("inbox.nothingToReview")} ctx={ctx} /> : null}
        {toReview.map((entry) => entry.node)}
      </View>
    </View>
  );
}

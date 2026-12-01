import type { AgentRef } from "@getpaseo/plugin/client";
import { useAgent, useAgents, usePaseo } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { latestReport } from "../shared/model";
import { lastAssistantText, previewBucket } from "./agent-preview";
import { type ColumnKey, columnColor, isVisibleAgent, stateColor } from "./agent-state";
import { useCoordinatorState } from "./coordinator-state";
import { useClassifier } from "./pending-store";
import { formatAgo } from "./time";
import { CtaButton, type ViewContext, SPACE, RADIUS, lineHeight } from "./ui";

/** 카드 본문에 보일 마지막 어시스턴트 응답. 사람이 카드만 보고 무슨 일이 있었는지 알 수 있게 한다. */
function useLastAssistantText(agent: AgentRef, bucket: string | null) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["coordinator", "last-assistant-text", agent.hostId, agent.id, bucket],
    // 에이전트가 목록에서 사라지면(닫힘, 다른 호스트) 읽을 것이 없다.
    enabled: bucket !== null,
    staleTime: Infinity,
    // 30초마다 key 가 바뀌는데, 이전 값을 유지하지 않으면 새로 읽는 동안 미리보기가 사라졌다 나타난다.
    placeholderData: keepPreviousData,
    queryFn: async () => lastAssistantText(await paseo.agents.ref(agent).timeline.refetch({ direction: "tail", limit: 20 })),
  });
}

/** 하위 세션. 부모 카드 안에 접어 둔다. 사람을 기다리는 하위 세션은 표에서 따로 카드가 된다. */
function SubSessions({ parentId, ctx }: { parentId: string; ctx: ViewContext }) {
  const [open, setOpen] = useState(false);
  const children = useAgents({
    hosts: [ctx.hostId],
    where: (a) => isVisibleAgent(a) && a.parentAgentId === parentId,
    orderBy: ["lastActivityAt", "desc"],
  });
  if (children.length === 0) return null;
  const summary = ctx.t("card.subSessions", { count: children.length });
  return (
    <View style={{ borderTopWidth: 1, borderColor: ctx.theme.colors.border, paddingTop: SPACE.sm, gap: SPACE.xs }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${summary} ${open ? ctx.t("card.collapse") : ctx.t("card.expand")}`}
        onPress={() => setOpen((value) => !value)}
        style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingVertical: SPACE.xxs }}
      >
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>{open ? "▾" : "▸"}</Text>
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>{summary}</Text>
      </Pressable>
      {open ? children.map((ref) => <SubSessionRow key={ref.key} agentRef={ref} ctx={ctx} />) : null}
    </View>
  );
}

function SubSessionRow({ agentRef, ctx }: { agentRef: AgentRef; ctx: ViewContext }) {
  const classify = useClassifier();
  const agent = useAgent(agentRef, (a) => ({
    id: a.id,
    title: a.title,
    status: a.status,
    attentionReason: a.attentionReason,
    requiresAttention: a.requiresAttention,
    hostId: a.hostId,
  }));
  if (!agent) return null;
  const state = classify.state(agent);
  const title = agent.title ?? ctx.t("common.untitledAgent");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingLeft: SPACE.xl }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: stateColor(state, ctx.theme) }} />
      <Text numberOfLines={1} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.meta, flex: 1 }}>
        {title}
      </Text>
      <Text style={{ color: stateColor(state, ctx.theme), fontSize: ctx.fonts.meta }}>{ctx.t(`states.${state}`)}</Text>
      {ctx.navigation ? (
        <CtaButton
          label={ctx.t("card.open")}
          accessibilityLabel={ctx.t("common.openNamed", { name: title })}
          theme={ctx.theme}
          onPress={() => ctx.navigation?.openAgent({ agentId: agentRef.id, serverId: agent.hostId })}
        />
      ) : null}
    </View>
  );
}

/**
 * 진행 현황 표의 에이전트 카드. 상태, 마지막 응답 한두 줄, 마지막 작업 보고 제목 한 줄, 이 에이전트의 결정(답 대기, 확인 전)을 보인다.
 * 결정을 처리하는 곳은 인박스다. 카드는 어디를 열어야 하는지 알려 준다.
 */
export function AgentCard({
  agentRef,
  column,
  decisions,
  ctx,
  workspaceLabel,
}: {
  agentRef: AgentRef;
  column: ColumnKey;
  decisions: { waiting: number; unreviewed: number };
  ctx: ViewContext;
  /** 열만 보이는 좁은 화면에서는 카드가 어느 워크스페이스 것인지 카드에 적는다. */
  workspaceLabel?: string | null;
}) {
  const classify = useClassifier();
  const agent = useAgent(agentRef, (a) => ({
    id: a.id,
    title: a.title,
    provider: a.provider,
    model: a.model,
    status: a.status,
    attentionReason: a.attentionReason,
    requiresAttention: a.requiresAttention,
    lastActivityAt: a.lastActivityAt,
    hostId: a.hostId,
    parentAgentId: a.parentAgentId,
  }));
  const running = agent?.status === "running";
  const preview = useLastAssistantText(agentRef, agent ? previewBucket(agent.lastActivityAt, running) : null);
  const { state: coordinator } = useCoordinatorState();
  const report = coordinator ? latestReport(coordinator, agentRef.id) : null;
  if (!agent) return null;
  const state = classify.state(agent);
  const color = columnColor(column, ctx.theme);
  const title = agent.title ?? ctx.t("common.untitledAgent");
  const label = decisions.waiting ? ctx.t("card.decisionsWaiting", { count: decisions.waiting }) : ctx.t(`states.${state}`);
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: ctx.theme.colors.border,
        borderLeftWidth: 3,
        borderLeftColor: color,
        borderRadius: RADIUS.md,
        backgroundColor: ctx.theme.colors.surface1,
        padding: SPACE.lg,
        gap: SPACE.sm,
      }}
    >
      {workspaceLabel ? (
        <Text numberOfLines={1} style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>
          {workspaceLabel}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
        <Text numberOfLines={2} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: "600", flex: 1 }}>
          {agent.parentAgentId ? `↳ ${title}` : title}
        </Text>
        <Text style={{ color, fontSize: ctx.fonts.meta }}>{label}</Text>
      </View>
      {preview.data ? (
        <Text numberOfLines={2} style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta") }}>
          {preview.data}
        </Text>
      ) : null}
      {report ? (
        <Text
          numberOfLines={1}
          style={{ color: report.status === "blocked" && !report.closed ? ctx.theme.colors.statusDanger : ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}
        >
          {ctx.t("card.lastReport", { title: report.title ?? report.summary })}
        </Text>
      ) : null}
      {decisions.unreviewed ? (
        <Text style={{ color: ctx.theme.colors.statusWarning, fontSize: ctx.fonts.meta }}>{ctx.t("card.decisionsUnreviewed", { count: decisions.unreviewed })}</Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.md }}>
        <Text numberOfLines={1} style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, flex: 1 }}>
          {`${formatAgo(agent.lastActivityAt, ctx.now, ctx.t)} · ${agent.model ? `${agent.provider} / ${agent.model}` : agent.provider}`}
        </Text>
        {ctx.navigation ? (
          <CtaButton
            label={ctx.t("card.open")}
            accessibilityLabel={ctx.t("common.openNamed", { name: title })}
            theme={ctx.theme}
            onPress={() => ctx.navigation?.openAgent({ agentId: agentRef.id, serverId: agent.hostId })}
          />
        ) : null}
      </View>
      {agent.parentAgentId ? null : <SubSessions parentId={agentRef.id} ctx={ctx} />}
    </View>
  );
}

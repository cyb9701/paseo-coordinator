import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { MessageImage } from "../shared/images";
import { type Ask, type Decision, answerDecisionsRpc, askAgentRpc, composeAnswer, decisionTitle } from "../shared/model";
import { decisionBadges, summaryBadges } from "./card-badges";
import { asksForStopped, handedOver, summaryForStopped } from "./card-summaries";
import { AttachButton, InstructionBox, PhotoComposer, PhotoCount, usePhotos } from "./composer";
import { useCoordinatorState } from "./coordinator-state";
import { DecisionDetails } from "./decision-view";
import { type CardAgent, OpenAgentButton, PermissionBody, agentHead } from "./permission-cards";
import { usePending } from "./pending-store";
import { AnswerRow, Badges, InboxCard } from "./project-chip";
import { Markdown } from "./markdown-view";
import { toAgentRef } from "./refs";
import { SummaryBlock } from "./summary-view";
import { formatAgo } from "./time";
import { CtaButton, ErrorLine, ExpandableText, Fold, Muted, RADIUS, SPACE, TextBox, type ViewContext, lineHeight } from "./ui";

/** 결정마다 고른 답. null 은 에이전트 제안대로다. */
type Choices = Record<string, string | null>;

function OptionChip({ label, selected, onPress, ctx }: { label: string; selected: boolean; onPress(): void; ctx: ViewContext }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected ? ctx.theme.colors.accent : ctx.theme.colors.border,
        backgroundColor: selected || pressed ? ctx.theme.colors.surface2 : ctx.theme.colors.surface0,
        maxWidth: "100%",
      })}
    >
      <Text numberOfLines={1} style={{ color: selected ? ctx.theme.colors.foreground : ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: selected ? "600" : "400" }}>
        {selected ? `● ${label}` : label}
      </Text>
    </Pressable>
  );
}

/**
 * 멈춘 결정 한 건. 상자 대신 왼쪽 선으로 묶는다. 결정마다 상자를 두르면 테두리와 여백이 겹겹이 쌓여 결정 2건만으로 화면 한 장을 넘었다.
 * 윗줄은 번호·제목·종류(·배지), 그 아래 제안 두 줄, 가정 한 줄, 대안 칩이다. 근거는 카드 아래 '자세히 보기'에 있다.
 * 칩은 에이전트가 메시지로 물었을 때만 보인다. 질문 창으로 물었으면 답은 그 질문 창의 선택지로 한다.
 */
function StoppedDecision({
  decision,
  choice,
  onChoose,
  showBadges,
  ctx,
}: {
  decision: Decision;
  choice: string | null | undefined;
  onChoose?: (choice: string | null) => void;
  /** 결정이 여럿일 때만 결정마다 배지를 단다. 한 건이면 카드 머리의 배지와 같다. */
  showBadges: boolean;
  ctx: ViewContext;
}) {
  const assumption = decision.evidence.find((item) => item.basis === "assumption");
  return (
    <View style={{ gap: SPACE.sm, paddingLeft: SPACE.lg, borderLeftWidth: 2, borderColor: ctx.theme.colors.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.md, rowGap: SPACE.xs }}>
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "700" }}>{`#${decision.number}`}</Text>
        <Text selectable style={{ flexShrink: 1, color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: "600", lineHeight: lineHeight(ctx.fonts.body, "title") }}>
          {decisionTitle(decision)}
        </Text>
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>{ctx.t(`decisionKinds.${decision.kind}`)}</Text>
        {showBadges ? <Badges badges={decisionBadges([decision])} ctx={ctx} /> : null}
      </View>
      <Markdown source={decision.decision} lines={2} ctx={ctx} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} />
      {assumption ? (
        // 가정은 문장마다 줄을 바꿔 두 문장이 흔해서 두 줄까지 보인다. 한 줄로 두면 짧은 가정에도 '더 보기'가 붙었다.
        <Markdown source={assumption.text} lead="⚠ " lines={2} ctx={ctx} style={{ color: ctx.theme.colors.statusWarning, fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta") }} />
      ) : null}
      {onChoose && decision.alternatives.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, paddingTop: SPACE.xxs }}>
          <OptionChip label={ctx.t("stopped.asProposed")} selected={!choice} onPress={() => onChoose(null)} ctx={ctx} />
          {decision.alternatives.map((item) => (
            <OptionChip key={item.option} label={item.option} selected={choice === item.option} onPress={() => onChoose(item.option)} ctx={ctx} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** '질문하기' 한 번의 물음과 답. 물음은 3줄, 답은 8줄까지 보이고 넘치면 '더 보기'로 펼친다. 잘린 채 끝나면 답의 결론을 놓친다. */
function AskBox({ ask, ctx }: { ask: Ask; ctx: ViewContext }) {
  const question = ctx.t("stopped.question", { text: ask.text });
  const meta = { fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta") };
  return (
    <View style={{ gap: SPACE.xs, padding: 10, borderRadius: RADIUS.md, backgroundColor: ctx.theme.colors.surface0 }}>
      <ExpandableText text={question} lines={3} ctx={ctx} style={{ ...meta, color: ctx.theme.colors.foreground, fontWeight: "600" }}>
        {question}
      </ExpandableText>
      <PhotoCount count={ask.imageCount} ctx={ctx} />
      {ask.answer ? (
        // 답은 에이전트가 문단과 목록을 나눠 쓴 글이라 문장마다 다시 끊지 않는다.
        <Markdown source={ask.answer} lead={`${ctx.t("stopped.answerLead")} `} sentences={false} lines={8} ctx={ctx} style={{ ...meta, color: ctx.theme.colors.foreground }} />
      ) : (
        <Text style={{ ...meta, color: ctx.theme.colors.foregroundMuted }}>{ctx.t("stopped.waitingAnswer", { ago: formatAgo(ask.at, ctx.now, ctx.t) })}</Text>
      )}
    </View>
  );
}

/** 카드 제목. 요약이 있으면 사람이 할 일(ask), 없으면 결정 제목(여럿이면 '첫 제목 외 n건')이다. */
function headline(decisions: readonly Decision[], ask: string | null, ctx: ViewContext): string {
  if (ask?.trim()) return ask.trim();
  const first = decisionTitle(decisions[0]!);
  return decisions.length > 1 ? ctx.t("stopped.headlineMany", { title: first, count: decisions.length - 1 }) : first;
}

/**
 * 에이전트가 아직 결정을 기록하는 중인 카드. 결정 내용은 펼치지 않는다. 기록하는 동안 결정이 늘고 질문 창이 뜨면 답하는 칸이 바뀌어서,
 * 펼쳐 두면 읽는 도중에 내용이 바뀐다. 기다릴 수 없으면 '지금 보기'로 펼친다. 그때부터는 바뀔 수 있다는 것을 알고 본다.
 */
function RecordingCard({ agent, count, onPeek, ctx }: { agent: CardAgent; count: number; onPeek(): void; ctx: ViewContext }) {
  return (
    <InboxCard head={agentHead("decision", ctx.t("stopped.recordingTitle"), agent, { extra: ctx.t("kinds.decision", { count }) })} ctx={ctx}>
      <Muted text={ctx.t("stopped.recordingHint")} ctx={ctx} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
        <CtaButton label={ctx.t("stopped.peek")} theme={ctx.theme} onPress={onPeek} />
        <OpenAgentButton agent={agent} ctx={ctx} />
      </View>
    </InboxCard>
  );
}

/**
 * 에이전트가 멈추고 사람에게 넘긴 결정들. 에이전트마다 카드 하나다. 에이전트가 턴을 끝내거나 질문 창을 띄울 때까지는 RecordingCard 로
 * 접는다. 제목은 지금 정할 것(요약의 할 일)이고, 결정마다 제목·제안·대안만 보인다. 앞뒤 상황과 근거, diff 는 '자세히 보기'에 접혀 있다. 더 알아야 하면 '질문하기'로 에이전트에게 묻고, 답이 카드에 쌓인다.
 */
export function StoppedCard({ agentId, decisions, ctx }: { agentId: string; decisions: readonly Decision[]; ctx: ViewContext }) {
  const { state } = useCoordinatorState();
  const answerCall = useRpc(answerDecisionsRpc);
  const askCall = useRpc(askAgentRpc);
  const answer = useMutation({ mutationFn: (input: { text: string; images: MessageImage[] }) => answerCall({ agentId, ...input }) });
  const ask = useMutation({ mutationFn: (input: { text: string; images: MessageImage[] }) => askCall({ agentId, ...input }) });
  const [choices, setChoices] = useState<Choices>({});
  const [note, setNote] = useState("");
  const photos = usePhotos();
  const [asking, setAsking] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const agent = useAgent(toAgentRef(ctx.hostId, agentId), (a) => ({ title: a.title, hostId: a.hostId, workspaceId: a.workspaceId, status: a.status }));
  const first = decisions[0]!;
  // 사용자 지침에 따라 에이전트가 질문 창(AskUserQuestion)으로 묻기도 한다. 그러면 답은 그 질문 창으로 해야 에이전트가 받는다.
  const question = (usePending().pending.get(agentId) ?? []).find((request) => request.kind === "question") ?? null;
  const covering = summaryForStopped(state, agentId, decisions);
  const asks = asksForStopped(state, agentId, decisions);
  const cardAgent: CardAgent = {
    agentId,
    hostId: agent?.hostId ?? ctx.hostId,
    title: agent?.title ?? ctx.t("common.untitledAgent"),
    workspaceId: agent?.workspaceId ?? first.workspaceId,
    since: first.at,
  };
  if (!peeking && !handedOver(decisions, agent?.status ?? null, question !== null)) {
    return <RecordingCard agent={cardAgent} count={decisions.length} onPeek={() => setPeeking(true)} ctx={ctx} />;
  }
  const changed = Object.values(choices).some(Boolean);
  const ready = covering?.status === "done" ? covering.result : null;
  const askButton = (
    <CtaButton label={asking ? ctx.t("common.closeInstruct") : ctx.t("stopped.ask")} theme={ctx.theme} onPress={() => setAsking((value) => !value)} />
  );
  return (
    <InboxCard
      head={agentHead("decision", headline(decisions, ready?.ask ?? null, ctx), cardAgent, {
        extra: ctx.t("kinds.decision", { count: decisions.length }),
        badges: [...summaryBadges(covering), ...decisionBadges(decisions)],
        markdown: true,
      })}
      ctx={ctx}
    >
      <View style={{ gap: SPACE.lg }}>
        {decisions.map((decision) => (
          <StoppedDecision
            key={decision.id}
            decision={decision}
            choice={choices[decision.id]}
            showBadges={decisions.length > 1}
            onChoose={question ? undefined : (choice) => setChoices((current) => ({ ...current, [decision.id]: choice }))}
            ctx={ctx}
          />
        ))}
      </View>
      {question ? (
        <PermissionBody request={question} agent={cardAgent} ctx={ctx} />
      ) : (
        <View style={{ gap: SPACE.md }}>
          <PhotoComposer draft={photos} ctx={ctx}>
            <AnswerRow
              ctx={ctx}
              input={<TextBox value={note} onChange={setNote} placeholder={ctx.t("stopped.notePlaceholder")} ctx={ctx} lines={1} />}
              action={
                <>
                  <AttachButton draft={photos} disabled={answer.isPending || answer.isSuccess} ctx={ctx} />
                  <CtaButton
                    label={changed || note.trim() || photos.photos.length ? ctx.t("stopped.sendAnswer") : ctx.t("stopped.goAhead")}
                    tone="primary"
                    // 보낸 뒤 상태가 다시 오기 전까지 카드가 남아 있다. 그동안 다시 눌러 같은 답이 두 번 가지 않게 막는다.
                    disabled={answer.isPending || answer.isSuccess || photos.reading}
                    theme={ctx.theme}
                    onPress={() => answer.mutate({ text: composeAnswer(decisions, choices, note), images: photos.images })}
                  />
                </>
              }
            />
          </PhotoComposer>
          <ErrorLine error={answer.error} ctx={ctx} />
        </View>
      )}
      {asks.length ? (
        // 물음마다 칸을 나눈다. 한 상자에 모으면 어디까지가 앞 물음의 답인지 보이지 않았다. 답은 몇 천 자까지 와서 접어 두고 '더 보기'로 펼친다.
        <View style={{ gap: SPACE.sm }}>
          <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "600" }}>{ctx.t("stopped.qa")}</Text>
          {asks.map((item) => (
            <AskBox key={item.id} ask={item} ctx={ctx} />
          ))}
        </View>
      ) : null}
      <Fold
        ctx={ctx}
        leading={
          <>
            {askButton}
            {/* 질문 창이 있으면 PermissionBody 가 에이전트 열기를 이미 그린다. */}
            {question ? null : <OpenAgentButton agent={cardAgent} ctx={ctx} />}
          </>
        }
        items={[
          { label: ctx.t("stopped.context"), content: <SummaryBlock summary={covering} agentId={agentId} ctx={ctx} /> },
          {
            label: ctx.t("stopped.evidence"),
            count: decisions.length,
            content: (
              <View style={{ gap: SPACE.xl }}>
                {decisions.map((decision) => (
                  <View key={decision.id} style={{ gap: SPACE.sm }}>
                    <Text style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: "600" }}>{`#${decision.number} ${decisionTitle(decision)}`}</Text>
                    <DecisionDetails decision={decision} ctx={ctx} />
                  </View>
                ))}
              </View>
            ),
          },
        ]}
      />
      {asking ? (
        <InstructionBox
          placeholder={ctx.t("stopped.askPlaceholder")}
          submitLabel={ctx.t("stopped.sendAsk")}
          busy={ask.isPending}
          ctx={ctx}
          // 질문 창이 떠 있으면 물음이 그 질문 창의 답으로 가는데, 그 답에는 사진 칸이 없다.
          photos={question ? "unavailable" : "attach"}
          onSubmit={(text, images) => ask.mutateAsync({ text, images }).then(() => setAsking(false))}
        />
      ) : null}
      <ErrorLine error={ask.error} ctx={ctx} />
    </InboxCard>
  );
}

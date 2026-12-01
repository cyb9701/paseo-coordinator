import { useAgent, useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { Fragment, type ReactNode, useState } from "react";
import { Text, type TextStyle, View } from "react-native";
import type { MessageImage } from "../shared/images";
import { type Ask, type Decision, answerDecisionsRpc, askAgentRpc, composeAnswer, decisionTitle } from "../shared/model";
import { decisionBadges } from "./card-badges";
import { asksForStopped, handedOver, summaryForStopped } from "./card-summaries";
import { AttachButton, InstructionBox, PhotoComposer, PhotoCount, usePhotos } from "./composer";
import { useCoordinatorState, useWorkspaceStatuses } from "./coordinator-state";
import { DecisionDetails } from "./decision-view";
import { type CardAgent, ChoiceRow, OpenAgentButton, PermissionBody, agentHead } from "./permission-cards";
import { usePending } from "./pending-store";
import { AnswerRow, InboxCard } from "./project-chip";
import { Markdown } from "./markdown-view";
import { toAgentRef, toWorkspaceRef } from "./refs";
import { type MustNotMiss, type StoppedSection, mustNotMiss, openSections } from "./stopped-brief";
import { BackgroundBlock, SectionLabel, SourceTag, TaggedLine } from "./summary-view";
import { formatAgo } from "./time";
import { CtaButton, ErrorLine, ExpandableText, Fold, Muted, RADIUS, SPACE, TextBox, type ViewContext, lineHeight } from "./ui";

/** 결정마다 고른 답. null 은 에이전트 제안대로다. */
type Choices = Record<string, string | null>;

/**
 * 메시지로 물은 멈춘 결정 한 건: 번호와 제목, 에이전트의 제안 원문, 대안. 대안은 질문 창의 선택지와 같은 모양으로 이름(option)과
 * 고르지 않은 이유(whyNot)를 원문 그대로 보이고 고르게 한다. 자르거나 문장마다 줄을 바꾸지 않는다(사용자 결정, 2026-12-01).
 * 가정과 되돌리기 비용은 위의 '놓치면 안 되는 것'에, 이유·근거·파일·diff 는 '원문'에 있다.
 * 결정마다 상자 대신 왼쪽 선으로 묶는다. 상자를 두르면 테두리와 여백이 겹겹이 쌓인다.
 */
function Proposal({ decision, choice, onChoose, ctx }: { decision: Decision; choice: string | null | undefined; onChoose(choice: string | null): void; ctx: ViewContext }) {
  return (
    <View style={{ gap: SPACE.md, paddingLeft: SPACE.lg, borderLeftWidth: 2, borderColor: ctx.theme.colors.border }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.md, rowGap: SPACE.xs }}>
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "700" }}>{`#${decision.number}`}</Text>
        <Text selectable style={{ flexShrink: 1, color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: "600", lineHeight: lineHeight(ctx.fonts.body, "title") }}>
          {decisionTitle(decision)}
        </Text>
      </View>
      <Markdown source={decision.decision} sentences={false} ctx={ctx} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} />
      {decision.alternatives.length ? (
        <View style={{ gap: SPACE.sm }}>
          <ChoiceRow label={ctx.t("stopped.asProposed")} active={!choice} onPress={() => onChoose(null)} ctx={ctx} />
          {decision.alternatives.map((item) => (
            <ChoiceRow
              key={item.option}
              label={item.option}
              description={item.whyNot}
              descriptionLead={`${ctx.t("stopped.whyNot")} `}
              active={choice === item.option}
              onPress={() => onChoose(item.option)}
              ctx={ctx}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** 다른 워크스페이스와 겹치는 파일 한 줄. 워크스페이스 이름은 Paseo 에서 읽는다. */
function OverlapMiss({ item, body, ctx }: { item: Extract<MustNotMiss, { kind: "overlap" }>; body: TextStyle; ctx: ViewContext }) {
  const name = useWorkspace(toWorkspaceRef(ctx.hostId, item.workspaceId), (w) => w.title ?? w.name);
  return (
    <TaggedLine tag={<SourceTag label={item.decisions.map((number) => `#${number}`).join(" ")} tone="warning" ctx={ctx} />} ctx={ctx}>
      <Text selectable style={body}>
        {ctx.t("stopped.miss.overlap", { workspace: name ?? item.workspaceId, files: item.files.join(", ") })}
      </Text>
    </TaggedLine>
  );
}

/**
 * 놓치면 안 되는 것. 요약 모델이 아니라 결정 기록과 git·PR 상태에서 바로 만든다(client/stopped-brief.ts). 가정은 에이전트가 쓴 글
 * 그대로 둔다. 줄 앞 태그는 어느 결정(#n)이나 PR 의 일인지이고, 색은 가정·겹침은 경고, 되돌리기·실패한 체크는 위험이다.
 */
function MustNotMissBlock({ items, ctx }: { items: readonly MustNotMiss[]; ctx: ViewContext }) {
  const body = { color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") };
  return (
    <View style={{ gap: SPACE.sm }}>
      <SectionLabel text={ctx.t("stopped.mustNotMiss")} color={ctx.theme.colors.statusWarning} ctx={ctx} />
      {items.map((item, index) => {
        switch (item.kind) {
          case "assumption":
            return (
              <TaggedLine key={index} tag={<SourceTag label={`#${item.decision}`} tone="warning" ctx={ctx} />} ctx={ctx}>
                <Markdown source={item.text} lead={`${ctx.t("stopped.miss.assumption")} `} sentences={false} style={body} ctx={ctx} />
              </TaggedLine>
            );
          case "undo":
            return (
              <TaggedLine key={index} tag={<SourceTag label={`#${item.decision}`} tone="danger" ctx={ctx} />} ctx={ctx}>
                <Text selectable style={body}>
                  {ctx.t(`stopped.miss.${item.reversible}`, { title: item.title })}
                </Text>
              </TaggedLine>
            );
          case "overlap":
            return <OverlapMiss key={index} item={item} body={body} ctx={ctx} />;
          case "failingChecks":
            return (
              <TaggedLine key={index} tag={<SourceTag label={item.pullRequest ? `PR #${item.pullRequest}` : "PR"} tone="danger" ctx={ctx} />} ctx={ctx}>
                <Text selectable style={body}>
                  {item.names.length ? ctx.t("stopped.miss.checks", { names: item.names.join(", ") }) : ctx.t("stopped.miss.checksUnnamed")}
                </Text>
              </TaggedLine>
            );
        }
      })}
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
 * 에이전트가 멈추고 사람에게 넘긴 결정들. 에이전트마다 카드 하나다. 에이전트가 턴을 끝내거나 질문 창을 띄울 때까지는 RecordingCard 로 접는다.
 * 사람이 긴 글을 읽지 않고 맥락을 정확히 알고 빨리 정하게 하려고, 배경을 먼저 둔다(사용자 결정, 2026-12-01). 위에서부터
 * 제목(요약의 ask), 배경(요약 모델이 쓴 출처 붙은 두세 줄), 놓치면 안 되는 것(기록에서 모델 없이), 에이전트가 쓴 질문과 선택지 원문,
 * 답하는 칸이다. 예전에는 요약을 '자세히 보기'에 접고 제안·가정과 질문 창을 함께 펼쳐 같은 내용이 두 번 보였다.
 * 결정 기록 전체(이유, 근거, 대안, 파일, diff)는 '원문' 하나에 접어 둔다. 더 알아야 하면 '질문하기'로 에이전트에게 묻고, 답이 카드에 쌓인다.
 */
export function StoppedCard({ agentId, decisions, ctx }: { agentId: string; decisions: readonly Decision[]; ctx: ViewContext }) {
  const { state } = useCoordinatorState();
  const statuses = useWorkspaceStatuses(ctx.hostId);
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
  // 사용자 지침에 따라 에이전트가 질문 창으로 묻기도 한다. 그러면 답은 그 질문 창으로 해야 에이전트가 받는다. 질문 창은 provider 와
  // 관계없이 Paseo 권한 요청의 kind "question" 으로 온다.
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
  const misses = mustNotMiss(decisions, statuses.data?.workspaces);
  const sections: Record<StoppedSection, () => ReactNode> = {
    background: () => <BackgroundBlock summary={covering} agentId={agentId} ctx={ctx} />,
    mustNotMiss: () => <MustNotMissBlock items={misses} ctx={ctx} />,
    questionWindow: () => (question ? <PermissionBody request={question} agent={cardAgent} ctx={ctx} /> : null),
    proposals: () => (
      <>
        <View style={{ gap: SPACE.xl }}>
          {decisions.map((decision) => (
            <Proposal
              key={decision.id}
              decision={decision}
              choice={choices[decision.id]}
              onChoose={(choice) => setChoices((current) => ({ ...current, [decision.id]: choice }))}
              ctx={ctx}
            />
          ))}
        </View>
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
      </>
    ),
  };
  return (
    <InboxCard
      head={agentHead("decision", headline(decisions, ready?.ask ?? null, ctx), cardAgent, {
        extra: ctx.t("kinds.decision", { count: decisions.length }),
        badges: decisionBadges(decisions),
        markdown: true,
      })}
      ctx={ctx}
    >
      {openSections(question !== null, misses).map((key) => (
        <Fragment key={key}>{sections[key]()}</Fragment>
      ))}
      {asks.length ? (
        // 물음마다 칸을 나눈다. 한 상자에 모으면 어디까지가 앞 물음의 답인지 보이지 않았다. 답은 몇 천 자까지 와서 접어 두고 '더 보기'로 펼친다.
        <View style={{ gap: SPACE.sm }}>
          <SectionLabel text={ctx.t("stopped.qa")} ctx={ctx} />
          {asks.map((item) => (
            <AskBox key={item.id} ask={item} ctx={ctx} />
          ))}
        </View>
      ) : null}
      <Fold
        ctx={ctx}
        leading={
          <>
            <CtaButton label={asking ? ctx.t("common.closeInstruct") : ctx.t("stopped.ask")} theme={ctx.theme} onPress={() => setAsking((value) => !value)} />
            {/* 질문 창이 있으면 PermissionBody 가 에이전트 열기를 이미 그린다. */}
            {question ? null : <OpenAgentButton agent={cardAgent} ctx={ctx} />}
          </>
        }
        items={[
          {
            label: ctx.t("stopped.original"),
            count: decisions.length,
            content: (
              <View style={{ gap: SPACE.xl }}>
                {decisions.map((decision) => (
                  <View key={decision.id} style={{ gap: SPACE.sm }}>
                    <Text selectable style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: "600" }}>
                      {`#${decision.number} ${decisionTitle(decision)}`}
                      <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "400" }}>{`  ${ctx.t(`decisionKinds.${decision.kind}`)}`}</Text>
                    </Text>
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

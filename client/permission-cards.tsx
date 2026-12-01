import type { AgentRef } from "@getpaseo/plugin/client";
import { useAgent, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { MessageImage } from "../shared/images";
import { sendInstructionRpc } from "../shared/model";
import { CONTINUE_MESSAGE } from "../shared/messages";
import type { BadgeSpec } from "./card-badges";
import { useCoordinatorState } from "./coordinator-state";
import { attentionCards } from "./attention";
import { errorHeadline, summaryForError } from "./card-summaries";
import { AttachButton, InstructionBox, PhotoComposer, PhotosUnavailable, usePhotos } from "./composer";
import { toAgentRef } from "./refs";
import { usePending } from "./pending-store";
import {
  type PermissionAction,
  type PermissionRequest,
  type PermissionResponse,
  type QuestionItem,
  QUESTION_SKIPPED,
  actionResponse,
  decisionPrompt,
  instructionResponse,
  isDestructiveCommand,
  isQuestionAnswered,
  planText,
  questionItems,
  questionResponse,
  requestActions,
  toolFacts,
} from "./permissions";
import { AnswerRow, type CardKind, type CardTopProps, InboxCard } from "./project-chip";
import { Markdown } from "./markdown-view";
import { BackgroundBlock } from "./summary-view";
import { CodeBox, CtaButton, ErrorLine, Fold, SPACE, TextBox, type ViewContext, RADIUS, lineHeight } from "./ui";

export interface CardAgent {
  agentId: string;
  hostId: string;
  title: string;
  workspaceId: string;
  since: string;
}

/** 한 에이전트의 카드 머리. 위치와 기다린 시간은 머리가 그리고, 카드는 종류와 정할 것만 고른다. */
export function agentHead(kind: CardKind, title: string, agent: CardAgent, extra?: Pick<CardTopProps, "badges" | "extra" | "color" | "markdown">): CardTopProps {
  return { kind, title, workspaceId: agent.workspaceId, hostId: agent.hostId, since: agent.since, ...extra };
}

/** 에이전트 열기. 카드에서 끝낼 수 없을 때 가는 길이라 보조 동작이다. */
export function OpenAgentButton({ agent, ctx }: { agent: Pick<CardAgent, "agentId" | "hostId">; ctx: ViewContext }) {
  if (!ctx.navigation) return null;
  return (
    <CtaButton
      label={ctx.t("common.openAgent")}
      theme={ctx.theme}
      onPress={() => ctx.navigation?.openAgent({ agentId: agent.agentId, serverId: agent.hostId })}
    />
  );
}

/**
 * 고를 수 있는 선택지 한 줄: 이름과 그 아래 설명. 질문 창의 선택지와, 메시지로 물은 멈춘 결정의 대안이 같은 모양을 쓴다.
 * 이름과 설명은 에이전트가 쓴 원문 그대로 둔다. 줄 수로 자르거나 문장마다 줄을 바꾸지 않는다. 사람은 에이전트가 사람에게 묻는 화면의
 * 원문을 그대로 읽고 고르고 싶어 한다(사용자 결정, 2026-12-01).
 */
export function ChoiceRow({
  label,
  description,
  descriptionLead,
  active,
  multi = false,
  onPress,
  ctx,
}: {
  label: string;
  description?: string | null;
  /** 설명 앞에 붙일 이름. 대안의 whyNot 처럼 설명이 '고르지 않은 이유'일 때 그 뜻을 밝힌다. */
  descriptionLead?: string;
  active: boolean;
  multi?: boolean;
  onPress(): void;
  ctx: ViewContext;
}) {
  return (
    <Pressable
      accessibilityRole={multi ? "checkbox" : "radio"}
      accessibilityState={{ checked: active }}
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        padding: 10,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: active ? ctx.theme.colors.accent : ctx.theme.colors.border,
        backgroundColor: active ? ctx.theme.colors.surface2 : ctx.theme.colors.surface0,
        gap: SPACE.xxs,
      }}
    >
      <Text style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, fontWeight: active ? "600" : "400" }}>
        {active ? "● " : "○ "}
        {label}
      </Text>
      {description ? (
        <Markdown
          source={description}
          lead={descriptionLead}
          sentences={false}
          style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta") }}
          ctx={ctx}
        />
      ) : null}
    </Pressable>
  );
}

function QuestionForm({
  items,
  selected,
  typed,
  onToggle,
  onType,
  ctx,
}: {
  items: QuestionItem[];
  selected: Record<string, string[]>;
  typed: Record<string, string>;
  onToggle(question: string, label: string, multi: boolean): void;
  onType(question: string, text: string): void;
  ctx: ViewContext;
}) {
  return (
    <View style={{ gap: SPACE.xl }}>
      {items.map((item) => (
        <View key={item.question} style={{ gap: SPACE.md }}>
          {/* 에이전트의 질문은 길 때가 많다. 굵은 큰 글씨로 두면 벽처럼 보여서 본문 크기로 둔다. 짧은 머리말만 굵게 둔다.
              질문은 에이전트가 쓴 원문 그대로 둔다. 자르거나 문장마다 줄을 바꾸지 않는다(사용자 결정, 2026-12-01). */}
          {item.header ? <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "600" }}>{item.header}</Text> : null}
          <Markdown source={item.question} sentences={false} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} ctx={ctx} />
          {item.multiSelect ? <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>{ctx.t("permission.multiSelect")}</Text> : null}
          <View style={{ gap: SPACE.sm }}>
            {item.options.map((option) => (
              <ChoiceRow
                key={option.label}
                label={option.label}
                description={option.description}
                active={selected[item.question]?.includes(option.label) ?? false}
                multi={item.multiSelect}
                onPress={() => onToggle(item.question, option.label, item.multiSelect)}
                ctx={ctx}
              />
            ))}
          </View>
          {item.allowOther ? (
            <TextInput
              value={typed[item.question] ?? ""}
              onChangeText={(text) => onType(item.question, text)}
              placeholder={ctx.t("permission.answerYourself")}
              placeholderTextColor={ctx.theme.colors.foregroundMuted}
              accessibilityLabel={ctx.t("permission.answerYourselfFor", { question: item.question })}
              style={{
                padding: 10,
                borderRadius: RADIUS.md,
                borderWidth: 1,
                borderColor: ctx.theme.colors.border,
                backgroundColor: ctx.theme.colors.surface0,
                color: ctx.theme.colors.foreground,
                fontSize: ctx.fonts.body,
              }}
            />
          ) : null}
        </View>
      ))}
    </View>
  );
}

// Paseo 가 준 동작(계획 승인의 Implement 등)은 그 label 을 쓰고, 기본 허용/거절은 화면 언어로 보인다.
function actionLabel(action: PermissionAction, ctx: ViewContext): string {
  if (action.label) return action.label;
  return action.behavior === "allow" ? ctx.t("permission.allow") : ctx.t("permission.deny");
}

/**
 * 권한 요청과 에이전트의 질문(AskUserQuestion). 플러그인이 대신 답하지 않고 사람이 카드에서 바로 답한다.
 * 제목은 무엇에 답할지(허용할까요?)이고, 지우는 명령이면 '삭제 명령' 배지를 단다.
 */
function PermissionCard({ request, agent, ctx }: { request: PermissionRequest; agent: CardAgent; ctx: ViewContext }) {
  const command = request.kind === "tool" ? toolFacts(request).command : null;
  const badges: BadgeSpec[] = command && isDestructiveCommand(command) ? [{ key: "destructive", tone: "danger" }] : [];
  return (
    <InboxCard head={agentHead(request.kind === "question" ? "question" : "permission", decisionPrompt(request, ctx.t), agent, { badges })} ctx={ctx}>
      <PermissionBody request={request} agent={agent} ctx={ctx} />
    </InboxCard>
  );
}

/**
 * 권한 요청의 본문과 버튼. 무엇에 답할지는 카드 머리에 있어 여기서는 원문(명령, 질문)과 버튼만 그린다.
 * 멈춘 결정 카드는 에이전트가 질문 창으로 물었을 때 이것을 답 칸 자리에 넣는다.
 */
export function PermissionBody({ request, agent, ctx }: { request: PermissionRequest; agent: CardAgent; ctx: ViewContext }) {
  const paseo = usePaseo();
  const respond = useMutation({
    mutationFn: (response: PermissionResponse) => paseo.agents.ref(toAgentRef(agent.hostId, agent.agentId)).respondToPermission({ requestId: request.id, response }),
  });
  const [instructing, setInstructing] = useState(false);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const busy = respond.isPending;
  const questions = request.kind === "question" ? questionItems(request) : [];
  const plan = request.kind === "plan" ? planText(request) : null;
  const facts = request.kind === "tool" ? toolFacts(request) : null;
  const actions = requestActions(request);
  const allAnswered = questions.length > 0 && questions.every((item) => isQuestionAnswered(item, selected, typed));
  const toggle = (question: string, label: string, multi: boolean) =>
    setSelected((current) => {
      const previous = current[question] ?? [];
      const next = multi ? (previous.includes(label) ? previous.filter((value) => value !== label) : [...previous, label]) : [label];
      return { ...current, [question]: next };
    });
  return (
    <View style={{ gap: SPACE.lg }}>
      {/* 허용할 명령 원문은 밖에 둔다. 명령을 보지 않고 허용하면 안 된다. 입력값, 설명, 계획 원문은 자세히 보기에 있다. */}
      {questions.length > 0 ? (
        <>
          <QuestionForm
            items={questions}
            selected={selected}
            typed={typed}
            onToggle={toggle}
            onType={(question, text) => setTyped((current) => ({ ...current, [question]: text }))}
            ctx={ctx}
          />
          <PhotosUnavailable ctx={ctx} />
        </>
      ) : facts?.command ? (
        <CodeBox text={facts.command} ctx={ctx} />
      ) : null}
      {/* 주 버튼과 보조 버튼을 한 줄에 둔다. 두 줄로 나누면 카드 높이만 늘고 어느 줄이 답하는 곳인지 다시 찾아야 한다. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        {request.kind === "question" ? (
          <>
            <CtaButton
              label={ctx.t("permission.sendAnswer")}
              tone="primary"
              disabled={busy || !allAnswered}
              theme={ctx.theme}
              onPress={() => respond.mutate(questionResponse(questions, selected, typed, request.input))}
            />
            <CtaButton
              label={ctx.t("permission.skipQuestion")}
              disabled={busy}
              theme={ctx.theme}
              onPress={() => respond.mutate({ behavior: "deny", message: QUESTION_SKIPPED })}
            />
          </>
        ) : (
          actions.map((action) => (
            <CtaButton
              key={action.id}
              label={actionLabel(action, ctx)}
              tone={action.behavior === "allow" && action.variant !== "secondary" ? "primary" : "neutral"}
              disabled={busy}
              theme={ctx.theme}
              onPress={() => respond.mutate(actionResponse(request, action))}
            />
          ))
        )}
        <CtaButton
          label={instructing ? ctx.t("common.closeInstruct") : ctx.t("common.instruct")}
          disabled={busy}
          theme={ctx.theme}
          onPress={() => setInstructing((value) => !value)}
        />
        <OpenAgentButton agent={agent} ctx={ctx} />
      </View>
      <ErrorLine error={respond.error} ctx={ctx} />
      <Fold
        ctx={ctx}
        items={[
          facts && facts.inputs.length > 0
            ? {
                label: ctx.t("permission.facts"),
                count: facts.inputs.length,
                content: facts.inputs.map(([key, value]) => (
                  <Text key={key} selectable style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.meta }}>
                    {`${key}: ${value}`}
                  </Text>
                )),
              }
            : null,
          request.description && request.kind !== "question"
            ? { label: ctx.t("permission.description"), content: <Markdown source={request.description} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} ctx={ctx} /> }
            : null,
          plan
            ? {
                label: ctx.t("permission.plan"),
                // 계획은 길어서 높이를 막고 안에서 스크롤한다. Android 는 nestedScrollEnabled 가 없으면 안쪽이 스크롤되지 않는다.
                content: (
                  <ScrollView nestedScrollEnabled style={{ maxHeight: 320 }}>
                    <Markdown source={plan} sentences={false} style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") }} ctx={ctx} />
                  </ScrollView>
                ),
              }
            : null,
        ]}
      />
      {instructing ? (
        <InstructionBox
          placeholder={ctx.t("permission.instructionPlaceholder")}
          submitLabel={ctx.t("permission.denyWithInstruction")}
          busy={busy}
          ctx={ctx}
          // 권한 요청의 답(respondToPermission)에는 사진 칸이 없다.
          photos="unavailable"
          onSubmit={(text) => respond.mutateAsync(instructionResponse(request, text))}
        />
      ) : null}
    </View>
  );
}

/**
 * 실패한 턴. 제목은 요약의 할 일, 없으면 에러 원문의 첫 줄이다. 그 아래 멈춘 결정 카드와 같은 배경(출처가 붙은 두세 줄)을 둔다.
 * 원문 전체는 접어 둔다.
 * 요청 한도나 네트워크처럼 다시 하면 풀리는 에러가 많아, 칸을 비우고 누르면 이어서 하라고 보낸다. 다른 지시를 쓰면 그 글을 보낸다.
 */
function ErrorCard({ message, agent, ctx }: { message: string | null; agent: CardAgent; ctx: ViewContext }) {
  const { state } = useCoordinatorState();
  const instruct = useRpc(sendInstructionRpc);
  const send = useMutation({ mutationFn: (input: { text: string; images: MessageImage[] }) => instruct({ agentId: agent.agentId, ...input }) });
  const [note, setNote] = useState("");
  const photos = usePhotos();
  const current = summaryForError(state, agent.agentId, agent.since);
  const title = errorHeadline(current, message) ?? ctx.t("permission.errorNoMessage");
  return (
    <InboxCard head={agentHead("error", title, agent)} ctx={ctx}>
      <BackgroundBlock summary={current} agentId={agent.agentId} ctx={ctx} />
      <PhotoComposer draft={photos} ctx={ctx}>
        <AnswerRow
          ctx={ctx}
          input={<TextBox value={note} onChange={setNote} placeholder={ctx.t("errorCard.placeholder")} ctx={ctx} lines={1} />}
          action={
            <>
              <AttachButton draft={photos} disabled={send.isPending || send.isSuccess} ctx={ctx} />
              <CtaButton
                label={note.trim() ? ctx.t("errorCard.sendInstruction") : ctx.t("errorCard.continue")}
                tone="primary"
                // 보낸 뒤 에이전트가 다시 일하기 전까지 카드가 남아 있다. 그동안 다시 눌러 같은 지시가 두 번 가지 않게 막는다.
                disabled={send.isPending || send.isSuccess || photos.reading}
                theme={ctx.theme}
                onPress={() => send.mutate({ text: note.trim() || CONTINUE_MESSAGE, images: photos.images })}
              />
            </>
          }
        />
      </PhotoComposer>
      {send.data?.delivery === "queued" ? <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta }}>{ctx.t("common.queued")}</Text> : null}
      <ErrorLine error={send.error} ctx={ctx} />
      <Fold
        ctx={ctx}
        leading={<OpenAgentButton agent={agent} ctx={ctx} />}
        items={[{ label: ctx.t("errorCard.raw"), content: <CodeBox text={message ?? ctx.t("permission.errorNoMessage")} ctx={ctx} maxHeight={200} /> }]}
      />
    </InboxCard>
  );
}

/** 한 에이전트가 기다리는 권한 요청과 에러를 카드로 그린다. 권한 요청이 여러 개면 카드도 여러 개다. */
export function AgentAttention({ agentRef, ctx, folded = false }: { agentRef: AgentRef; ctx: ViewContext; folded?: boolean }) {
  const directory = usePending();
  const agent = useAgent(agentRef, (a) => ({
    title: a.title,
    workspaceId: a.workspaceId,
    hostId: a.hostId,
    lastActivityAt: a.lastActivityAt,
    status: a.status,
    attentionReason: a.attentionReason,
  }));
  if (!agent) return null;
  const cardAgent: CardAgent = {
    agentId: agentRef.id,
    hostId: agent.hostId,
    title: agent.title ?? ctx.t("common.untitledAgent"),
    workspaceId: agent.workspaceId,
    // 인박스가 카드를 세우는 기준(기다리기 시작한 시각)과 같은 값을 보여야 순서와 시간이 맞는다.
    since: directory.since.get(agentRef.id) ?? agent.lastActivityAt,
  };
  // 멈춘 결정이 있는 에이전트의 질문은 그 결정 카드 안에 그린다(folded). 카드가 두 장 뜨지 않게 여기서는 뺀다.
  const { requests: pending, hidden } = attentionCards(directory, agentRef.id, folded);
  if (hidden) return null;
  if (pending.length > 0) {
    return (
      <>
        {pending.map((request) => (
          <PermissionCard key={request.id} request={request} agent={cardAgent} ctx={ctx} />
        ))}
      </>
    );
  }
  if (agent.status === "error" || agent.attentionReason === "error") {
    return <ErrorCard message={directory.errors.get(agentRef.id) ?? null} agent={cardAgent} ctx={ctx} />;
  }
  // attentionReason 은 권한 대기인데 목록 구독이 아직 요청을 받지 못한 짧은 순간.
  return (
    <InboxCard head={agentHead("permission", ctx.t("prompts.other", { name: agent.title ?? ctx.t("common.untitledAgent") }), cardAgent)} ctx={ctx}>
      <Text style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body }}>
        {directory.failure
          ? ctx.t("permission.requestListFailed", { reason: directory.failure })
          : directory.ready
            ? ctx.t("permission.requestNotFound")
            : ctx.t("permission.loadingRequest")}
      </Text>
      <View style={{ flexDirection: "row" }}>
        <OpenAgentButton agent={cardAgent} ctx={ctx} />
      </View>
    </InboxCard>
  );
}

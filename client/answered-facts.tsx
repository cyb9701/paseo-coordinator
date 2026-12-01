import { useAgent } from "@getpaseo/plugin/client";
import { View } from "react-native";
import { readSentMessage } from "../shared/messages";
import type { FactAnswer } from "../shared/model";
import { toAgentRef } from "./refs";
import { formatAgo } from "./time";
import { ExpandableText, Muted, SPACE, SectionHeader, type ViewContext, lineHeight } from "./ui";

/**
 * 대신 답한 사실 하나. 보낸 글에서 머리와 꼬리(에이전트에게 주는 안내)를 떼고 본문만 보인다. 본문은 플러그인이 쓴 글이라 Markdown 으로
 * 읽지 않는다. 경로의 밑줄이 기울임으로 바뀌면 보낸 글과 달라 보인다.
 */
function FactLine({ fact, ctx }: { fact: FactAnswer; ctx: ViewContext }) {
  const title = useAgent(toAgentRef(ctx.hostId, fact.agentId), (a) => a.title);
  const body = readSentMessage(fact.text).find((part) => part.kind === "fact");
  const text = body?.kind === "fact" ? body.text : fact.text;
  const style = { color: ctx.theme.colors.foreground, fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta") };
  return (
    <View style={{ gap: SPACE.xxs }}>
      <Muted text={`${title ?? ctx.t("common.untitledAgent")} · ${ctx.t(`facts.kind.${fact.target.kind}`)} · ${formatAgo(fact.at, ctx.now, ctx.t)}`} ctx={ctx} />
      <ExpandableText text={text} lines={2} style={style} ctx={ctx}>
        {text}
      </ExpandableText>
    </View>
  );
}

/**
 * 인박스 맨 아래의 '대신 답한 사실'(사용자 결정, 2026-12-01). 질문 찾기가 알아본 사실 질문에 플러그인이 Paseo 와 git 에서 읽은 값으로 답한
 * 기록이다. 사람 대신 무엇이 오갔는지 볼 수 있게 두지만, 사람이 할 일이 아니어서 구역 숫자를 달지 않고 탭과 사이드바 숫자에도 세지 않는다.
 * 예전에는 코디네이터 자리에 다이제스트마다 접어 두었다. 이제 다이제스트와 상관없이 답하므로 인박스로 옮겼다.
 */
export function AnsweredFacts({ facts, ctx }: { facts: readonly FactAnswer[]; ctx: ViewContext }) {
  if (!facts.length) return null;
  return (
    <View style={{ gap: SPACE.lg }}>
      <SectionHeader title={ctx.t("facts.title")} hint={ctx.t("facts.hint")} ctx={ctx} />
      {facts.map((fact) => (
        <FactLine key={fact.id} fact={fact} ctx={ctx} />
      ))}
    </View>
  );
}

import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { type BackgroundLine, type Summary, summarizeRpc } from "../shared/model";
import { useT } from "./i18n";
import { Markdown } from "./markdown-view";
import { formatAgo } from "./time";
import { CtaButton, ErrorLine, Muted, type ViewContext, SPACE, lineHeight } from "./ui";

const STUCK_MS = 7 * 60_000;

/** 배경 한 줄의 출처 태그. 결정이면 번호를, 아니면 출처 이름을 쓴다. 자료에 없는 것(unknown)은 경고색으로 둔다. */
export function SourceTag({ label, tone = "muted", ctx }: { label: string; tone?: "muted" | "warning" | "danger"; ctx: ViewContext }) {
  const color = tone === "warning" ? ctx.theme.colors.statusWarning : tone === "danger" ? ctx.theme.colors.statusDanger : ctx.theme.colors.foregroundMuted;
  return (
    <View
      style={{
        alignSelf: "flex-start",
        paddingHorizontal: SPACE.sm,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: ctx.theme.colors.border,
        backgroundColor: ctx.theme.colors.surface2,
      }}
    >
      <Text numberOfLines={1} style={{ color, fontSize: ctx.fonts.meta, fontWeight: "600", lineHeight: lineHeight(ctx.fonts.meta, "meta") }}>
        {label}
      </Text>
    </View>
  );
}

/** 태그 하나와 글 한 줄. 배경과 '놓치면 안 되는 것'이 같은 모양을 쓴다. 태그를 줄 앞에 세워 글이 여러 줄로 넘어가도 태그 아래로 흐르지 않게 한다. */
export function TaggedLine({ tag, children, ctx }: { tag: ReactNode; children: ReactNode; ctx: ViewContext }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
      {tag}
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </View>
  );
}

function sourceLabel(line: BackgroundLine, ctx: ViewContext): string {
  if (line.source === "decision" && line.decision !== null) return `#${line.decision}`;
  return ctx.t(`summary.source.${line.source}`);
}

/** 구역 이름. 카드 본문을 '배경', '놓치면 안 되는 것', 질문처럼 나눠 훑을 때 어디서 무엇이 시작하는지 보이게 한다. */
export function SectionLabel({ text, color, ctx }: { text: string; color?: string; ctx: ViewContext }) {
  return <Text style={{ color: color ?? ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "600" }}>{text}</Text>;
}

/**
 * 배경: 요약 모델이 쓴 두세 줄과 줄마다의 출처(사람의 요청, 결정 #n, 대화, 알 수 없음). 사람이 이 에이전트를 지켜보지 않았어도 무엇이
 * 여기까지 이끌었는지 몇 초 안에 알게 한다. 출처를 붙여 모델이 정리한 말과 기록을 바로 맞대 볼 수 있게 한다(사용자 결정, 2026-12-01).
 * 멈춘 결정 카드와 에러 카드가 같이 쓴다. 요약이 없거나 도는 중이거나 실패했으면 그 상태와 요약 버튼을 보인다.
 */
export function BackgroundBlock({ summary, agentId, ctx }: { summary: Summary | null; agentId: string; ctx: ViewContext }) {
  const { language } = useT();
  const call = useRpc(summarizeRpc);
  const request = useMutation({ mutationFn: () => call({ agentId, language }) });
  const again = (label: string) => <CtaButton label={label} disabled={request.isPending} theme={ctx.theme} onPress={() => request.mutate()} />;
  const label = <SectionLabel text={ctx.t("summary.background")} ctx={ctx} />;
  if (!summary) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        {again(ctx.t("summary.request"))}
        <Muted text={ctx.t("summary.requestHint")} ctx={ctx} />
        <ErrorLine error={request.error} ctx={ctx} />
      </View>
    );
  }
  // 서버는 요약 하나에 5분 제한을 두고 재시작 때 실패로 바꾼다. 그래도 오래 running 이면 다시 요청할 수 있게 한다.
  if (summary.status === "running" && ctx.now - Date.parse(summary.at) < STUCK_MS) return <Muted text={ctx.t("summary.running")} ctx={ctx} />;
  if (summary.status === "running") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        <Muted text={ctx.t("summary.stuck")} ctx={ctx} />
        {again(ctx.t("summary.retry"))}
      </View>
    );
  }
  if (summary.status === "failed" || !summary.result) {
    return (
      <View style={{ gap: SPACE.sm }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
          <Muted text={ctx.t("summary.failed", { message: summary.error ?? "" })} ctx={ctx} />
          {again(ctx.t("summary.retry"))}
        </View>
        <ErrorLine error={request.error} ctx={ctx} />
      </View>
    );
  }
  const lines = summary.result.background;
  const body = { color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") };
  return (
    <View style={{ gap: SPACE.sm }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        {label}
        <Muted text={formatAgo(summary.at, ctx.now, ctx.t)} ctx={ctx} />
        <View style={{ flex: 1 }} />
        {again(ctx.t("summary.refresh"))}
      </View>
      {/* 2026-12-01 전의 요약에는 출처가 붙은 줄이 없어 비어 있다. 다시 요약하면 새 모양으로 채운다. */}
      {lines.length ? (
        lines.map((line, index) => (
          <TaggedLine key={index} tag={<SourceTag label={sourceLabel(line, ctx)} tone={line.source === "unknown" ? "warning" : "muted"} ctx={ctx} />} ctx={ctx}>
            <Markdown source={line.text} style={body} ctx={ctx} />
          </TaggedLine>
        ))
      ) : (
        <Muted text={ctx.t("summary.noBackground")} ctx={ctx} />
      )}
      <ErrorLine error={request.error} ctx={ctx} />
    </View>
  );
}

import { useRpc } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { type Summary, summarizeRpc } from "../shared/model";
import { useT } from "./i18n";
import { Markdown, MarkdownLines } from "./markdown-view";
import { formatAgo } from "./time";
import { CtaButton, ErrorLine, Muted, Row, type ViewContext, SPACE, RADIUS, lineHeight } from "./ui";

const STUCK_MS = 7 * 60_000;

/**
 * 앞뒤 상황 요약. 사람이 이 에이전트를 지켜보지 않았어도 무엇이 이 질문까지 이끌었고 답에 따라 무엇이 일어나는지 알게 한다.
 * 요약은 받은 글만 정리한 것이라 원문(결정 기록, 에이전트 메시지)과 함께 보인다.
 */
export function SummaryBlock({ summary, agentId, ctx }: { summary: Summary | null; agentId: string; ctx: ViewContext }) {
  const { language } = useT();
  const call = useRpc(summarizeRpc);
  const request = useMutation({ mutationFn: () => call({ agentId, language }) });
  const again = (label: string) => (
    <CtaButton label={label} disabled={request.isPending} theme={ctx.theme} onPress={() => request.mutate()} />
  );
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
      <View style={{ gap: SPACE.sm }}>
        <Muted text={ctx.t("summary.stuck")} ctx={ctx} />
        <View style={{ flexDirection: "row" }}>{again(ctx.t("summary.retry"))}</View>
      </View>
    );
  }
  if (summary.status === "failed" || !summary.result) {
    return (
      <View style={{ gap: SPACE.sm }}>
        <Muted text={ctx.t("summary.failed", { message: summary.error ?? "" })} ctx={ctx} />
        <View style={{ flexDirection: "row" }}>{again(ctx.t("summary.retry"))}</View>
        <ErrorLine error={request.error} ctx={ctx} />
      </View>
    );
  }
  const result = summary.result;
  const body = { color: ctx.theme.colors.foreground, fontSize: ctx.fonts.body, lineHeight: lineHeight(ctx.fonts.body, "body") };
  return (
    <View
      style={{
        gap: SPACE.lg,
        padding: SPACE.lg,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: ctx.theme.colors.border,
        backgroundColor: ctx.theme.colors.surface0,
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md }}>
        <Text style={{ color: ctx.theme.colors.foregroundMuted, fontSize: ctx.fonts.meta, fontWeight: "600" }}>{ctx.t("summary.title")}</Text>
        <Muted text={formatAgo(summary.at, ctx.now, ctx.t)} ctx={ctx} />
        <View style={{ flex: 1 }} />
        {again(ctx.t("summary.refresh"))}
      </View>
      <Row label={ctx.t("summary.before")} ctx={ctx}>
        <Markdown source={result.before} style={body} ctx={ctx} />
      </Row>
      <Row label={ctx.t("summary.ask")} ctx={ctx}>
        <Markdown source={result.ask} style={{ ...body, fontWeight: "600" }} ctx={ctx} />
      </Row>
      {result.after.length ? (
        <Row label={ctx.t("summary.after")} ctx={ctx}>
          <MarkdownLines items={result.after} ctx={ctx} />
        </Row>
      ) : null}
      {result.watchOut.length ? (
        <Row label={ctx.t("summary.watchOut")} ctx={ctx}>
          <View style={{ gap: SPACE.xs }}>
            {result.watchOut.map((item, index) => (
              <Markdown key={index} source={item} lead="⚠ " style={{ ...body, color: ctx.theme.colors.statusWarning }} ctx={ctx} />
            ))}
          </View>
        </Row>
      ) : null}
      <ErrorLine error={request.error} ctx={ctx} />
    </View>
  );
}

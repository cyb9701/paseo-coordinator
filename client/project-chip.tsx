import { useWorkspace } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { BadgeSpec } from "./card-badges";
import { toWorkspaceRef } from "./refs";
import { breakSentences } from "./sentences";
import { formatAgo } from "./time";
import { Badge, ExpandableText, RADIUS, SPACE, type ViewContext, cardPadding, withAlpha } from "./ui";

/** 인박스 카드 종류. 종류마다 아이콘 모양과 색이 달라, 글자를 읽지 않고도 결정·권한·질문·에러·보고·확인을 가른다. */
export type CardKind = "decision" | "permission" | "question" | "error" | "report" | "review";

// Paseo theme 에는 상태색이 셋(성공·경고·위험)뿐이다. 권한과 질문까지 그 셋으로 칠하면 빨강 카드가 넷이 되어 다시 구분이 안 되므로,
// 두 종류만 밝고 어두운 화면 모두에서 읽히는 중간 밝기 색을 따로 쓴다.
const PERMISSION_COLOR = "#e8833a";
const QUESTION_COLOR = "#8b7cf6";

const KIND_GLYPH: Record<CardKind, string> = { decision: "◆", permission: "⌘", question: "?", error: "!", report: "✓", review: "◇" };

/** 종류 아이콘 크기. 카드 본문은 이만큼과 머리 간격만큼 들여 써서 제목과 같은 왼쪽 선에서 시작한다. */
const KIND_ICON = 26;

export function kindColor(kind: CardKind, ctx: ViewContext): string {
  switch (kind) {
    case "decision":
    case "error":
      return ctx.theme.colors.statusDanger;
    case "permission":
      return PERMISSION_COLOR;
    case "question":
      return QUESTION_COLOR;
    case "report":
      return ctx.theme.colors.statusSuccess;
    case "review":
      return ctx.theme.colors.statusWarning;
  }
}

function KindIcon({ kind, color, ctx }: { kind: CardKind; color: string; ctx: ViewContext }) {
  return (
    <View
      accessibilityLabel={ctx.t(`card.kindLabel.${kind}`)}
      style={{
        width: KIND_ICON,
        height: KIND_ICON,
        borderRadius: 7,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: withAlpha(color, 0.4, ctx.theme.colors.border),
        backgroundColor: withAlpha(color, 0.14, ctx.theme.colors.surface2),
      }}
    >
      <Text style={{ color, fontSize: 13, fontWeight: "800" }}>{KIND_GLYPH[kind]}</Text>
    </View>
  );
}

export function badgeLabel(badge: BadgeSpec, ctx: ViewContext): string {
  const count = badge.count ?? 0;
  switch (badge.key) {
    case "watchOut":
      return ctx.t("badge.watchOut", { count });
    case "assumptionCount":
      return ctx.t("badge.assumptionCount", { count });
    default:
      return ctx.t(`badge.${badge.key}`);
  }
}

export function Badges({ badges, ctx }: { badges: readonly BadgeSpec[]; ctx: ViewContext }) {
  if (!badges.length) return null;
  return (
    <>
      {badges.map((badge) => (
        <Badge key={badge.key} label={badgeLabel(badge, ctx)} tone={badge.tone} theme={ctx.theme} />
      ))}
    </>
  );
}

/** 오래 기다렸다고 볼 시간. 이보다 오래면 시간을 경고색으로 보인다. */
const LONG_WAIT_MS = 30 * 60_000;

export interface CardTopProps {
  kind: CardKind;
  /** 카드에서 가장 먼저 읽을 것: 정할 것, 질문, 허용할 명령, 확인할 결과. */
  title: string;
  workspaceId: string;
  hostId?: string;
  /** 에이전트 이름. 확인할 결정 묶음처럼 에이전트가 여럿이면 없다. */
  agentName?: string | null;
  /** 위치 줄 끝에 붙일 짧은 말(예: 결정 2건). */
  extra?: string | null;
  badges?: readonly BadgeSpec[];
  /** 기다리기 시작한 시각. */
  since: string;
  /** 종류 색을 바꿀 때(막힌 보고는 빨강). */
  color?: string;
}

/**
 * 인박스 카드 머리. 첫 줄이 정할 것이고, 위치(프로젝트 › 워크스페이스 · 에이전트)와 위험 배지는 그 아래 흐린 한 줄이다.
 * 위치를 먼저 두면 무엇을 정할지가 4~5번째 줄에서야 보여서, 카드마다 읽기 시작하는 시간이 늘었다.
 * 같은 프로젝트의 카드가 여럿일 때 가르는 것은 워크스페이스라 그 이름만 진하게 쓴다.
 */
export function CardTop({ kind, title, workspaceId, hostId, agentName, extra, badges = [], since, color, ctx }: CardTopProps & { ctx: ViewContext }) {
  const place = useWorkspace(toWorkspaceRef(hostId ?? ctx.hostId, workspaceId), (w) => ({ project: w.projectDisplayName, name: w.title ?? w.name }));
  const tint = color ?? kindColor(kind, ctx);
  const waited = ctx.now - Date.parse(since);
  const old = waited >= LONG_WAIT_MS;
  const muted = ctx.theme.colors.foregroundMuted;
  const tail = [agentName, extra].filter(Boolean).join(" · ");
  const titleText = breakSentences(title);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.lg }}>
      <KindIcon kind={kind} color={tint} ctx={ctx} />
      <View style={{ flex: 1, minWidth: 0, gap: SPACE.xs }}>
        <ExpandableText
          text={titleText}
          lines={3}
          ctx={ctx}
          style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.heading, fontWeight: "600", lineHeight: Math.round(ctx.fonts.heading * 1.4) }}
        >
          {titleText}
        </ExpandableText>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: SPACE.xs }}>
          <Text style={{ flexShrink: 1, fontSize: ctx.fonts.meta, lineHeight: Math.round(ctx.fonts.meta * 1.5), color: muted }}>
            {`${place?.project ?? ctx.t("card.noProject")} › `}
            <Text style={{ color: ctx.theme.colors.foreground, fontWeight: "600" }}>{place?.name ?? workspaceId}</Text>
            {tail ? ` · ${tail}` : ""}
          </Text>
          <Badges badges={badges} ctx={ctx} />
        </View>
      </View>
      <Text
        accessibilityLabel={ctx.t("time.waiting", { ago: formatAgo(since, ctx.now, ctx.t) })}
        style={{ color: old ? ctx.theme.colors.statusWarning : muted, fontWeight: old ? "600" : "400", fontSize: ctx.fonts.meta, lineHeight: Math.round(ctx.fonts.heading * 1.4) }}
      >
        {formatAgo(since, ctx.now, ctx.t)}
      </Text>
    </View>
  );
}

/**
 * 인박스 카드 틀. 머리 아래 본문은 넓은 화면에서 아이콘 폭만큼 들여 써서 제목과 같은 왼쪽 선에 맞춘다. 좁은 화면에서는 글이 쓸 폭이
 * 모자라 들여 쓰지 않는다. 종류 색은 아이콘이 맡아서 왼쪽 띠는 두지 않는다.
 */
export function InboxCard({ head, children, ctx }: { head: CardTopProps; children?: ReactNode; ctx: ViewContext }) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: ctx.theme.colors.border,
        borderRadius: RADIUS.lg,
        backgroundColor: ctx.theme.colors.surface1,
        padding: cardPadding(ctx.compact),
        gap: SPACE.lg,
      }}
    >
      <CardTop {...head} ctx={ctx} />
      {children ? <View style={{ gap: SPACE.lg, paddingLeft: ctx.compact ? 0 : KIND_ICON + SPACE.lg }}>{children}</View> : null}
    </View>
  );
}

/**
 * 주 동작 칸: 글을 쓰는 칸과 보내는 버튼. 넓은 화면에서는 한 줄에 두어 카드 높이를 줄이고, 좁은 화면에서는 버튼이 칸을 밀어내지 않게
 * 아래 줄로 보낸다.
 */
export function AnswerRow({ input, action, ctx }: { input: ReactNode; action: ReactNode; ctx: ViewContext }) {
  if (ctx.compact) {
    return (
      <View style={{ gap: SPACE.md }}>
        {input}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.md }}>{action}</View>
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: SPACE.md }}>
      <View style={{ flex: 1, minWidth: 0 }}>{input}</View>
      {action}
    </View>
  );
}

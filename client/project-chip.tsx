import { useWorkspace } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { BadgeSpec } from "./card-badges";
import { inlineMarkdown } from "./markdown-view";
import { toWorkspaceRef } from "./refs";
import { formatAgo } from "./time";
import { Badge, ExpandableText, RADIUS, SPACE, type ViewContext, cardPadding, lineHeight, withAlpha } from "./ui";

/**
 * 인박스 카드 종류. 종류마다 라벨과 색이 다르다. 처음에는 ◆ ⌘ ✓ 같은 기호로 갈랐는데, 기호마다 뜻을 외워야 해서 무슨 카드인지
 * 읽히지 않았다. 지금은 결정·요청·질문·에러·보고·확인·내가 할 일을 글자로 쓰고, 색은 그대로 둬서 훑을 때도 가를 수 있다(사용자 결정).
 */
export type CardKind = "decision" | "permission" | "question" | "error" | "report" | "review" | "todo";

// Paseo theme 에는 상태색이 셋(성공·경고·위험)뿐이다. 권한과 질문까지 그 셋으로 칠하면 빨강 카드가 넷이 되어 다시 구분이 안 되므로,
// 두 종류만 밝고 어두운 화면 모두에서 읽히는 중간 밝기 색을 따로 쓴다.
const PERMISSION_COLOR = "#e8833a";
const QUESTION_COLOR = "#8b7cf6";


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
    case "todo":
      return ctx.theme.colors.statusWarning;
  }
}

/** 종류 라벨. 테두리와 옅은 배경은 기호를 쓰던 때와 같고, 폭만 글자에 맞춘다. */
function KindLabel({ kind, color, ctx }: { kind: CardKind; color: string; ctx: ViewContext }) {
  return (
    <View
      style={{
        alignSelf: "flex-start",
        paddingHorizontal: SPACE.sm,
        paddingVertical: 2,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: withAlpha(color, 0.4, ctx.theme.colors.border),
        backgroundColor: withAlpha(color, 0.14, ctx.theme.colors.surface2),
      }}
    >
      <Text style={{ color, fontSize: ctx.fonts.meta, lineHeight: lineHeight(ctx.fonts.meta, "meta"), fontWeight: "700" }}>{ctx.t(`card.kindLabel.${kind}`)}</Text>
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
  /** 카드에서 가장 먼저 읽을 것: 정할 것, 질문, 허용할 명령, 할 일, 보고 제목. */
  title: string;
  workspaceId: string;
  hostId?: string;
  /** 제목 아래 배지 앞에 붙일 짧은 말(예: 결정 2건). */
  extra?: string | null;
  badges?: readonly BadgeSpec[];
  /** 기다리기 시작한 시각. */
  since: string;
  /** 종류 색을 바꿀 때(막힌 보고는 빨강). */
  color?: string;
  /**
   * 에이전트나 모델이 쓴 제목이라 `코드`, **굵게** 같은 기호를 글꼴로 바꿔 보인다. 에러 첫 줄과 권한 문구처럼 원문을 그대로 보여야 하는
   * 제목은 끈다. `__proto__` 나 `src/**` 의 기호가 강조로 읽혀 원문이 바뀐다.
   */
  markdown?: boolean;
}

/**
 * 인박스 카드 머리. 맨 윗줄은 위치(프로젝트 › 워크스페이스)와 기다린 시간이고, 그 아래 종류 라벨, 정할 것(제목), 제목 아래에
 * 덧붙임(결정 n건)과 위험 배지다. 라벨은 종류마다 폭이 달라 제목 옆에 두면 제목과 본문의 왼쪽 선이 카드마다 달라지므로 따로 한 줄에
 * 둔다(사용자 결정). 위치를 모든 카드의 같은 자리(맨 위)에 고정해 두면, 여러 워크스페이스의 카드가 섞여도 어디 일인지 눈을 옮기지 않고
 * 훑을 수 있다(사용자 결정). 같은 프로젝트의 카드가 여럿일 때 가르는 것은 워크스페이스라 그 이름만 진하게 쓴다.
 * 에이전트 이름은 쓰지 않는다. 세션 제목이 첫 프롬프트 그대로라 '/pstack:poteto-mode 웹사이트의 …' 처럼 길고, 위치 줄을 두 줄로 밀어
 * 어디 일인지 읽는 데 방해만 됐다(사용자 결정). 에이전트로 가려면 '에이전트 열기'를 누른다.
 */
export function CardTop({ kind, title, workspaceId, hostId, extra, badges = [], since, color, markdown = false, ctx }: CardTopProps & { ctx: ViewContext }) {
  const place = useWorkspace(toWorkspaceRef(hostId ?? ctx.hostId, workspaceId), (w) => ({ project: w.projectDisplayName, name: w.title ?? w.name }));
  const tint = color ?? kindColor(kind, ctx);
  const waited = ctx.now - Date.parse(since);
  const old = waited >= LONG_WAIT_MS;
  const muted = ctx.theme.colors.foregroundMuted;
  const metaLine = lineHeight(ctx.fonts.meta, "meta");
  // 제목은 문장마다 끊지 않고 이어 쓴다. 끊으면 두 문장짜리 할 일이 줄 끝이 들쭉날쭉한 두 줄이 되어 제목처럼 읽히지 않는다.
  const titleText = title.replace(/\s*\n+\s*/g, " ").trim();
  const shown = markdown ? inlineMarkdown(titleText, ctx) : { text: titleText, content: titleText };
  const titleLine = lineHeight(ctx.fonts.heading, "title");
  return (
    <View style={{ gap: SPACE.sm }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.md }}>
        <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, fontSize: ctx.fonts.meta, lineHeight: metaLine, color: muted }}>
          {`${place?.project ?? ctx.t("card.noProject")} › `}
          <Text style={{ color: ctx.theme.colors.foreground, fontWeight: "600" }}>{place?.name ?? workspaceId}</Text>
        </Text>
        <Text
          accessibilityLabel={ctx.t("time.waiting", { ago: formatAgo(since, ctx.now, ctx.t) })}
          style={{ color: old ? ctx.theme.colors.statusWarning : muted, fontWeight: old ? "600" : "400", fontSize: ctx.fonts.meta, lineHeight: metaLine, fontVariant: ["tabular-nums"] }}
        >
          {formatAgo(since, ctx.now, ctx.t)}
        </Text>
      </View>
      <KindLabel kind={kind} color={tint} ctx={ctx} />
      <View style={{ gap: SPACE.xs }}>
        <ExpandableText
          text={shown.text}
          lines={3}
          ctx={ctx}
          style={{ color: ctx.theme.colors.foreground, fontSize: ctx.fonts.heading, fontWeight: "700", lineHeight: titleLine }}
        >
          {shown.content}
        </ExpandableText>
        {extra || badges.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: SPACE.xs }}>
            {extra ? <Text style={{ fontSize: ctx.fonts.meta, lineHeight: metaLine, color: muted }}>{extra}</Text> : null}
            <Badges badges={badges} ctx={ctx} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * 인박스 카드 틀. 제목과 본문은 같은 왼쪽 선(카드 안쪽 끝)에서 시작한다. 종류 색은 종류 라벨이 맡아서 왼쪽 띠는 두지 않는다.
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
      {children ? <View style={{ gap: SPACE.lg }}>{children}</View> : null}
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

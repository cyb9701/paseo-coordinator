import { openExternalUrl } from "@getpaseo/plugin/client";
import { type ReactNode, useMemo } from "react";
import { Linking, Text, type TextStyle, View } from "react-native";
import { type Block, type Inline, type MarkdownOptions, parseInlineMarkdown, parseMarkdown, plainText, previewInline } from "./markdown";
import { CodeBox, ExpandableText, SPACE, type ViewContext, lineHeight } from "./ui";

/** 외부 주소는 Paseo 가 주는 여는 길로 연다. 데스크톱 앱에서 Linking 은 앱 창 안에 열 수 있다. 그 길이 없는 host 면 Linking 으로 연다. */
function openLink(href: string) {
  openExternalUrl(href).catch(() => Linking.openURL(href).catch(() => undefined));
}

function renderInline(nodes: readonly Inline[], ctx: ViewContext): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "break":
        return "\n";
      case "strong":
        return <Text key={index} style={{ fontWeight: "700" }}>{renderInline(node.children, ctx)}</Text>;
      case "em":
        return <Text key={index} style={{ fontStyle: "italic" }}>{renderInline(node.children, ctx)}</Text>;
      case "del":
        return <Text key={index} style={{ textDecorationLine: "line-through" }}>{renderInline(node.children, ctx)}</Text>;
      case "code":
        return (
          <Text key={index} style={{ fontFamily: "monospace", backgroundColor: ctx.theme.colors.surface2 }}>
            {node.text}
          </Text>
        );
      case "link":
        return (
          <Text key={index} accessibilityRole="link" onPress={() => openLink(node.href)} style={{ color: ctx.theme.colors.accent, textDecorationLine: "underline" }}>
            {renderInline(node.children, ctx)}
          </Text>
        );
    }
  });
}

/**
 * 표. 넓은 화면은 칸을 나란히 두고, 좁은 화면은 행마다 '머리: 값' 줄로 쌓는다. 휴대폰 카드 폭에서 칸을 나란히 두면 칸마다 몇 글자씩만
 * 들어가 세로로 길게 깨져 읽을 수 없다.
 */
function Table({ block, style, ctx }: { block: Extract<Block, { kind: "table" }>; style: TextStyle; ctx: ViewContext }) {
  const border = ctx.theme.colors.border;
  if (ctx.compact) {
    return (
      <View style={{ borderTopWidth: 1, borderColor: border }}>
        {block.rows.map((row, rowIndex) => (
          <View key={rowIndex} style={{ gap: SPACE.xxs, paddingVertical: SPACE.sm, borderBottomWidth: 1, borderColor: border }}>
            {row.map((cell, cellIndex) => (
              <Text key={cellIndex} selectable style={style}>
                {block.header[cellIndex]?.length ? <Text style={{ color: ctx.theme.colors.foregroundMuted, fontWeight: "600" }}>{renderInline(block.header[cellIndex]!, ctx)}{": "}</Text> : null}
                {renderInline(cell, ctx)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    );
  }
  const line = (cells: readonly Inline[][], header: boolean, key: number) => (
    <View key={key} style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: border, backgroundColor: header ? ctx.theme.colors.surface2 : undefined }}>
      {cells.map((cell, index) => (
        <Text key={index} selectable style={{ ...style, flex: 1, minWidth: 0, padding: SPACE.sm, fontWeight: header ? "700" : style.fontWeight, textAlign: block.align[index] ?? "left" }}>
          {renderInline(cell, ctx)}
        </Text>
      ))}
    </View>
  );
  return (
    <View style={{ borderWidth: 1, borderBottomWidth: 0, borderColor: border }}>
      {line(block.header, true, -1)}
      {block.rows.map((row, index) => line(row, false, index))}
    </View>
  );
}

function Blocks({ blocks, style, ctx }: { blocks: readonly Block[]; style: TextStyle; ctx: ViewContext }) {
  return (
    <View style={{ gap: SPACE.sm }}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "paragraph":
            return (
              <Text key={index} selectable style={style}>
                {renderInline(block.inline, ctx)}
              </Text>
            );
          case "heading": {
            const size = (style.fontSize ?? ctx.fonts.body) + (block.level <= 2 ? 1 : 0);
            return (
              <Text key={index} selectable accessibilityRole="header" style={{ ...style, fontSize: size, lineHeight: lineHeight(size, "title"), fontWeight: "700" }}>
                {renderInline(block.inline, ctx)}
              </Text>
            );
          }
          case "code":
            return <CodeBox key={index} text={block.text} ctx={ctx} />;
          case "list":
            return (
              <View key={index} style={{ gap: SPACE.xs }}>
                {block.items.map((item, itemIndex) => (
                  // 항목이 여러 줄로 넘어가도 글머리 아래로 들여 써야 항목끼리 구분된다.
                  <View key={itemIndex} style={{ flexDirection: "row", gap: SPACE.sm }}>
                    <Text style={style}>{item.checked !== null ? (item.checked ? "☑" : "☐") : block.ordered ? `${block.start + itemIndex}.` : "•"}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Blocks blocks={item.blocks} style={style} ctx={ctx} />
                    </View>
                  </View>
                ))}
              </View>
            );
          case "quote":
            return (
              <View key={index} style={{ borderLeftWidth: 2, borderColor: ctx.theme.colors.border, paddingLeft: SPACE.md }}>
                <Blocks blocks={block.blocks} style={{ ...style, color: ctx.theme.colors.foregroundMuted }} ctx={ctx} />
              </View>
            );
          case "table":
            return <Table key={index} block={block} style={style} ctx={ctx} />;
          case "rule":
            return <View key={index} style={{ height: 1, backgroundColor: ctx.theme.colors.border }} />;
        }
      })}
    </View>
  );
}

/**
 * 에이전트와 요약 모델이 쓴 글. lines 를 주면 그 줄 수까지 접는다. 접힌 동안은 블록을 기호 없이 한 Text 로 편 미리보기를 보여 준다
 * (markdown.ts 의 previewInline). 에러 원문과 명령은 이것으로 그리지 않는다. `*` 나 `_` 가 강조로 읽혀 원문이 바뀐다.
 */
export function Markdown({ source, style, ctx, lines, ...options }: { source: string; style: TextStyle; ctx: ViewContext; lines?: number } & MarkdownOptions) {
  const { sentences, lead } = options;
  const blocks = useMemo(() => parseMarkdown(source, { sentences, lead }), [source, sentences, lead]);
  const full = <Blocks blocks={blocks} style={style} ctx={ctx} />;
  if (!lines) return full;
  const preview = previewInline(blocks);
  return (
    <ExpandableText text={plainText(preview)} lines={lines} style={style} ctx={ctx} expanded={full}>
      {renderInline(preview, ctx)}
    </ExpandableText>
  );
}

/** 한 줄로 읽는 글(카드 제목). 굵은 글씨·코드·링크만 그리고, 넘치는지 어림할 글자도 함께 준다. */
export function inlineMarkdown(source: string, ctx: ViewContext): { text: string; content: ReactNode[] } {
  const inline = parseInlineMarkdown(source);
  return { text: plainText(inline), content: renderInline(inline, ctx) };
}

/** 글머리 목록. 항목마다 에이전트나 모델이 쓴 한 문단이다(요약의 '다음', 보고의 근거). */
export function MarkdownLines({ items, ctx, muted = false }: { items: readonly string[]; ctx: ViewContext; muted?: boolean }) {
  const size = muted ? ctx.fonts.meta : ctx.fonts.body;
  const style = { color: muted ? ctx.theme.colors.foregroundMuted : ctx.theme.colors.foreground, fontSize: size, lineHeight: lineHeight(size, muted ? "meta" : "body") };
  return (
    <View style={{ gap: SPACE.xs }}>
      {items.map((item, index) => (
        <View key={index} style={{ flexDirection: "row", gap: SPACE.sm }}>
          <Text style={style}>•</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Markdown source={item} style={style} ctx={ctx} />
          </View>
        </View>
      ))}
    </View>
  );
}

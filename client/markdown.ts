import { Lexer, type Token, type Tokens } from "./vendor/marked/marked";
import { breakSentences } from "./sentences";

/**
 * 에이전트와 요약 모델이 쓴 글을 화면에 그릴 모양. 모델은 목록, 표, 코드, 굵은 글씨를 Markdown 으로 쓴다. 글자 그대로 보이면 `**`, `|`,
 * 백틱이 문장 사이에 섞여 읽기 어렵고, 표는 줄이 무너진다. marked 의 토큰을 이 모양으로 바꾸고, markdown-view.tsx 는 이것을 그리기만 한다.
 * 토큰을 바로 그리지 않는 이유는 접힌 미리보기(previewInline)와 시험이 같은 모양을 쓰게 하기 위해서다.
 */
export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong" | "em" | "del"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "break" };

export type Align = "left" | "center" | "right" | null;

/** checked 는 할 일 목록(`- [ ]`)일 때만 true·false 이고, 보통 항목은 null 이다. */
export interface ListItem {
  checked: boolean | null;
  blocks: Block[];
}

export type Block =
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "heading"; level: number; inline: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "table"; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { kind: "rule" };

/** breaks: 문단 안의 줄바꿈을 그대로 줄바꿈으로 본다. 에이전트는 한 줄씩 끊어 쓰고 그렇게 보이기를 기대한다. */
const LEXER_OPTIONS = { gfm: true, breaks: true } as const;

export interface MarkdownOptions {
  /**
   * 문단과 목록 항목의 문장마다 줄을 바꾼다(breakSentences). 결정·요약처럼 모델이 한 문단으로 몰아 쓴 글에 쓴다. 에이전트가 직접 문단을
   * 나눠 쓴 긴 답(질문하기의 답)은 끈다. 코드, 표, 제목에는 어느 쪽이든 쓰지 않는다. 줄을 바꾸면 코드가 바뀌고 표 칸이 무너진다.
   */
  sentences?: boolean;
  /** 첫 문단 앞에 붙일 글(`⚠ `, `A. `). 원문에 붙여 넘기면 `- 목록`으로 시작하는 글의 목록이 깨져서 따로 받는다. */
  lead?: string;
}

const isWebLink = (href: string) => /^https?:\/\//i.test(href);

function inlineOf(tokens: readonly Token[]): Inline[] {
  return tokens.flatMap((token): Inline[] => {
    switch (token.type) {
      case "text": {
        // 목록 항목 안의 text 토큰은 안쪽 토큰을 따로 갖는다.
        const nested = (token as Tokens.Text).tokens;
        return nested?.length ? inlineOf(nested) : [{ kind: "text", text: (token as Tokens.Text).text }];
      }
      case "escape":
        return [{ kind: "text", text: (token as Tokens.Escape).text }];
      case "strong":
      case "em":
      case "del":
        return [{ kind: token.type, children: inlineOf((token as Tokens.Strong).tokens) }];
      case "codespan":
        return [{ kind: "code", text: (token as Tokens.Codespan).text }];
      case "link": {
        const link = token as Tokens.Link;
        // 웹 주소만 연다. 상대 경로나 file: 은 눌러도 갈 곳이 없어 글자만 남긴다.
        return isWebLink(link.href) ? [{ kind: "link", href: link.href, children: inlineOf(link.tokens) }] : inlineOf(link.tokens);
      }
      case "image":
        return [{ kind: "text", text: (token as Tokens.Image).text }];
      case "br":
        return [{ kind: "break" }];
      case "html":
        // 에이전트는 `<View>` 처럼 태그 이름을 백틱 없이 쓰기도 한다. 태그로 보고 지우면 문장이 비므로 <br> 만 줄바꿈으로 바꾸고 나머지는 그대로 둔다.
        return /^<br\s*\/?>$/i.test(token.raw.trim()) ? [{ kind: "break" }] : [{ kind: "text", text: token.raw }];
      case "checkbox":
        return [];
      default:
        return [{ kind: "text", text: token.raw }];
    }
  });
}

/** 문단 글. 문장마다 줄을 바꿀 때는 원문을 나눈 뒤 다시 읽는다. 토큰으로 나누면 `끝. **다음**` 처럼 문장 경계가 토큰 사이에 걸린 곳을 놓친다. */
function prose(token: Tokens.Paragraph | Tokens.Text, sentences: boolean): Inline[] {
  if (sentences) return inlineOf(Lexer.lexInline(breakSentences(token.text), LEXER_OPTIONS));
  return token.tokens ? inlineOf(token.tokens) : [{ kind: "text", text: token.text }];
}

function blocksOf(tokens: readonly Token[], sentences: boolean): Block[] {
  return tokens.flatMap((token): Block[] => {
    switch (token.type) {
      case "paragraph":
      case "text":
        return [{ kind: "paragraph", inline: prose(token as Tokens.Paragraph, sentences) }];
      case "heading":
        return [{ kind: "heading", level: (token as Tokens.Heading).depth, inline: inlineOf((token as Tokens.Heading).tokens) }];
      case "code":
        return [{ kind: "code", text: (token as Tokens.Code).text }];
      case "list": {
        const list = token as Tokens.List;
        return [
          {
            kind: "list",
            ordered: list.ordered,
            start: typeof list.start === "number" ? list.start : 1,
            items: list.items.map((item) => ({ checked: item.task ? Boolean(item.checked) : null, blocks: blocksOf(item.tokens, sentences) })),
          },
        ];
      }
      case "blockquote":
        return [{ kind: "quote", blocks: blocksOf((token as Tokens.Blockquote).tokens, sentences) }];
      case "table": {
        const table = token as Tokens.Table;
        return [
          {
            kind: "table",
            align: table.align.map((value) => value ?? null),
            header: table.header.map((cell) => inlineOf(cell.tokens)),
            rows: table.rows.map((row) => row.map((cell) => inlineOf(cell.tokens))),
          },
        ];
      }
      case "hr":
        return [{ kind: "rule" }];
      case "space":
      case "def":
      case "checkbox":
        return [];
      case "html":
        return [{ kind: "paragraph", inline: [{ kind: "text", text: token.raw.trim() }] }];
      default:
        return token.raw.trim() ? [{ kind: "paragraph", inline: [{ kind: "text", text: token.raw.trim() }] }] : [];
    }
  });
}

function withLead(blocks: Block[], lead: string): Block[] {
  const [first, ...rest] = blocks;
  if (first?.kind === "paragraph") return [{ ...first, inline: [{ kind: "text", text: lead }, ...first.inline] }, ...rest];
  return [{ kind: "paragraph", inline: [{ kind: "text", text: lead.trimEnd() }] }, ...blocks];
}

export function parseMarkdown(source: string, options: MarkdownOptions = {}): Block[] {
  const blocks = blocksOf(Lexer.lex(source, LEXER_OPTIONS), options.sentences ?? true);
  return options.lead ? withLead(blocks, options.lead) : blocks;
}

/** 카드 제목처럼 한 줄로 읽는 글. 목록이나 표로 읽지 않고 굵은 글씨, 코드, 링크만 가린다. */
export function parseInlineMarkdown(source: string): Inline[] {
  return inlineOf(Lexer.lexInline(source, LEXER_OPTIONS));
}

const bold = (inline: Inline[]): Inline => ({ kind: "strong", children: inline });
const text = (value: string): Inline => ({ kind: "text", text: value });

/** 블록 하나를 미리보기 줄로. 표는 칸을 ` · ` 로 잇고, 목록은 글머리를 글자로 붙인다. 구분선은 줄이 아니라 뺀다. */
function previewLines(block: Block): Inline[][] {
  switch (block.kind) {
    case "paragraph":
      return [block.inline];
    case "heading":
      return [[bold(block.inline)]];
    case "code":
      return block.text.split("\n").map((line) => [{ kind: "code", text: line }]);
    case "list":
      return block.items.flatMap((item, index) => {
        const marker = item.checked !== null ? (item.checked ? "☑ " : "☐ ") : block.ordered ? `${block.start + index}. ` : "• ";
        const [first = [], ...rest] = item.blocks.flatMap(previewLines);
        return [[text(marker), ...first], ...rest];
      });
    case "quote":
      return block.blocks.flatMap(previewLines);
    case "table": {
      const row = (cells: Inline[][]) => cells.flatMap((cell, index) => (index ? [text(" · "), ...cell] : cell));
      return [[bold(row(block.header))], ...block.rows.map(row)];
    }
    case "rule":
      return [];
  }
}

/**
 * 접힌 카드에 보일 한 덩어리 글. 접힌 글은 Text 하나에 줄 수를 걸어 자른다(numberOfLines). View 로 쌓은 목록·표·코드 상자에는 줄 수를
 * 걸 수 없어서, 블록을 줄로 펴서 기호 없이 잇는다. 굵은 글씨와 코드 글꼴은 그대로 남는다.
 */
export function previewInline(blocks: readonly Block[]): Inline[] {
  return blocks.flatMap(previewLines).flatMap((line, index) => (index ? [{ kind: "break" as const }, ...line] : line));
}

/** 그린 글의 글자만. 접힌 글이 넘치는지 어림하고 시험이 화면에 보일 글을 확인하는 데 쓴다. */
export function plainText(inline: readonly Inline[]): string {
  return inline
    .map((node) => {
      switch (node.kind) {
        case "text":
        case "code":
          return node.text;
        case "break":
          return "\n";
        default:
          return plainText(node.children);
      }
    })
    .join("");
}

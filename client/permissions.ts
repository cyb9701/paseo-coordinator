import type { usePaseo } from "@getpaseo/plugin/client";
import type { T } from "./i18n";

// SDK 가 권한 요청 타입을 따로 내보내지 않아서, 플러그인이 받는 Paseo API 의 타입에서 끌어온다.
// 이렇게 하면 SDK 버전이 바뀌어도 타입이 그 버전의 실제 모양을 따른다.
type PaseoApi = ReturnType<typeof usePaseo>;
export type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
export type PermissionRequest = NonNullable<AgentHandle["pendingPermissions"]>[number];
export type PermissionResponse = Parameters<AgentHandle["respondToPermission"]>[0]["response"];
export type PermissionAction = NonNullable<PermissionRequest["actions"]>[number];

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionItem {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect: boolean;
  allowOther: boolean;
}

/** 카드 맨 위 '결정할 것' 한 문장. 무엇에 답해야 하는지 바로 보이게 한다. */
export function decisionPrompt(request: PermissionRequest, t: T): string {
  switch (request.kind) {
    case "tool":
      return t("prompts.tool", { name: request.title ?? request.name });
    case "plan":
      return t("prompts.plan");
    case "question":
      return t("prompts.question");
    case "mode":
      return request.title ?? t("prompts.mode");
    default:
      return request.title ?? t("prompts.other", { name: request.name });
  }
}

/** 도구 권한 요청에서 사람이 판단해야 할 원문. 셸 명령이면 명령 그대로, 아니면 입력값을 줄 단위로. */
export function toolFacts(request: PermissionRequest): { command: string | null; inputs: [string, string][] } {
  const detail = request.detail as { type?: string; command?: string } | undefined;
  const input = (request.input ?? {}) as Record<string, unknown>;
  const command =
    detail?.type === "shell" && typeof detail.command === "string"
      ? detail.command
      : typeof input.command === "string"
        ? input.command
        : null;
  const inputs = Object.entries(input)
    .filter(([key]) => key !== "command" && key !== "description")
    .map(([key, value]): [string, string] => [key, typeof value === "string" ? value : JSON.stringify(value)]);
  return { command, inputs };
}

/**
 * 지우거나 되돌릴 수 없게 덮어쓰는 셸 명령인지. 권한 카드에 '삭제 명령' 배지를 달아, 명령을 읽지 않고 허용하는 일을 막는다.
 * 사람이 한 번 더 읽게 하는 표시일 뿐 막지는 않으므로, 놓치는 것보다 지나치게 잡는 쪽을 택한다(rm 은 옵션 없이도 잡는다).
 * 명령은 ; && || | 줄바꿈 $( ` 로 나누고, 각 조각 앞의 환경 변수와 sudo·env·xargs·command·exec·time·nohup 은 건너뛰고 본다.
 */
export function isDestructiveCommand(command: string): boolean {
  const pieces = command.split(/;|&&|\|\||\||\n|\$\(|`/);
  return pieces.some((piece) => {
    const words = piece.trim().split(/\s+/).filter(Boolean);
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || WRAPPERS.has(words[0]!) || words[0]!.startsWith("-"))) words.shift();
    const [head = "", ...rest] = words;
    const name = head.replace(/^.*\//, "");
    const args = rest.join(" ");
    if (DELETERS.has(name)) return true;
    if (name === "git") {
      return (
        /^reset\b.*--hard\b/.test(args) ||
        /^clean\b.*\s-[a-zA-Z]*f/.test(args) ||
        /^push\b.*(\s--force\b|\s--force-with-lease\b|\s-f\b|\s\+)/.test(args) ||
        /^branch\b.*\s-D\b/.test(args) ||
        /^(checkout|restore)\b.*\s(--\s+)?\.$/.test(args) ||
        /^stash\s+(drop|clear)\b/.test(args)
      );
    }
    if (name === "find") return /\s-delete\b/.test(` ${args}`);
    if (name === "docker" || name === "podman") return /^(rm|rmi|volume\s+rm|system\s+prune|image\s+prune|volume\s+prune)\b/.test(args);
    if (name === "kubectl") return /^delete\b/.test(args);
    return false;
  }) || DESTRUCTIVE_SQL.test(command);
}

/** 앞에 붙어 실제 명령을 감싸는 단어. 이것을 건너뛰어야 sudo rm 의 rm 이 보인다. */
const WRAPPERS = new Set(["sudo", "env", "xargs", "command", "exec", "time", "nohup", "doas"]);
const DELETERS = new Set(["rm", "rmdir", "shred", "unlink", "mkfs", "dd", "truncate"]);
// psql -c "DROP TABLE ..." 처럼 다른 명령의 인자로 들어간 SQL 도 잡는다. DELETE 는 WHERE 가 없을 때만 잡는다.
const DESTRUCTIVE_SQL = /\b(drop\s+(table|database|schema|index|view)|truncate\s+table)\b|\bdelete\s+from\s+[\w."]+\s*(;|"|'|$)/i;

export function planText(request: PermissionRequest): string | null {
  const metadata = (request.metadata ?? {}) as Record<string, unknown>;
  const input = (request.input ?? {}) as Record<string, unknown>;
  if (typeof metadata.planText === "string") return metadata.planText;
  if (typeof input.plan === "string") return input.plan;
  return null;
}

export function questionItems(request: PermissionRequest): QuestionItem[] {
  const input = (request.input ?? {}) as { questions?: unknown };
  if (!Array.isArray(input.questions)) return [];
  return input.questions.flatMap((raw): QuestionItem[] => {
    const q = raw as Record<string, unknown>;
    if (typeof q.question !== "string") return [];
    const options = Array.isArray(q.options)
      ? q.options.flatMap((o): QuestionOption[] => {
          const option = o as Record<string, unknown>;
          return typeof option.label === "string"
            ? [{ label: option.label, description: typeof option.description === "string" ? option.description : undefined }]
            : [];
        })
      : [];
    return [
      {
        question: q.question,
        header: typeof q.header === "string" ? q.header : undefined,
        options,
        multiSelect: q.multiSelect === true,
        allowOther: q.allowOther !== false,
      },
    ];
  });
}

/**
 * 질문 답변. Paseo 0.17.4 에서 실행으로 확인한 형식이다.
 * answers 의 키는 질문 원문, 값은 고른 선택지 label 이다. 여러 개를 고르면 ", " 로 잇고, 직접 쓴 답은 끝에 붙인다.
 * 요청의 입력(questions)도 함께 돌려준다. Paseo 앱도 { ...request.input, answers } 로 보낸다. 서버는 질문의 header 에 적힌 결정
 * 번호(#12)로 이 답이 어느 결정의 답인지 가리는데, answers 만 보내면 header 를 볼 수 없다(answerFromQuestion).
 */
export function questionResponse(
  items: QuestionItem[],
  selected: Record<string, string[]>,
  typed: Record<string, string>,
  input: unknown = {},
): PermissionResponse {
  const answers: Record<string, string> = {};
  for (const item of items) {
    const parts = [...(selected[item.question] ?? [])];
    const other = typed[item.question]?.trim();
    if (other) parts.push(other);
    answers[item.question] = parts.join(", ");
  }
  const asked = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  return { behavior: "allow", updatedInput: { ...asked, answers } };
}

export function isQuestionAnswered(item: QuestionItem, selected: Record<string, string[]>, typed: Record<string, string>) {
  return (selected[item.question]?.length ?? 0) > 0 || Boolean(typed[item.question]?.trim());
}

/**
 * 요청이 직접 내놓은 동작(계획 승인의 implement/reject 등). 없으면 허용/거절 기본 동작을 쓴다.
 * 기본 동작의 label 은 화면에서 번역하므로 여기서는 비워 둔다.
 */
export function requestActions(request: PermissionRequest): PermissionAction[] {
  if (request.actions && request.actions.length > 0) return request.actions;
  return [
    { id: "allow", label: "", behavior: "allow", variant: "primary" },
    { id: "deny", label: "", behavior: "deny", variant: "secondary" },
  ];
}

// 에이전트에게 전달되는 문장은 화면 언어와 관계없이 영어로 둔다. 모델이 가장 안정적으로 읽는다.
export const DENIED_BY_USER = "The user denied this request.";
export const QUESTION_SKIPPED = "The user skipped this question without answering.";

export function actionResponse(request: PermissionRequest, action: PermissionAction): PermissionResponse {
  const explicit = Boolean(request.actions && request.actions.length > 0);
  if (action.behavior === "allow") {
    return explicit ? { behavior: "allow", selectedActionId: action.id } : { behavior: "allow" };
  }
  return {
    behavior: "deny",
    ...(explicit ? { selectedActionId: action.id } : {}),
    message: DENIED_BY_USER,
  };
}

/** 직접 지시: 요청을 거절하면서 사람이 쓴 지시를 에이전트에게 그대로 전한다. */
export function instructionResponse(request: PermissionRequest, text: string): PermissionResponse {
  const deny = requestActions(request).find((action) => action.behavior === "deny");
  const explicit = Boolean(request.actions && request.actions.length > 0);
  return {
    behavior: "deny",
    ...(explicit && deny ? { selectedActionId: deny.id } : {}),
    message: text.trim(),
  };
}

import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { imagesSchema } from "./images";

/**
 * 에이전트가 record_decision 으로 남기는 결정의 종류.
 * scope·data·api·ux 는 사람이 정한다(멈춤). dependency·approach 는 기록하고 진행해서 나중에 확인한다.
 */
export const DECISION_KINDS = ["scope", "data", "api", "ux", "dependency", "approach"] as const;
export const STOP_KINDS: readonly (typeof DECISION_KINDS)[number][] = ["scope", "data", "api", "ux"];
export const REVERSIBILITY = ["easy", "costly", "irreversible"] as const;

/**
 * 길이 상한. 결정은 상태 파일에 남고 요약 프롬프트에 그대로 들어간다. 사람이 카드에서 읽을 분량을 넘으면 도구가 거절해
 * 에이전트가 줄여 쓰게 한다.
 */
const text = (max: number) => z.string().trim().min(1).max(max);

export const evidenceSchema = z.object({
  /** verified 는 에이전트가 직접 확인한 것(파일:줄, 명령과 출력, 문서), assumption 은 확인하지 않고 믿는 것. */
  basis: z.enum(["verified", "assumption"]),
  text: text(1000),
});

export const decisionInputSchema = z.object({
  /** 한 줄 제목. 사람이 여러 결정을 한 줄씩 훑어볼 수 있어야 해서 따로 받는다. 자세한 내용은 decision 에 쓴다. */
  title: text(100),
  decision: text(1500),
  kind: z.enum(DECISION_KINDS),
  why: text(1500),
  alternatives: z.array(z.object({ option: text(500), whyNot: text(800) })).max(6).default([]),
  evidence: z.array(evidenceSchema).min(1).max(10),
  /** 가정이 틀리면 이 선택도 바뀌는지. 가정이 하나 있어도 선택과 상관없으면 false 다. */
  restsOnAssumption: z.boolean(),
  reversible: z.enum(REVERSIBILITY),
  files: z.array(text(500)).max(60).default([]),
});
export type DecisionInput = z.output<typeof decisionInputSchema>;

/**
 * waiting: 멈춘 결정. 사람의 답을 기다린다.
 * answered: 사람이 답해서 에이전트에게 보냈다(또는 보낼 차례다).
 * unreviewed: 기록하고 진행한 결정. 사람이 아직 확인하지 않았다.
 * approved: 사람이 확인했다(그대로 둔다).
 * revert: 사람이 되돌리라고 했다. 그 결정으로 바뀐 것을 원래대로 돌린다.
 * undo: 사람이 바꿔서 다시 하라고 했다. 사람이 쓴 방식으로 다시 한다.
 * dropped: 답하기 전에 에이전트나 워크스페이스가 archive 됐다. 받을 곳이 없어 내린다.
 */
export const DECISION_STATUSES = ["waiting", "answered", "unreviewed", "approved", "revert", "undo", "dropped"] as const;
/** 사람이 확인할 수 있는 상태. 멈춘 결정은 답으로 처리하고, 이미 확인한 결정은 다시 바꿀 수 있다. */
export const REVIEWABLE_STATUSES: readonly (typeof DECISION_STATUSES)[number][] = ["unreviewed", "approved", "revert", "undo"];

export const decisionSchema = decisionInputSchema.extend({
  /** 제목을 받기 전에 기록된 결정에는 없다. 화면은 decisionTitle 로 결정 문장의 앞부분을 대신 쓴다. */
  title: z.string().default(""),
  id: z.string(),
  number: z.number().int(),
  agentId: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  at: z.string(),
  stop: z.boolean(),
  status: z.enum(DECISION_STATUSES),
  /** 사람이 쓴 답이나 되돌리기 지시. 함께 보낸 사진은 장 수만 남긴다. 사진은 보낸 뒤 버린다(outbox). */
  reply: z.object({ text: z.string(), at: z.string(), imageCount: z.number().int().min(0).default(0) }).nullable().default(null),
  /** 도구 호출 id. 플러그인 재시작으로 실패한 호출을 턴 끝에 다시 기록할 때 두 번 기록하지 않게 한다. */
  callId: z.string().nullable().default(null),
  /**
   * 에이전트가 멈춘 결정을 사람에게 넘긴 때: 이 결정 뒤에 턴이 끝났거나 질문 창이 떴다. 에이전트는 stop 을 받은 뒤 다른 결정을 더 기록하고
   * 마지막에 한 번에 묻는다. 그 전에 카드를 펼치면 보는 도중에 결정이 늘고 대안이 질문 창으로 바뀐다. 그래서 이 값이 없으면 카드를
   * '기록 중'으로 접는다. 이 값이 생기기 전에 기록된 결정과 넘기기 전에 플러그인이 멈춘 결정에는 없어서, 화면은 에이전트가 일하지 않으면
   * 이 값 없이도 펼친다(handedOver).
   */
  shownAt: z.string().nullable().default(null),
});
export type Decision = z.output<typeof decisionSchema>;

/**
 * 워크스페이스 추가 요청.
 * queued: 사람이 쓴 요청. 그 워크스페이스의 에이전트가 쉬면 순서대로 받는다. 받기 전에는 취소할 수 있다.
 * sent: 에이전트에게 보냈다.
 * suggested: 에이전트가 add_followup 으로 남긴 범위 밖의 일. 사람이 보내기를 누르면 queued 가 된다.
 * dismissed: 사람이 취소하거나 버렸다.
 */
export const REQUEST_STATUSES = ["queued", "sent", "suggested", "dismissed"] as const;

export const requestSchema = z.object({
  id: z.string(),
  text: z.string(),
  projectId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  /** 받을 에이전트(사람의 요청) 또는 남긴 에이전트(제안). */
  agentId: z.string().nullable(),
  source: z.enum(["agent", "human"]),
  status: z.enum(REQUEST_STATUSES),
  at: z.string(),
  sentAt: z.string().nullable().default(null),
  callId: z.string().nullable().default(null),
  /** 사람이 요청에 붙인 사진 수. 사진은 outbox 에서 보낼 때까지만 있고, 기록에는 장 수만 남긴다. */
  imageCount: z.number().int().min(0).default(0),
});
export type WorkRequest = z.output<typeof requestSchema>;

/** 멈춘 결정 카드의 '질문하기'. 결정하기 전에 에이전트에게 묻고, 에이전트의 다음 응답을 답으로 붙인다. */
export const askSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  text: z.string(),
  at: z.string(),
  answer: z.string().nullable().default(null),
  answeredAt: z.string().nullable().default(null),
  /** 물음에 붙인 사진 수. 사진 자체는 남기지 않는다. */
  imageCount: z.number().int().min(0).default(0),
});
export type Ask = z.output<typeof askSchema>;

/**
 * 에이전트가 띄운 질문 창(권한 요청 kind "question")과 그 결과. 질문 창의 답은 사람 메시지가 아니라 도구 결과로 남고, 그 모양은
 * provider 마다 다르다(Claude 는 결과 글, Codex 는 plain_text 등). timeline 을 provider 별로 읽으면 provider 가 바뀔 때마다 놓치므로,
 * Paseo 가 모든 provider 에 같은 모양으로 주는 권한 hook 에서 직접 남긴다. 판정·요약이 읽는 대화에 이 답을 끼워 넣는다.
 * 빼면 "답해 주세요" 다음에 사람이 답한 사실이 대화에서 사라져, 이미 답한 질문이 다시 카드가 된다(pika-universe, impl-check 2e).
 * outcome: answered(답함), declined(거절·건너뜀. message 는 거절하며 보낸 글로, 코디네이터의 '질문하기'면 그 질문이다), null(아직 열림).
 */
export const questionWindowSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  questions: z.array(z.string()).default([]),
  askedAt: z.string(),
  outcome: z.enum(["answered", "declined"]).nullable().default(null),
  /** answered 면 질문마다 "질문: 답" 한 줄, declined 면 거절하며 보낸 글. */
  text: z.string().nullable().default(null),
  resolvedAt: z.string().nullable().default(null),
});
export type QuestionWindow = z.output<typeof questionWindowSchema>;

/**
 * 배경 한 줄의 출처. request 는 사람의 메시지(질문 창에서 고른 답 포함), decision 은 기록된 결정(번호는 decision 칸),
 * conversation 은 에이전트의 말과 에러, unknown 은 사람이 알아야 하는데 자료에 없는 것이다. 요약 모델이 짐작으로 채우지 않고
 * '알 수 없음'이라고 쓰게 하고, 화면은 출처를 줄 앞에 작은 태그로 보인다(사용자 결정, 2026-12-01).
 */
export const BACKGROUND_SOURCES = ["request", "decision", "conversation", "unknown"] as const;

export const backgroundLineSchema = z.object({
  text: z.string(),
  source: z.enum(BACKGROUND_SOURCES),
  /** source 가 decision 일 때 그 결정의 번호. 모델이 빠뜨려도 요약 전체를 버리지 않게 비워 둘 수 있다. */
  decision: z.number().int().nullable().default(null),
});
export type BackgroundLine = z.output<typeof backgroundLineSchema>;

/**
 * 요약 모델이 쓰는 것은 카드 제목(ask)과 배경 두세 줄뿐이다(사용자 결정, 2026-12-01). 예전의 before(긴 앞 상황 문단), after(선택지마다
 * 뒤에 일어날 일), watchOut(주의)은 없앴다. 선택지의 결과는 모델이 지어 쓰면 안 되고, 주의할 것은 결정 기록과 git·PR 상태에서
 * 모델 없이 만든다(client/stopped-brief.ts). 상태 파일에 남은 예전 요약은 그 칸이 버려지고 background 가 빈 채로 읽힌다.
 */
export const summaryResultSchema = z.object({
  /** 출처가 붙은 배경 두세 줄: 무엇을 요청받았고, 에이전트가 무엇을 했고, 어떤 앞선 결정이 관련되는지. */
  background: z.array(backgroundLineSchema).default([]),
  /** 지금 사람이 정하거나 확인할 것. 카드 제목으로 쓰는 한 문장. */
  ask: z.string(),
});

export const summarySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  workspaceId: z.string(),
  trigger: z.enum(["decision", "error", "manual"]),
  decisionIds: z.array(z.string()).default([]),
  status: z.enum(["running", "done", "failed"]),
  at: z.string(),
  result: summaryResultSchema.nullable().default(null),
  error: z.string().nullable().default(null),
});
export type Summary = z.output<typeof summarySchema>;

/**
 * 코디네이터(턴마다, 또는 '세션 점검'에서 도는 일회용 실행, server/judge.ts)가 세션 대화를 읽고 남긴 판정. 세션마다 하나다.
 * question: 사람이 정하거나 답할 일이 있다. 한 문장 질문과 바로 보낼 수 있는 추천 답장(또는 부족한 정보)을 쓴다.
 * idle: 사람이 할 일이 없다. 일을 마쳤다고만 하는 세션도 여기다. 화면에는 보이지 않지만 남겨서, 코디네이터 대화 세션이 왜 카드가 없는지
 * 기록으로 답할 수 있게 한다(read_records).
 * evidenceId 는 판정할 때 읽은 대화의 지문이다. 대화가 바뀐 뒤에 쓴 판정은 받지 않는다.
 * '확인할 결과'(review) 판정은 없앴다(사용자 결정, 2026-12-01). 일을 마쳤다는 세션마다 카드가 생겨 '확인 필요'가 넘쳤고, 사람이 되돌리거나
 * 방향을 바꿀 일은 에이전트가 스스로 정한 결정과 대화와 어긋나는 보고뿐이다.
 */
export const JUDGMENT_KINDS = ["question", "idle"] as const;

export const judgmentInputSchema = z.object({
  kind: z.enum(JUDGMENT_KINDS),
  /** 사람이 정할 것 한 문장. question 에만. */
  question: text(400).nullable().default(null),
  /** 고쳐서 바로 보낼 수 있는 완성된 답장. 근거가 있을 때만. */
  recommendation: text(2000).nullable().default(null),
  /** 추천 답장의 근거. 짧게. */
  reason: text(800).nullable().default(null),
  /** 추천할 근거가 부족하면 사람이 채워야 할 정보. */
  needsInput: text(600).nullable().default(null),
  /** 고를 수 있는 짧은 선택지. 사람이 누르면 답장 칸에 들어간다. */
  options: z.array(text(200)).max(4).default([]),
});

export const judgmentSchema = judgmentInputSchema.extend({
  agentId: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  evidenceId: z.string(),
  at: z.string(),
});
export type Judgment = z.output<typeof judgmentSchema>;

/**
 * 상태 파일의 판정 목록. 2026-12-01 전에 저장된 review 판정은 읽을 때 버린다. 그대로 읽으면 kind 가 맞지 않아 state.json 전체를 읽지 못하고,
 * 상태 파일이 옆으로 밀려나 결정과 할 일을 모두 잃은 채 빈 상태로 시작한다. 예전 판정에 남은 check 칸은 스키마가 버린다.
 */
const storedJudgments = z.preprocess(
  (value) => (Array.isArray(value) ? value.filter((item) => (item as { kind?: unknown } | null)?.kind !== "review") : value),
  z.array(judgmentSchema),
);

/**
 * 코디네이터가 알아보고 서버가 대신 답하는 사실. 닫힌 목록이다(사용자 결정, 2026-12-01). 여기 없는 것을 묻는 질문은 모두 사람의 질문 카드가 된다.
 * - branch: 워크스페이스의 지금 브랜치(Paseo git 정보)
 * - pullRequest: 워크스페이스의 PR. 번호, 상태, 머지, draft, 체크와 실패한 체크 이름, 리뷰 결정(Paseo GitHub 정보)
 * - changedFiles: 워크스페이스가 기준 브랜치에 비해 바꾼 파일(git diff)
 * - fileChangedBy: 지켜보는 프로젝트에서 그 경로의 파일을 바꾼 워크스페이스(워크스페이스마다 git diff)
 * 코디네이터는 종류와 대상만 고른다. 값과 보낼 글은 서버가 읽어 정해진 틀로 쓴다(server/facts.ts). 모델이 값을 쓰지 않으므로 틀린 값이 가지 않는다.
 */
export const FACT_KINDS = ["branch", "pullRequest", "changedFiles", "fileChangedBy"] as const;
export type FactKind = (typeof FACT_KINDS)[number];

/**
 * 사실을 물은 파일 경로. 모델이 에이전트의 질문에서 옮겨 적는 값이고, 맞는 파일이 없으면 대답 글에 그대로 들어간다. 그 자리에 다른 말을
 * 끼우지 못하게 공백 없는 한 덩어리만 받는다. 워크스페이스 밖을 가리키는 절대 경로, 홈(~), '..' 도 받지 않는다. 받지 않으면 질문 카드가 된다.
 */
const factPath = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((path) => !/\s/.test(path) && !path.startsWith("/") && !path.startsWith("~") && !path.split("/").includes(".."), "A relative path without spaces");

const workspaceFact = <K extends FactKind>(kind: K) => z.object({ kind: z.literal(kind), workspaceId: z.string().min(1) });

/**
 * 사실의 종류와 대상. 코디네이터의 출력과 상태 파일의 기록이 같은 모양을 쓴다. 코디네이터에 주는 JSON schema 가 anyOf 로 나가도록
 * discriminatedUnion(oneOf 로 나간다) 대신 union 으로 둔다. anyOf 를 받는 provider 가 더 많다.
 */
export const factTargetSchema = z.union([
  workspaceFact("branch"),
  workspaceFact("pullRequest"),
  workspaceFact("changedFiles"),
  z.object({ kind: z.literal("fileChangedBy"), path: factPath }),
]);
export type FactTarget = z.output<typeof factTargetSchema>;

/**
 * 에이전트의 사실 질문에 서버가 대신 답한 기록. 사람이 인박스의 '대신 답한 사실'에서 무엇이 오갔는지 본다. 사람이 할 일이 아니어서 배지와
 * 탭 숫자에는 세지 않는다. text 는 에이전트에게 보낸 글 그대로다. workspaceId 는 물은 에이전트의 워크스페이스다.
 */
export const factAnswerSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  workspaceId: z.string(),
  target: factTargetSchema,
  text: z.string(),
  at: z.string(),
});
export type FactAnswer = z.output<typeof factAnswerSchema>;

/**
 * 상태 파일의 사실 대답. 읽지 못하는 기록은 버린다. 2026-12-01 전에 코디네이터가 answer_fact 로 남긴 기록(answer, cycleId)에는 종류와 대상이
 * 없다. 그대로 읽으면 state.json 전체를 읽지 못해 결정과 할 일을 모두 잃고 빈 상태로 시작한다. answer_fact 는 한 번도 쓰이지 않아 그날 상태
 * 파일에는 그런 기록이 없었다.
 */
const storedFacts = z.preprocess(
  (value) => (Array.isArray(value) ? value.filter((item) => factAnswerSchema.safeParse(item).success) : value),
  z.array(factAnswerSchema),
);

/**
 * 에이전트가 report_work 로 남긴 작업 보고. 일을 마쳤거나 더 갈 수 없을 때 한 번 쓴다.
 * blocked: 에이전트가 사람 없이 더 갈 수 없다. 사람이 닫을 때까지 '내 결정 필요'에 카드로 남는다. 코디네이터는 검토하지 않는다.
 * done: 카드를 만들지 않는다. 보고를 남긴 턴이 끝나면 코디네이터가 그 턴의 대화와 대조해 verified(대화가 보고를 뒷받침함, 닫음) 또는
 * needsPerson(보고가 대화와 어긋남, 에이전트가 잘못된 길에 있을 수 있음)으로 검토하고, needsPerson 이면 '확인 필요'에 오른다.
 * 예전에는 사람이 다이제스트를 누를 때만 검토해서 79건 중 2건만 검토됐다(사용자 결정, 2026-12-01: 턴마다 검토).
 * 예전에는 모든 보고가 닫을 때까지 '확인 필요' 카드였는데, 일을 마칠 때마다 쌓여(76건) 사람이 정말 봐야 할 것이 묻혔다(사용자 결정, 2026-12-01).
 */
export const REPORT_STATUSES = ["done", "blocked"] as const;

/** 코디네이터의 완료 보고 검토. verified 는 보고를 닫고, needsPerson 은 메모와 함께 '확인 필요'에 올린다. */
export const REVIEW_VERDICTS = ["verified", "needsPerson"] as const;

export const reportInputSchema = z.object({
  status: z.enum(REPORT_STATUSES),
  /**
   * 카드 제목으로 쓰는 한 줄. 에이전트는 summary 를 수백 자로 쓰고, 그것을 제목에 두면 카드마다 굵은 글씨 문단이 되어 무엇이 끝났는지
   * 훑을 수 없었다. 제목과 본문을 나눠 받는다.
   */
  title: text(100),
  summary: text(1500),
  evidence: z.array(evidenceSchema).min(1).max(10),
  files: z.array(text(500)).max(60).default([]),
});

export const reportSchema = reportInputSchema.extend({
  /** title 을 받기 전에 남은 보고에는 없다. 그런 보고는 summary 를 제목으로 보인다. */
  title: z.string().nullable().default(null),
  id: z.string(),
  agentId: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  at: z.string(),
  review: z.object({ verdict: z.enum(REVIEW_VERDICTS), note: z.string().nullable(), at: z.string() }).nullable().default(null),
  /** 코디네이터가 verified 로 닫았거나 사람이 확인했다. */
  closed: z.boolean().default(false),
  callId: z.string().nullable().default(null),
});
export type Report = z.output<typeof reportSchema>;

/**
 * 사람이 직접 해야 할 일: 명령 실행, secret 등록, 외부 업체에 계정 요청처럼 에이전트가 할 수 없어 사람에게 맡긴 것.
 * 에이전트는 이런 일을 메시지 중간에 적고 계속 일하기도 한다. 그러면 멈춘 결정도 질문도 아니라 카드가 생기지 않고, 다음 메시지에 묻힌다.
 * 에이전트가 request_action 으로 남기거나(source agent), 코디네이터가 턴 끝 메시지에서 뽑는다(source judge).
 * 에이전트는 기다리지 않고 진행하므로 인박스의 '내가 할 일'에 따로 둔다. 예전에는 '확인 필요'에 섞여, 에이전트가 스스로 정한 결정을
 * 확인하는 자리가 할 일로 덮였다(사용자 결정, 2026-12-01). 사람이 '했음'을 누르면 닫고 에이전트에게 알린다.
 */
export const todoInputSchema = z.object({
  /** 한 줄 제목. 무엇을 할지 동사로 끝낸다. */
  title: text(100),
  /** 무엇을, 어디서, 왜 하는지, 하고 나면 무엇이 풀리는지. */
  detail: text(1500),
  /** 그대로 실행할 명령. 메시지에 명령이 있을 때만. */
  command: text(2000).nullable().default(null),
});
export type TodoInput = z.output<typeof todoInputSchema>;

/** open: 사람이 할 차례다. done: 사람이 했다고 눌렀다(에이전트에게 알림). dismissed: 사람이 내렸거나 받을 곳이 없어졌다. */
export const TODO_STATUSES = ["open", "done", "dismissed"] as const;

export const todoSchema = todoInputSchema.extend({
  id: z.string(),
  agentId: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  at: z.string(),
  source: z.enum(["agent", "judge"]),
  status: z.enum(TODO_STATUSES),
  /** 사람이 했음을 누를 때 덧붙인 말. */
  note: z.string().nullable().default(null),
  closedAt: z.string().nullable().default(null),
  callId: z.string().nullable().default(null),
  /** 코디네이터가 뽑은 에이전트 메시지의 지문. 같은 메시지를 다시 판정해도 두 번 뽑지 않는다. */
  messageKey: z.string().nullable().default(null),
});
export type Todo = z.output<typeof todoSchema>;

/** 코디네이터 워크스페이스와 대화 세션. 워크스페이스는 요약과 턴마다 도는 코디네이터도 쓰므로 대화 세션보다 먼저 생길 수 있다. */
export const coordinatorSchema = z.object({
  workspaceId: z.string().nullable().default(null),
  agentId: z.string().nullable().default(null),
});

/**
 * 사람이 마지막으로 누른 '세션 점검'(예전 이름 다이제스트, 상태 파일과 RPC 의 이름은 그대로 둔다). at 은 누른 때이고 화면의 '마지막 점검'에
 * 쓴다. progress 는 점검이 도는 동안만 있다: 점검할 것(쉬는 세션과 검토 전 완료 보고)의 수와 끝낸 수. 화면은 이것으로 진행을 보이고 버튼을
 * 막는다. 플러그인이 점검 도중 다시 시작되면 그 점검은 끝나지 않으므로 읽을 때 지운다(store.ts 의 interrupted).
 * 예전에는 사실 질문 대답(answer_fact)을 이 주기 안에서만 받으려고 cycleId 와 코디네이터 id 도 남겼는데, answer_fact 를 빼면서(사용자 결정,
 * 2026-12-01) 필요 없어졌다. 예전 상태 파일의 그 칸은 스키마가 버린다.
 */
export const digestSchema = z.object({
  at: z.string(),
  progress: z.object({ done: z.number().int().nonnegative(), total: z.number().int().positive() }).nullable().default(null),
});

/**
 * requestId 가 있으면 추가 요청이다. 보내면 그 요청이 sent 가 되고, 받기 전에 취소하면 여기서 뺀다.
 * images 는 함께 보낼 사진이다. 쉬기를 기다리는 동안 플러그인이 다시 시작돼도 잃지 않게 상태 파일에 두고, 보내면 메시지와 함께 지운다.
 * id 는 이 메시지가 이번 전송에 실렸는지 가리는 데 쓴다. 이 칸이 생기기 전에 쌓인 메시지는 빈 id 다.
 */
export const outboxMessageSchema = z.object({
  id: z.string().default(""),
  text: z.string(),
  at: z.string(),
  requestId: z.string().nullable().default(null),
  images: imagesSchema,
});
export type OutboxMessage = z.output<typeof outboxMessageSchema>;

export const stateSchema = z.object({
  version: z.literal(1),
  seq: z.number().int().default(0),
  decisions: z.array(decisionSchema).default([]),
  requests: z.array(requestSchema).default([]),
  asks: z.array(askSchema).default([]),
  questionWindows: z.array(questionWindowSchema).default([]),
  summaries: z.array(summarySchema).default([]),
  /** agentId → 보낼 메시지. 에이전트가 일하는 중에 보내면 턴이 끊겨서, 쉴 때만 내보낸다. */
  outbox: z.record(z.string(), z.array(outboxMessageSchema)).default({}),
  /**
   * 마지막으로 화면이 알려 준 앱 언어. 서버는 화면이 구독할 때에야 앱 언어를 안다. 메모리에만 두면 플러그인이 다시 시작된 뒤 화면이
   * 다시 구독하기 전까지 언어를 몰라, 앱을 닫아 둔 동안 만든 요약이 영어가 된다.
   */
  appLanguage: z.enum(["en", "ko"]).nullable().default(null),
  coordinator: coordinatorSchema.default({ workspaceId: null, agentId: null }),
  judgments: storedJudgments.default([]),
  facts: storedFacts.default([]),
  reports: z.array(reportSchema).default([]),
  todos: z.array(todoSchema).default([]),
  digest: digestSchema.nullable().default(null),
});
export type CoordinatorState = z.output<typeof stateSchema>;

export const EMPTY_STATE: CoordinatorState = {
  version: 1,
  seq: 0,
  decisions: [],
  requests: [],
  asks: [],
  questionWindows: [],
  summaries: [],
  outbox: {},
  appLanguage: null,
  coordinator: { workspaceId: null, agentId: null },
  judgments: [],
  facts: [],
  reports: [],
  todos: [],
  digest: null,
};

const language = z.enum(["en", "ko"]);

export const watchStateSubscription = defineSubscription({
  name: "state.watch",
  input: z.object({ language }),
  event: stateSchema,
});

/** 멈춘 결정에 답한다. 같은 에이전트의 멈춘 결정을 한 번에 답한다. 에이전트는 그 답을 한 메시지로 받는다. */
export const answerDecisionsRpc = defineRpc({
  name: "decisions.answer",
  input: z.object({ agentId: z.string(), text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/**
 * 진행한 결정을 확인한다. approved 는 그대로 둔다. revert 는 되돌리라고 보내고(text 는 덧붙일 말, 없어도 된다),
 * undo 는 text 로 쓴 방식으로 바꿔서 다시 하라고 보낸다(text 필요).
 */
export const reviewDecisionsRpc = defineRpc({
  name: "decisions.review",
  input: z.object({
    decisionIds: z.array(z.string()).min(1),
    verdict: z.enum(["approved", "revert", "undo"]),
    text: z.string().trim().nullable().default(null),
    images: imagesSchema,
  }),
  output: z.object({ delivery: z.enum(["sent", "queued", "none"]) }),
});

/** 멈춘 결정 카드의 '질문하기'. 에이전트가 질문 창으로 물은 중이면 그 질문 창에 이 질문을 돌려보낸다. */
export const askAgentRpc = defineRpc({
  name: "agents.ask",
  input: z.object({ agentId: z.string(), text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({}),
});

export const sendInstructionRpc = defineRpc({
  name: "agents.instruct",
  input: z.object({ agentId: z.string(), text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

export const summarizeRpc = defineRpc({
  name: "summaries.request",
  input: z.object({ agentId: z.string(), language }),
  output: z.object({}),
});

/** 워크스페이스에 추가 요청을 넣는다. 받을 에이전트가 쉬면 바로, 일하는 중이면 턴이 끝난 뒤 받는다. */
export const addRequestRpc = defineRpc({
  name: "requests.add",
  input: z.object({ workspaceId: z.string(), agentId: z.string(), text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/** 제안을 보낸다(queued 로). 받을 에이전트는 사람이 고른다. */
export const sendSuggestionRpc = defineRpc({
  name: "requests.send-suggestion",
  input: z.object({ id: z.string(), agentId: z.string() }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/** 아직 받지 않은 요청을 취소하거나 제안을 버린다. */
export const dismissRequestRpc = defineRpc({
  name: "requests.dismiss",
  input: z.object({ id: z.string() }),
  output: z.object({}),
});

/**
 * '세션 점검'을 시작한다(이름은 예전 다이제스트 그대로). 턴마다 도는 코디네이터를 쉬는 관리 세션 모두에 다시 돌리고, 검토 전 완료 보고를
 * 모두 검토한다. 대화 세션은 띄우지도 말을 걸지도 않는다. 시작하면 바로 점검할 것의 수를 돌려주고, 진행은 상태의 digest.progress 로 보인다.
 * 이미 점검 중이면 coordinatorBusy 로 거절한다.
 */
export const coordinatorDigestRpc = defineRpc({
  name: "coordinator.digest",
  input: z.object({}),
  output: z.object({ total: z.number().int().nonnegative() }),
});

/** 코디네이터 대화 세션에 사람이 쓴 말을 보낸다. 세션이 없으면 이때 만든다. */
export const coordinatorSendRpc = defineRpc({
  name: "coordinator.send",
  input: z.object({ text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/** 판정 카드에서 사람이 쓴(또는 추천을 고친) 답장을 그 에이전트에게 보낸다. 보내면 판정은 내린다. */
export const judgmentReplyRpc = defineRpc({
  name: "judgments.reply",
  input: z.object({ agentId: z.string(), text: z.string().trim().min(1), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/** 판정 카드를 내린다. 답장 없이 확인만 했거나 판정이 틀렸을 때. */
export const judgmentDismissRpc = defineRpc({
  name: "judgments.dismiss",
  input: z.object({ agentId: z.string() }),
  output: z.object({}),
});

/** 사람이 할 일을 했다고 닫는다. 그 에이전트가 쉴 때 했다고 알린다. note 는 사람이 덧붙인 말(실행 결과 등)이다. */
export const todoDoneRpc = defineRpc({
  name: "todos.done",
  input: z.object({ id: z.string(), note: z.string().default(""), images: imagesSchema }),
  output: z.object({ delivery: z.enum(["sent", "queued"]) }),
});

/** 사람이 할 일을 알리지 않고 내린다. 이미 했거나 할 필요가 없을 때. */
export const todoDismissRpc = defineRpc({
  name: "todos.dismiss",
  input: z.object({ id: z.string() }),
  output: z.object({}),
});

/** 보고를 확인했다고 닫는다. */
export const reportCloseRpc = defineRpc({
  name: "reports.close",
  input: z.object({ id: z.string() }),
  output: z.object({}),
});

export const pullRequestSchema = z.object({
  number: z.number().nullable(),
  url: z.string(),
  title: z.string(),
  state: z.string(),
  isMerged: z.boolean(),
  isDraft: z.boolean(),
  mergeable: z.enum(["UNKNOWN", "MERGEABLE", "CONFLICTING"]).nullable(),
  checks: z.enum(["success", "pending", "none", "failure"]).nullable(),
  failedChecks: z.array(z.string()),
  reviewDecision: z.enum(["pending", "approved", "changes_requested"]).nullable(),
});
export type PullRequest = z.output<typeof pullRequestSchema>;

/** 머지되지 않은 열린 PR. 서버는 diff 기준 브랜치를 고르고, 화면은 실패한 체크와 충돌을 표시할 때 쓴다. */
export function isOpenPullRequest(pr: Pick<PullRequest, "isMerged" | "state"> | null | undefined): boolean {
  return Boolean(pr && !pr.isMerged && pr.state.toLowerCase() === "open");
}

export const workspaceStatusSchema = z.object({
  workspaceId: z.string(),
  projectId: z.string(),
  branch: z.string().nullable(),
  /** 기준과 비교한 대상. 없으면 git 이 아니거나 기준을 찾지 못했다. */
  base: z.string().nullable(),
  changedFiles: z.array(z.string()),
  pullRequest: pullRequestSchema.nullable(),
  /** 같은 프로젝트의 다른 워크스페이스와 같이 고친 파일. */
  overlaps: z.array(z.object({ workspaceId: z.string(), files: z.array(z.string()) })),
  error: z.string().nullable(),
});
export type WorkspaceStatus = z.output<typeof workspaceStatusSchema>;

/** 워크스페이스마다 바뀐 파일, PR, 다른 워크스페이스와 겹침. git 과 Paseo 만 읽고 모델을 부르지 않는다. */
export const workspaceStatusRpc = defineRpc({
  name: "workspaces.status",
  /** force 는 사람이 새로 읽기를 눌렀을 때다. 서버 캐시를 건너뛴다. */
  input: z.object({ force: z.boolean().default(false) }),
  output: z.object({ workspaces: z.array(workspaceStatusSchema), at: z.string() }),
});

/** 한 워크스페이스의 파일 diff. 결정마다 고친 파일을 보여 준다. */
export const fileDiffRpc = defineRpc({
  name: "workspaces.diff",
  input: z.object({ workspaceId: z.string(), files: z.array(z.string()).min(1).max(40) }),
  output: z.object({ files: z.array(z.object({ path: z.string(), diff: z.string(), truncated: z.boolean() })), base: z.string().nullable() }),
});

/** 에이전트가 받은 사람의 메시지. 결정의 앞 상황(무엇을 요청받았는지)을 보여 준다. */
export const agentRequestsRpc = defineRpc({
  name: "agents.requests",
  input: z.object({ agentId: z.string() }),
  output: z.object({ messages: z.array(z.object({ text: z.string(), at: z.string().nullable() })) }),
});

export function openDecisions(state: CoordinatorState, agentId?: string): Decision[] {
  return state.decisions.filter((item) => item.status === "waiting" && (!agentId || item.agentId === agentId));
}

export function unreviewedDecisions(state: CoordinatorState, workspaceId?: string): Decision[] {
  return state.decisions.filter((item) => item.status === "unreviewed" && (!workspaceId || item.workspaceId === workspaceId));
}

export function latestSummary(state: CoordinatorState, agentId: string): Summary | null {
  for (let index = state.summaries.length - 1; index >= 0; index -= 1) {
    const item = state.summaries[index]!;
    if (item.agentId === agentId) return item;
  }
  return null;
}

/**
 * 에이전트가 마지막으로 남긴 작업 보고. 완료 보고는 인박스 카드가 아니어서(사용자 결정, 2026-12-01) 진행 현황의 에이전트 카드에
 * 한 줄로 보인다. 무엇을 마쳤다고 했는지는 여기서 훑는다.
 */
export function latestReport(state: CoordinatorState, agentId: string): Report | null {
  for (let index = state.reports.length - 1; index >= 0; index -= 1) {
    const item = state.reports[index]!;
    if (item.agentId === agentId) return item;
  }
  return null;
}

/** 질문 창에서 답했는데 답 내용이 비어 있을 때 남기는 답. 화면은 이 값을 알아보고 화면 언어로 바꿔 보여 준다. */
export const ANSWERED_IN_QUESTION_WINDOW = "(answered in the question window)";
/** 플러그인이 다시 시작한 뒤, 에이전트 대화에서 이미 답한 결정에 남기는 답. */
export const ANSWERED_IN_CONVERSATION = "(answered in the agent's conversation)";

const PROPOSED_SUFFIX = ": go ahead as you proposed.";
const CHOSEN_PATTERN = /: use "(.*)" instead of your proposal\.$/s;

/**
 * 카드에서 보내는 답. 에이전트가 읽으므로 영어로 쓰고, 같은 글이 멈춘 결정마다 reply 로 남는다. 화면은 readAnswer 로 이 글을 다시
 * 읽어 화면 언어로 보여 준다. 두 함수가 같은 형식을 써야 하므로 형식을 바꾸면 함께 바꾼다.
 */
export function composeAnswer(decisions: readonly Pick<Decision, "id" | "number" | "title" | "decision">[], choices: Record<string, string | null>, note: string): string {
  const lines = decisions.map((item) => {
    const choice = choices[item.id];
    return choice ? `#${item.number} ${decisionTitle(item)}: use "${choice}" instead of your proposal.` : `#${item.number} ${decisionTitle(item)}${PROPOSED_SUFFIX}`;
  });
  return note.trim() ? `${lines.join("\n")}\n\n${note.trim()}` : lines.join("\n");
}

/**
 * 결정에 남은 답을 화면에 보일 모양으로 읽는다. card 는 카드에서 보낸 답이고, choice 가 null 이면 제안대로다. 질문 창의 "질문: 답"이나
 * 형식을 알아볼 수 없는 글은 text 로 그대로 돌려준다.
 */
export type ReadAnswer =
  | { kind: "card"; choice: string | null; note: string }
  | { kind: "questionWindow" }
  | { kind: "conversation" }
  | { kind: "text"; text: string };

export function readAnswer(decision: Pick<Decision, "number">, text: string): ReadAnswer {
  if (text === ANSWERED_IN_QUESTION_WINDOW) return { kind: "questionWindow" };
  if (text === ANSWERED_IN_CONVERSATION) return { kind: "conversation" };
  const split = text.indexOf("\n\n");
  const head = split < 0 ? text : text.slice(0, split);
  const note = split < 0 ? "" : text.slice(split + 2).trim();
  const line = head.split("\n").find((item) => item.startsWith(`#${decision.number} `));
  if (!line) return { kind: "text", text };
  if (line.endsWith(PROPOSED_SUFFIX)) return { kind: "card", choice: null, note };
  const chosen = CHOSEN_PATTERN.exec(line);
  return chosen ? { kind: "card", choice: chosen[1]!, note } : { kind: "text", text };
}

/** 결정의 한 줄 제목. 제목이 없던 결정은 결정 문장의 첫 줄을 줄여 쓴다. */
export function decisionTitle(decision: Pick<Decision, "title" | "decision">): string {
  if (decision.title.trim()) return decision.title.trim();
  const first = decision.decision.split("\n")[0]!.trim();
  return first.length > 90 ? `${first.slice(0, 88)}…` : first;
}

/** 사람이 할 일 중 아직 하지 않은 것. */
export function openTodos(state: CoordinatorState): Todo[] {
  return state.todos.filter((item) => item.status === "open");
}

/** 에이전트가 사람 없이 더 갈 수 없다고 보고했고 사람이 아직 닫지 않았다. '내 결정 필요'의 카드다. */
export function isBlockedReport(report: Report): boolean {
  return !report.closed && report.status === "blocked";
}

export function blockedReports(state: CoordinatorState): Report[] {
  return state.reports.filter(isBlockedReport);
}

/** 코디네이터가 아직 검토하지 않은 열린 완료 보고. 막힌 보고는 이미 사람을 기다리므로 검토하지 않는다(사용자 결정, 2026-12-01). */
export function awaitsReview(report: Report): boolean {
  return !report.closed && report.status === "done" && !report.review;
}

/**
 * 코디네이터가 대화와 맞지 않는다고 본 완료 보고. '확인 필요'의 카드다. 검토하지 않은 완료 보고는 카드가 아니다.
 * 막힌 보고는 needsPerson 이어도 '내 결정 필요'에 이미 있으므로 뺀다(예전에는 코디네이터가 막힌 보고도 검토했다).
 */
export function isNeedsPersonReport(report: Report): boolean {
  return !report.closed && report.status === "done" && report.review?.verdict === "needsPerson";
}

export function needsPersonReports(state: CoordinatorState): Report[] {
  return state.reports.filter(isNeedsPersonReport);
}

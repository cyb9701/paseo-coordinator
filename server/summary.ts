/// <reference types="node" />

import { z } from "zod";
import { type CoordinatorSettings, type Language, outputLanguage } from "../shared/settings";
import { type CoordinatorState, type Decision, type Summary, summaryResultSchema } from "../shared/model";
import type { PaseoApi } from "./paseo-api";
import type { CoordinatorHome } from "./coordinator";
import { Slots } from "./slots";
import { type StateStore, nextId } from "./store";
import { clipMiddle, mergeRuns, promptTurn, recentExchanges } from "./timeline";
import type { WorkspaceStatusReader } from "./workspace-status";
import type { WorkspaceDirectory } from "./workspaces";

export const ROLE_LABEL = "paseo-coordinator.role";
const SUMMARIZER = "summarizer";
const TIMEOUT_MS = 4 * 60_000;
/** 동시에 도는 요약 수. provider 장애로 여러 에이전트가 한꺼번에 실패해도 요약 에이전트가 줄줄이 뜨지 않게 한다. */
const MAX_PARALLEL = 2;
/** 같은 에이전트의 실패 요약 간격. 실패가 반복되면 같은 원인일 가능성이 커서 매번 요약하지 않는다. */
const ERROR_SUMMARY_GAP_MS = 10 * 60_000;

/** 요약 에이전트는 만들 때 라벨과 metadata 에 표시한다. 권한·턴 hook 이 받는 에이전트에는 라벨이 없어서 metadata 로 알아본다. */
export function isSummarizer(source: { labels?: Readonly<Record<string, string>>; metadata?: Readonly<Record<string, unknown>> }): boolean {
  return source.labels?.[ROLE_LABEL] === SUMMARIZER || source.metadata?.[ROLE_LABEL] === SUMMARIZER;
}

/**
 * 요약 에이전트는 받은 글만 정리한다. 파일을 읽거나 명령을 돌리거나 다른 에이전트를 움직이면 안 되고, 그럴 필요도 없다.
 * Claude 에서는 도구를 빼고, 그래도 오는 권한 요청은 index.server.ts 의 권한 hook 이 거절한다.
 */
export const SUMMARIZER_BLOCKED_TOOLS = [
  "Bash",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "Glob",
  "Grep",
  "LS",
  "WebFetch",
  "WebSearch",
  "Agent",
  "Task",
  "TodoWrite",
  "mcp__paseo",
];

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * 사람이 정할 일이 생겼을 때만(멈춘 결정, 실패한 턴, 사람이 누른 요약) 작은 모델로 앞뒤 상황을 정리한다.
 * 에이전트 하나에 한 번에 하나만 돈다. 도는 중에 새 일이 생기면 끝난 뒤 한 번 더 돈다.
 */
export class Summarizer {
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Map<string, { trigger: Summary["trigger"]; language: Language | null }>();
  private readonly slots = new Slots(MAX_PARALLEL);

  constructor(
    private readonly store: StateStore,
    private readonly readSettings: () => Promise<CoordinatorSettings>,
    private readonly directory: WorkspaceDirectory,
    private readonly statuses: WorkspaceStatusReader,
    /** 요약 에이전트를 띄울 코디네이터 워크스페이스. 별도 프로젝트를 만들지 않으려고 코디네이터 세션과 같은 곳을 쓴다. */
    private readonly home: CoordinatorHome,
  ) {}

  request(paseo: PaseoApi, agentId: string, workspaceId: string, trigger: Summary["trigger"], language: Language | null): void {
    if (this.running.has(agentId)) {
      this.again.set(agentId, { trigger, language });
      return;
    }
    const job = this.run(paseo, agentId, workspaceId, trigger, language)
      .catch((error) => console.error(`[coordinator] summary for ${agentId} failed`, error))
      .finally(() => {
        this.running.delete(agentId);
        const next = this.again.get(agentId);
        if (next) {
          this.again.delete(agentId);
          this.request(paseo, agentId, workspaceId, next.trigger, next.language);
        }
      });
    this.running.set(agentId, job);
  }

  /** 아직 요약하지 않은 멈춘 결정이 있으면 요약한다. 턴이 끝날 때 부른다. 한 턴에 멈춘 결정 여러 개를 요약 하나로 묶는다. */
  async afterTurn(
    paseo: PaseoApi,
    agentId: string,
    workspaceId: string,
    failed: boolean,
    language: Language | null,
    settings: CoordinatorSettings,
  ): Promise<void> {
    if (!settings.summary.enabled) return;
    const state = await this.store.read();
    const mine = state.summaries.filter((item) => item.agentId === agentId);
    const covered = new Set(mine.flatMap((item) => item.decisionIds));
    const fresh = state.decisions.some((item) => item.agentId === agentId && item.status === "waiting" && !covered.has(item.id));
    if (fresh) {
      this.request(paseo, agentId, workspaceId, "decision", language);
      return;
    }
    if (!failed) return;
    const lastError = [...mine].reverse().find((item) => item.trigger === "error");
    if (lastError && Date.now() - Date.parse(lastError.at) < ERROR_SUMMARY_GAP_MS) return;
    this.request(paseo, agentId, workspaceId, "error", language);
  }

  private async run(paseo: PaseoApi, agentId: string, workspaceId: string, trigger: Summary["trigger"], language: Language | null) {
    const settings = await this.readSettings();
    const state = await this.store.read();
    const waiting = state.decisions.filter((item) => item.agentId === agentId && item.status === "waiting");
    const id = await this.store.update((current) => {
      const { state: next, id } = nextId(current, "s");
      const summary: Summary = {
        id,
        agentId,
        workspaceId,
        trigger,
        decisionIds: waiting.map((item) => item.id),
        status: "running",
        at: new Date().toISOString(),
        result: null,
        error: null,
      };
      return { state: { ...next, summaries: [...next.summaries, summary] }, result: id };
    });
    const finish = (patch: Partial<Summary>) =>
      this.store.update((current) => ({
        state: { ...current, summaries: current.summaries.map((item) => (item.id === id ? { ...item, ...patch } : item)) },
        result: undefined,
      }));
    const release = await this.slots.take();
    try {
      // 에이전트 생성이 응답하지 않아도 요약이 running 으로 남지 않게 전체에 시간 제한을 둔다.
      const result = await withTimeout(
        (async () =>
          this.ask(paseo, settings, await this.material(paseo, settings, state, agentId, workspaceId, waiting, trigger, outputLanguage(settings, language)), language))(),
        TIMEOUT_MS + 60_000,
      );
      await finish({ status: "done", result });
    } catch (error) {
      await finish({ status: "failed", error: error instanceof Error ? error.message : String(error) });
    } finally {
      release();
    }
  }

  private async material(
    paseo: PaseoApi,
    settings: CoordinatorSettings,
    state: CoordinatorState,
    agentId: string,
    workspaceId: string,
    waiting: readonly Decision[],
    trigger: Summary["trigger"],
    language: Language | null,
  ): Promise<string> {
    const [exchanges, entry, snapshot] = await Promise.all([
      recentExchanges(paseo, agentId, 200, state.questionWindows).then(mergeRuns).catch(() => []),
      this.directory.find(paseo, workspaceId).catch(() => null),
      paseo.agents.ref(agentId).refresh().catch(() => null),
    ]);
    // 보드와 같은 묶음(지켜보는 프로젝트 전체)으로 읽어 캐시를 함께 쓴다. 한 프로젝트만 읽으면 git 을 한 번 더 돌린다.
    const statuses = entry ? await this.statuses.read(paseo, settingsProjects(settings, entry.projectId)).catch(() => []) : [];
    const status = statuses.find((item) => item.workspaceId === workspaceId);
    // 플러그인이 사람 대신 보낸 메시지도 사람 메시지로 남는다. 원문은 길고 에이전트용이라, 사람이 한 일만 한 줄로 줄여 넣는다.
    // 질문 창에서 고른 답도 사람이 한 일이다. 빼면 요약이 "에이전트가 묻고 기다린다"고 쓴다. 맨 앞 줄은 처음 맡긴 일이라 사람 메시지에서 고른다.
    const people = exchanges.filter((item) => item.role === "user" || item.role === "answer");
    const first = people.find((item) => item.role === "user") ?? people[0];
    const users = first ? [first, ...people.filter((item) => item !== first).slice(-3)] : [];
    const lastAgent = [...exchanges].reverse().find((item) => item.role === "agent");
    const errors = exchanges.filter((item) => item.role === "error").slice(-2);
    const earlier = state.decisions.filter((item) => item.workspaceId === workspaceId && item.status !== "waiting").slice(-15);
    // 다른 워크스페이스와 겹치는 파일과 PR 체크는 넣지 않는다. 카드가 그것을 모델 없이 기록에서 바로 보이므로(놓치면 안 되는 것),
    // 모델에게 주면 배경에 같은 말을 다시 쓰거나 기록과 다르게 옮긴다(사용자 결정, 2026-12-01).
    const sections = [
      // 앱 언어를 한 번도 듣지 못했으면 영어로 가정하지 않고 사람이 에이전트에게 쓴 언어를 따른다.
      `Write every field in ${language === "ko" ? "Korean" : language === "en" ? "English" : "the language the person writes to the agent in"}. Keep code identifiers, file paths and commands as they are.`,
      `Trigger: ${trigger === "decision" ? "the agent stopped and waits for the person's decision" : trigger === "error" ? "the agent's turn failed" : "the person asked for a summary"}.`,
      `Workspace: ${entry ? `${entry.title ?? entry.name} (project ${entry.projectDisplayName}, branch ${entry.gitRuntime?.currentBranch ?? "unknown"})` : workspaceId}`,
      `Agent: ${snapshot?.agent.title ?? agentId}, status ${snapshot?.agent.status ?? "unknown"}${snapshot?.agent.lastError ? `, last error: ${clipMiddle(snapshot.agent.lastError, 1000)}` : ""}`,
      users.length
        ? `What the person asked or did (the earliest message in the recent history, then the latest messages; [bracketed] lines are actions the person took in the coordinator or answers they picked in the agent's question window):\n${users.map((item) => `- ${promptTurn(item, 2000).text}`).join("\n")}`
        : "No request text was found.",
      lastAgent ? `The agent's last message:\n${clipMiddle(lastAgent.text, 4000)}` : "",
      errors.length ? `Errors:\n${errors.map((item) => `- ${clipMiddle(item.text, 1000)}`).join("\n")}` : "",
      waiting.length ? `Decisions waiting for the person (JSON):\n${JSON.stringify(waiting.map(decisionForPrompt), null, 1)}` : "",
      earlier.length
        ? `Earlier decisions in this workspace:\n${earlier.map((item) => `- #${item.number} [${item.status}] ${clip(item.decision, 200)}`).join("\n")}`
        : "",
      status?.changedFiles.length ? `Changed files (${status.changedFiles.length}): ${status.changedFiles.slice(0, 50).join(", ")}` : "",
    ].filter(Boolean);
    return `${SUMMARY_INSTRUCTIONS}\n\n${sections.join("\n\n")}`;
  }

  private async ask(paseo: PaseoApi, settings: CoordinatorSettings, prompt: string, language: Language | null) {
    const model = settings.summary.model;
    const provider = model.split("/")[0]!;
    const claude = provider === "claude";
    // 모드를 정하지 않으면 provider 기본 모드를 따르는데, 사용자 설정에 따라 권한을 묻지 않는 모드일 수 있다. 묻는 모드로 띄워야
    // 아래 도구 차단을 빠져나간 호출도 권한 hook 이 거절한다.
    const modes = (await paseo.providers.listModes(provider).catch(() => null))?.modes ?? [];
    const modeId = ["default", "plan", "read-only"].find((id) => modes.some((mode) => mode.id === id));
    // 요약 에이전트는 코디네이터 워크스페이스에 background 로 띄운다. 별도 폴더를 쓰면 Paseo 에 프로젝트가 하나 더 생긴다.
    // 에이전트는 끝나면 archive 하고 워크스페이스는 코디네이터 세션과 함께 남는다.
    const workspaceId = await this.home.workspace(paseo, language);
    const agent = await paseo.workspaces.ref(workspaceId).agents.create({
      background: true,
      title: "coordinator summary",
      labels: { [ROLE_LABEL]: SUMMARIZER },
      metadata: { [ROLE_LABEL]: SUMMARIZER },
      config: {
        provider: model,
        ...(modeId ? { modeId } : {}),
        ...(settings.summary.effort ? { thinkingOptionId: settings.summary.effort } : {}),
        ...(claude ? { options: { disallowedTools: SUMMARIZER_BLOCKED_TOOLS } } : {}),
      },
      outputSchema: z.toJSONSchema(summaryResultSchema, { io: "input" }) as Record<string, unknown>,
      prompt,
    });
    try {
      const finished = await agent.waitForFinish(TIMEOUT_MS);
      if (finished.status !== "idle") throw new Error(finished.error ?? `summary agent ended as ${finished.status}`);
      return parseResult(finished.lastMessage);
    } finally {
      await agent.archive().catch(() => undefined);
    }
  }
}

function settingsProjects(settings: CoordinatorSettings | null, fallback: string): string[] {
  return settings?.projectIds.length ? settings.projectIds : [fallback];
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The summary took too long.")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function decisionForPrompt(item: Decision) {
  return {
    number: item.number,
    decision: item.decision,
    kind: item.kind,
    why: item.why,
    alternatives: item.alternatives,
    evidence: item.evidence,
    restsOnAssumption: item.restsOnAssumption,
    reversible: item.reversible,
    files: item.files,
  };
}

/** 구조화된 출력이 마지막 메시지로 온다. 코드 블록으로 감싸 오는 경우도 받는다. */
export function parseResult(text: string | null) {
  if (!text) throw new Error("The summary agent returned nothing.");
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The summary agent did not return JSON.");
  const parsed = summaryResultSchema.safeParse(JSON.parse(body.slice(start, end + 1)));
  if (parsed.success) return parsed.data;
  // zod 의 기본 메시지는 문제마다 여러 줄인 JSON 이라 카드의 실패 문구로 쓰면 카드를 덮는다. 첫 문제와 개수만 남긴다.
  const [first] = parsed.error.issues;
  const more = parsed.error.issues.length > 1 ? ` (+${parsed.error.issues.length - 1} more)` : "";
  throw new Error(`The summary agent returned JSON in another shape: ${first!.path.join(".")} ${first!.message}${more}`);
}

/**
 * 요약 모델은 카드 제목과 배경 두세 줄만 쓴다. 배경 줄마다 출처를 붙이고, 자료에 없는 것은 짐작하지 않고 알 수 없다고 쓴다.
 * 선택지마다 뒤에 일어날 일은 모델이 지어 쓰면 안 되고, 주의할 것(가정, 되돌리기 어려움, 겹치는 파일, 실패한 체크)은 카드가 기록에서
 * 모델 없이 만든다(사용자 결정, 2026-12-01). 예전에는 after·watchOut 을 쓰게 해서 결정 하나에 주의만 여덟 줄이 붙었다.
 * JSON 키 이름은 프롬프트에 그대로 적는다. Paseo 의 Claude 실행은 outputSchema 를 강제하지 않아, 키를 적지 않았을 때 모델이 배경 줄의
 * 글을 text 대신 line 에 넣어 같은 에이전트의 요약이 거듭 실패했다(2026-12-02).
 */
const SUMMARY_INSTRUCTIONS = `You prepare a briefing for a person who oversees many coding agents and must now decide or check something in one of them. They have not been watching this agent and read your lines at a glance. Use only the material below. Never guess: when the material does not say something the person needs, say that it is unknown.

Return one JSON object with exactly these keys: {"ask": string, "background": [{"text": string, "source": "request" | "decision" | "conversation" | "unknown", "decision": number | null}]}.
- ask: the card title: what the person must decide or check now, in one sentence of at most about 80 characters. The card shows the agent's question and its options word for word right below the title, so name what is being decided and refer to decisions by number (such as #12); do not restate what a decision proposes or list the options.
- background: 2 or 3 lines on what led here, each an object whose text is one short sentence of at most about 100 characters: what the person asked, what the agent has done, and earlier decisions that matter. Give every line the one source it comes from:
  - "request": the person's own messages, including the [bracketed] actions and the answers they picked in the agent's question window.
  - "decision": a recorded decision, waiting or earlier; put its number in decision.
  - "conversation": the agent's messages or errors.
  - "unknown": something the person needs to know that the material does not say; write that it is unknown instead of guessing.
  Set decision to null unless the source is "decision". The card shows the source as a tag before the line, so do not begin the text with it (no "Request:", "Conversation:" or "#12:"). Do not write what happens after each option, and do not list assumptions, work that is hard to undo, files changed in other workspaces or failing checks: the card shows those from the records.`;

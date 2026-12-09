/// <reference types="node" />

import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_STATE, type CoordinatorState, type Decision, type Report, type Todo, type WorkRequest, type WorkspaceStatus, latestReport } from "../shared/model";
import { lastAssistantText, previewBucket } from "../client/agent-preview";
import { columnFor } from "../client/agent-state";
import { agentSignals, answeredFacts, attentionCards, classifierFor, factsOf, forPerson, inboxCount, inboxGroups, oldestFirstBy, reactionCount, reviewCount, sameFacts, sidebarCount, suggestionCount, toDirectory, todoCount } from "../client/attention";
import { decisionBadges, reportBadges, reviewBadges } from "../client/card-badges";
import { boardCells, indexDecisions, pullRequestState, rowColumn, signals, sortRows, unexplainedFiles } from "../client/board";
import { asksForStopped, errorHeadline, handedOver, summaryForError, summaryForStopped } from "../client/card-summaries";
import { mustNotMiss, openSections } from "../client/stopped-brief";
import { toAgentRef, toWorkspaceRef } from "../client/refs";
import { breakSentences } from "../client/sentences";
import { type Block, type Inline, parseInlineMarkdown, parseMarkdown, plainText, previewInline } from "../client/markdown";
import { checkPhotos, decodePhotoDataUrl, photoType } from "../client/photos";
import { openRequestCounts, pickRecipient, requestsByWorkspace } from "../client/requests";
import { isDestructiveCommand, questionResponse, type PermissionRequest } from "../client/permissions";
import { WORKTREE_BUTTON_ID, type ButtonHandle, type WorkspaceEntryLike, type WorktreeInfo, createWorktreeButtonSync, folderName, toWorktreeInfo, worktreeLabel } from "../client/worktree-button";

// 화면 로직은 React 없이 시험한다. .tsx 는 이 파일들을 그리기만 한다.

let seq = 0;
function decision(patch: Partial<Decision>): Decision {
  seq += 1;
  return {
    title: `d${seq}`,
    decision: "x",
    kind: "approach",
    why: "w",
    alternatives: [],
    evidence: [{ basis: "verified", text: "e" }],
    restsOnAssumption: false,
    reversible: "easy",
    files: [],
    id: `d${seq}`,
    number: seq,
    agentId: "a1",
    workspaceId: "w1",
    projectId: "p1",
    at: `2026-11-27T00:00:${String(seq).padStart(2, "0")}Z`,
    stop: false,
    status: "unreviewed",
    reply: null,
    callId: null,
    shownAt: null,
    ...patch,
  };
}

function report(patch: Partial<Report>): Report {
  seq += 1;
  return { id: `w${seq}`, agentId: "a1", workspaceId: "w1", projectId: "p1", at: "t", status: "done", title: `r${seq}`, summary: "s", evidence: [], files: [], review: null, closed: false, callId: null, ...patch };
}

function todo(patch: Partial<Todo>): Todo {
  seq += 1;
  return { id: `t${seq}`, agentId: "a1", workspaceId: "w1", projectId: "p1", at: "t", title: `t${seq}`, detail: "d", command: null, source: "agent", status: "open", note: null, closedAt: null, callId: null, messageKey: null, ...patch };
}

function request(patch: Partial<WorkRequest>): WorkRequest {
  seq += 1;
  return { id: `r${seq}`, text: "t", projectId: "p1", workspaceId: "w1", agentId: "a1", source: "human", status: "queued", at: "now", sentAt: null, callId: null, imageCount: 0, ...patch };
}

const permission = (id: string, kind: string) => ({ id, kind }) as unknown as PermissionRequest;

function directoryOf(entries: Record<string, { pending?: PermissionRequest[]; lastError?: string }>) {
  return toDirectory(new Map(Object.entries(entries).map(([id, fact]) => [id, factsOf({ pendingPermissions: fact.pending ?? [], lastError: fact.lastError ?? null })])));
}

function stateWith(patch: Partial<CoordinatorState>): CoordinatorState {
  return { ...EMPTY_STATE, ...patch };
}

test("badge: one card per agent with stopped decisions, one per permission request, and its question folded into the decision card", () => {
  const state = stateWith({ decisions: [decision({ agentId: "a1", status: "waiting" }), decision({ agentId: "a1", status: "waiting" })] });
  const directory = directoryOf({
    a1: { pending: [permission("q1", "question")] },
    a2: { pending: [permission("t1", "tool"), permission("t2", "tool")] },
    a3: { lastError: "boom" },
  });
  // a1: 결정 카드 한 장(질문은 그 안), a2: 요청 두 장, a3: 에러 한 장.
  assert.equal(reactionCount(state, ["a1", "a2", "a3"], directory), 4);
  assert.deepEqual(attentionCards(directory, "a1", true), { requests: [], hidden: true });
  assert.equal(attentionCards(directory, "a1", false).requests.length, 1);
  // 결정이 없는 에이전트의 질문은 따로 센다.
  assert.equal(reactionCount(EMPTY_STATE, ["a1"], directory), 1);
});

test("agent facts only change when a pending request or the error changes", () => {
  const before = factsOf({ pendingPermissions: [permission("t1", "tool")], lastError: null });
  assert.equal(sameFacts(before, factsOf({ pendingPermissions: [permission("t1", "tool")], lastError: null })), true);
  assert.equal(sameFacts(before, factsOf({ pendingPermissions: [permission("t2", "tool")], lastError: null })), false);
  assert.equal(sameFacts(undefined, factsOf({ pendingPermissions: [], lastError: null })), true);
  const classify = classifierFor(directoryOf({ a1: { pending: [permission("t1", "tool")] } }));
  const agent = { id: "a1", status: "running", attentionReason: null, requiresAttention: false, background: false, parentAgentId: null } as const;
  assert.equal(classify.state(agent), "permission");
  assert.equal(classify.needsMyDecision(agent), true);
  assert.equal(classify.needsMyDecision({ ...agent, background: true }), false);
  // 하위 에이전트의 권한 요청·질문·에러는 부모가 처리한다.
  assert.equal(classify.needsMyDecision({ ...agent, parentAgentId: "parent" }), false);
});

test("inbox groups: stopped decisions by agent, decisions to review by workspace, oldest first", () => {
  const late = decision({ agentId: "a2", status: "waiting", at: "2026-11-27T02:00:00Z" });
  const early = decision({ agentId: "a1", status: "waiting", at: "2026-11-27T01:00:00Z" });
  const review = decision({ workspaceId: "w9", status: "unreviewed" });
  const { stopped, review: toReview } = inboxGroups(stateWith({ decisions: [late, early, review, decision({ status: "approved" })] }));
  assert.deepEqual(stopped.map(([agentId]) => agentId), ["a1", "a2"]);
  assert.deepEqual(toReview.map(([workspaceId, items]) => [workspaceId, items.length]), [["w9", 1]]);
});

test("changed files no decision covers leave out waiting and dropped decisions", () => {
  const status = { changedFiles: ["a.ts", "b.ts", "c.ts", "d.ts"], overlaps: [], pullRequest: null } as unknown as WorkspaceStatus;
  const decisions = [
    decision({ files: ["a.ts"], status: "unreviewed" }),
    decision({ files: ["b.ts"], status: "waiting" }),
    decision({ files: ["c.ts"], status: "dropped" }),
  ];
  assert.deepEqual(unexplainedFiles(status, decisions), ["b.ts", "c.ts", "d.ts"]);
  assert.deepEqual(unexplainedFiles(null, decisions), []);
});

test("row signals: unexplained files count only once the workspace has recorded decisions; a closed PR is no trouble", () => {
  const failing = { changedFiles: ["a.ts"], overlaps: [], pullRequest: { state: "OPEN", isMerged: false, checks: "failure", mergeable: "MERGEABLE" } } as unknown as WorkspaceStatus;
  assert.equal(signals(failing, []).unexplained, 0);
  assert.equal(signals(failing, []).prTrouble, true);
  assert.equal(signals(failing, [decision({ files: [] })]).unexplained, 1);
  const closed = { ...failing, pullRequest: { ...failing.pullRequest!, state: "CLOSED" } } as WorkspaceStatus;
  assert.equal(signals(closed, []).prTrouble, false);
});

test("row column: a waiting decision beats agent state, then agents, then signals to review", () => {
  const flags = { recorded: true, waiting: 0, unreviewed: 0, unexplained: 0, overlaps: 0, prTrouble: false };
  const running = new Map([["running" as const, [1]]]);
  assert.equal(rowColumn(running, { ...flags, waiting: 1 }), "react");
  assert.equal(rowColumn(running, flags), "running");
  assert.equal(rowColumn(undefined, { ...flags, overlaps: 2 }), "review");
  assert.equal(rowColumn(undefined, null), "waiting");
  const columns: Record<string, "react" | "review" | "running" | "waiting"> = { w1: "waiting", w2: "react", w3: "running", w4: "react" };
  assert.deepEqual(sortRows(["w1", "w2", "w3", "w4", "w2"], (id) => columns[id]!), ["w2", "w4", "w3", "w1"]);
});

test("board cells split the group key into workspace and column and count each column", () => {
  const { board, totals } = boardCells(
    [
      { key: "w1::react", items: ["x"] },
      { key: "w1::running", items: ["y", "z"] },
      { key: "w2::running", items: ["q"] },
    ],
    "::",
  );
  assert.deepEqual(board.get("w1")?.get("running"), ["y", "z"]);
  assert.equal(totals.get("running"), 3);
  const index = indexDecisions([decision({ agentId: "a1", status: "waiting" }), decision({ agentId: "a1", status: "approved" })]);
  assert.deepEqual(index.byAgent.get("a1"), { waiting: 1, unreviewed: 0 });
  assert.equal(index.byWorkspace.get("w1")?.length, 2);
});

test("pull request state: merged, then closed, then draft, then open", () => {
  assert.equal(pullRequestState({ isMerged: true, isDraft: true, state: "CLOSED" }), "merged");
  assert.equal(pullRequestState({ isMerged: false, isDraft: true, state: "CLOSED" }), "closed");
  assert.equal(pullRequestState({ isMerged: false, isDraft: true, state: "OPEN" }), "draft");
  assert.equal(pullRequestState({ isMerged: false, isDraft: false, state: "OPEN" }), "open");
  assert.equal(pullRequestState({ isMerged: false, isDraft: false, state: "WEIRD" }), "other");
});

test("the request recipient must be an agent of that workspace", () => {
  // 다른 워크스페이스에서 고른 채 남은 a9 는 고르지 않는다.
  assert.equal(pickRecipient(["a1", "a2"], "a9"), "a1");
  assert.equal(pickRecipient(["a1", "a2"], "a2"), "a2");
  assert.equal(pickRecipient(["a1", "a2"], null, "a2"), "a2");
  assert.equal(pickRecipient(["a1"], null, "gone"), "a1");
  assert.equal(pickRecipient([], "a1"), null);
});

test("requests group by workspace with open ones first, and counts skip sent and dismissed", () => {
  const requests = [
    request({ workspaceId: "w1", status: "sent" }),
    request({ workspaceId: "w2", status: "suggested" }),
    request({ workspaceId: "w2", status: "queued" }),
    request({ workspaceId: "w3", status: "dismissed" }),
    request({ workspaceId: null, status: "suggested" }),
  ];
  assert.deepEqual(requestsByWorkspace(requests).map(([id, items]) => [id, items.length]), [["w2", 2], ["w1", 1]]);
  assert.deepEqual(openRequestCounts(requests).get("w2"), { queued: 1, suggested: 1 });
  assert.equal(openRequestCounts(requests).has("w1"), false);
});

test("a stopped card shows only the summary and questions that are about its decisions", () => {
  const first = decision({ status: "waiting", at: "2026-11-27T10:00:00Z" });
  const older = { id: "s1", agentId: "a1", workspaceId: "w1", trigger: "decision" as const, decisionIds: ["old"], status: "done" as const, at: "2026-11-27T09:00:00Z", result: null, error: null };
  assert.equal(summaryForStopped(stateWith({ summaries: [older] }), "a1", [first]), null);
  assert.equal(summaryForStopped(stateWith({ summaries: [{ ...older, decisionIds: [first.id] }] }), "a1", [first])?.id, "s1");
  assert.equal(summaryForStopped(stateWith({ summaries: [{ ...older, at: "2026-11-27T10:00:01Z" }] }), "a1", [first])?.id, "s1");
  const asks = [
    { id: "q1", agentId: "a1", text: "before", at: "2026-11-27T09:59:00Z", answer: null, answeredAt: null, imageCount: 0 },
    { id: "q2", agentId: "a1", text: "after", at: "2026-11-27T10:01:00Z", answer: null, answeredAt: null, imageCount: 0 },
  ];
  assert.deepEqual(asksForStopped(stateWith({ asks }), "a1", [first]).map((item) => item.id), ["q2"]);
  // 에러 카드는 에러보다 1분 넘게 앞선 요약을 쓰지 않는다.
  assert.equal(summaryForError(stateWith({ summaries: [older] }), "a1", "2026-11-27T09:00:30Z")?.id, "s1");
  assert.equal(summaryForError(stateWith({ summaries: [older] }), "a1", "2026-11-27T09:02:00Z"), null);
});

test("must not miss: each assumption word for word, hard-to-undo decisions, files another workspace changed, failing checks; nothing from a model", () => {
  const status = (patch: Partial<WorkspaceStatus>): WorkspaceStatus => ({
    workspaceId: "w1",
    projectId: "p1",
    branch: null,
    base: "main",
    changedFiles: [],
    pullRequest: null,
    overlaps: [],
    error: null,
    ...patch,
  });
  const assumed = decision({ number: 7, status: "waiting", files: ["src/a.ts", "src/b.ts"], evidence: [{ basis: "verified", text: "read src/a.ts:10" }, { basis: "assumption", text: "Nobody calls **v1** any more." }] });
  const never = decision({ number: 8, status: "waiting", title: "Drop the old table", reversible: "irreversible", files: ["db/schema.sql"] });
  const costly = decision({ number: 9, status: "waiting", title: "Rename the API", reversible: "costly" });
  const pr = { number: 42, url: "u", title: "t", state: "OPEN", isMerged: false, isDraft: false, mergeable: null, checks: "failure" as const, failedChecks: ["build", "lint"], reviewDecision: null };
  const statuses = [
    status({ changedFiles: ["src/a.ts"], pullRequest: pr }),
    // 같은 프로젝트의 다른 워크스페이스가 이 결정들이 바꿀 파일을 이미 바꿨다. 이 워크스페이스에서 아직 바꾸지 않은 파일(src/b.ts, db/schema.sql)도 센다.
    status({ workspaceId: "w2", changedFiles: ["src/b.ts", "db/schema.sql", "README.md"] }),
    // 다른 프로젝트는 같은 경로라도 겹침이 아니다.
    status({ workspaceId: "w3", projectId: "p2", changedFiles: ["src/a.ts"] }),
  ];
  assert.deepEqual(mustNotMiss([assumed, never, costly], statuses), [
    { kind: "assumption", decision: 7, text: "Nobody calls **v1** any more." },
    { kind: "undo", decision: 8, title: "Drop the old table", reversible: "irreversible" },
    { kind: "undo", decision: 9, title: "Rename the API", reversible: "costly" },
    { kind: "overlap", workspaceId: "w2", files: ["src/b.ts", "db/schema.sql"], decisions: [7, 8] },
    { kind: "failingChecks", pullRequest: 42, names: ["build", "lint"] },
  ]);
  // 닫힌 PR 의 실패한 체크, 쉬운 결정, 확인한 근거만 있는 결정은 줄을 만들지 않는다. 워크스페이스 상태를 아직 읽지 못해도 결정 기록만으로 만든다.
  const closed = [status({ pullRequest: { ...pr, state: "CLOSED" } })];
  assert.deepEqual(mustNotMiss([decision({ status: "waiting" })], closed), []);
  assert.deepEqual(mustNotMiss([assumed], undefined).map((item) => item.kind), ["assumption"]);
  assert.deepEqual(mustNotMiss([], statuses), []);
});

test("a stopped card opens the background first, then what not to miss when there is any, then the question window or the proposals", () => {
  const miss = [{ kind: "assumption" as const, decision: 1, text: "a" }];
  assert.deepEqual(openSections(true, miss), ["background", "mustNotMiss", "questionWindow"]);
  assert.deepEqual(openSections(false, miss), ["background", "mustNotMiss", "proposals"]);
  // 질문 창이 떠 있으면 결정마다의 제안과 대안을 펼치지 않는다. 같은 것을 질문 창이 이미 묻는다.
  assert.deepEqual(openSections(true, []), ["background", "questionWindow"]);
  assert.deepEqual(openSections(false, []), ["background", "proposals"]);
});

test("a stopped card stays folded while the agent is still recording, until its turn ends or a question window opens", () => {
  const recording = [decision({ status: "waiting" }), decision({ status: "waiting" })];
  assert.equal(handedOver(recording, "running", false), false);
  assert.equal(handedOver(recording, "initializing", false), false);
  // 에이전트를 아직 읽지 못했으면 일하는 중으로 본다. 읽은 뒤에 접히면 카드가 바뀐 것처럼 보인다.
  assert.equal(handedOver(recording, null, false), false);
  assert.equal(handedOver(recording, "running", true), true);
  // 서버가 넘긴 결정은 에이전트가 '질문하기'에 답하느라 다시 일해도 펼친 채로 둔다.
  const shown = recording.map((item) => ({ ...item, shownAt: "2026-11-27T10:00:00Z" }));
  assert.equal(handedOver(shown, "running", false), true);
  // 넘긴 뒤 새로 기록한 결정이 있으면 그 턴이 끝날 때까지 다시 접는다.
  assert.equal(handedOver([shown[0]!, decision({ status: "waiting" })], "running", false), false);
  // 넘긴 표시가 없어도 에이전트가 쉬거나 멈췄으면 펼친다(이전 기록, 플러그인 재시작).
  assert.equal(handedOver(recording, "idle", false), true);
  assert.equal(handedOver(recording, "error", false), true);
  assert.equal(handedOver(recording, "closed", false), true);
});

test("card preview: the last assistant reply on one line, and a running agent re-reads at most every 30 seconds", () => {
  const page = {
    error: null,
    entries: [
      { item: { type: "assistant_message", text: "first" } },
      { item: { type: "assistant_message", text: "  last\n reply " } },
      { item: { type: "user_message", text: "next" } },
    ],
  } as unknown as Parameters<typeof lastAssistantText>[0];
  assert.equal(lastAssistantText(page), "last reply");
  // 접힌 글처럼 Markdown 기호 없이 한 줄로 잇는다.
  const markdown = { error: null, entries: [{ item: { type: "assistant_message", text: "Done, **3 tests** pass.\n\n- `src/server.js`: routes\n\n| a | b |\n| - | - |\n| 1 | 2 |" } }] } as unknown as typeof page;
  assert.equal(lastAssistantText(markdown), "Done, 3 tests pass. • src/server.js: routes a · b 1 · 2");
  assert.equal(lastAssistantText({ ...page, error: "gone" } as typeof page), null);
  assert.equal(previewBucket("2026-11-27T10:00:01Z", true), previewBucket("2026-11-27T10:00:29Z", true));
  assert.equal(previewBucket("2026-11-27T10:00:01Z", false), "2026-11-27T10:00:01Z");
});

test("refs carry the host and are reused for the same entity", () => {
  const ref = toAgentRef("host-a", "a1");
  assert.deepEqual({ ...ref }, { kind: "agent", key: JSON.stringify(["host-a", "a1"]), hostId: "host-a", id: "a1" });
  assert.equal(toAgentRef("host-a", "a1"), ref);
  assert.notEqual(toAgentRef("host-b", "a1"), ref);
  assert.equal(toWorkspaceRef("host-a", "a1").kind, "workspace");
});

test("long texts break into one sentence per line", () => {
  assert.equal(
    breakSentences("박스 수 규칙을 어떻게 할까요? 총 팩 수가 있으면 공통입니다. 지금은 첫 번째 안이 반영돼 있습니다(커밋 안 함)."),
    "박스 수 규칙을 어떻게 할까요?\n총 팩 수가 있으면 공통입니다.\n지금은 첫 번째 안이 반영돼 있습니다(커밋 안 함).",
  );
  assert.equal(breakSentences("Ends here.) Next one! \"Quoted.\" Last"), "Ends here.)\nNext one!\n\"Quoted.\"\nLast");
  assert.equal(breakSentences("**Done.** Next _one._ Last"), "**Done.**\nNext _one._\nLast");
  // 뒤에 글자가 바로 붙는 점, 코드, 목록 번호, 줄임말, 말줄임에서는 나누지 않는다.
  assert.equal(breakSentences("BoxRule.FromName reads v1.2 names."), "BoxRule.FromName reads v1.2 names.");
  assert.equal(breakSentences("Run `a. b` now. Then stop."), "Run `a. b` now.\nThen stop.");
  assert.equal(breakSentences("확인했습니다. `dotnet test`를 돌려 주세요."), "확인했습니다.\n`dotnet test`를 돌려 주세요.");
  assert.equal(breakSentences("1. 제품 정보를 고칩니다.\n2. 이름을 고칩니다."), "1. 제품 정보를 고칩니다.\n2. 이름을 고칩니다.");
  assert.equal(breakSentences("The rule gives 1. See #23. Done"), "The rule gives 1.\nSee #23.\nDone");
  assert.equal(breakSentences("Use a flag, e.g. --force. Wait... then go."), "Use a flag, e.g. --force.\nWait... then go.");
  // 이미 있는 줄바꿈과 끝의 마침표는 그대로 둔다.
  assert.equal(breakSentences("첫 줄입니다.\n둘째 줄입니다. "), "첫 줄입니다.\n둘째 줄입니다. ");
});

test("inbox sections: blocked reports wait on me, tasks are mine to do, and only decisions and disputed reports are to review", () => {
  const judgment = (agentId: string, kind: "question" | "idle") => ({
    agentId,
    workspaceId: "w1",
    projectId: "p1",
    evidenceId: `e-${agentId}`,
    at: "2026-01-01T00:00:00.000Z",
    kind,
    question: kind === "question" ? "Which branch?" : null,
    recommendation: kind === "question" ? "main" : null,
    reason: null,
    needsInput: null,
    options: [],
  });
  const disputed = { verdict: "needsPerson" as const, note: "No test run in the conversation", at: "t" };
  const done = report({ agentId: "a5", status: "done" });
  const verified = report({ agentId: "a5", status: "done", review: { verdict: "verified", note: null, at: "t" }, closed: true });
  const wrongPath = report({ agentId: "a7", status: "done", review: disputed });
  const blocked = report({ agentId: "a8", status: "blocked" });
  // 예전에 코디네이터가 needsPerson 으로 검토한 막힌 보고. 막힌 보고라 내 결정 필요에만 있다.
  const oldBlocked = report({ agentId: "a9", status: "blocked", review: disputed });
  const handled = report({ agentId: "a8", status: "blocked", closed: true });
  const task = todo({ agentId: "a5" });
  const state = stateWith({
    decisions: [decision({ agentId: "a1", status: "waiting" }), decision({ agentId: "a2", workspaceId: "w2", status: "unreviewed" })],
    judgments: [judgment("a1", "question"), judgment("a2", "question"), judgment("a3", "question"), judgment("a6", "idle")],
    reports: [done, verified, wrongPath, blocked, oldBlocked, handled],
    todos: [task, todo({ status: "done" })],
  });
  const directory = directoryOf({ a3: { lastError: "boom" } });
  const groups = inboxGroups(state);
  assert.deepEqual(groups.blockedReports.map((item) => item.id), [blocked.id, oldBlocked.id]);
  assert.deepEqual(groups.todos.map((item) => item.id), [task.id]);
  assert.deepEqual(groups.review.map(([workspaceId]) => workspaceId), ["w2"]);
  assert.deepEqual(groups.needsPersonReports.map((item) => item.id), [wrongPath.id]);
  // 검토하지 않은 완료 보고와 닫힌 보고는 어느 구역에도 없다.
  const shown = [...groups.blockedReports, ...groups.needsPersonReports].map((item) => item.id);
  assert.equal(shown.includes(done.id) || shown.includes(verified.id) || shown.includes(handled.id), false);
  // 진행 현황도 같은 기준으로 열을 정한다. 질문 판정과 열린 막힌 보고는 나를 기다리고, 어긋난 보고는 확인할 것이다.
  const marks = agentSignals(state);
  assert.deepEqual([...marks.waiting].sort(), ["a1", "a2", "a3", "a8", "a9"]);
  assert.deepEqual([...marks.review], ["a7"]);
  assert.equal(columnFor("idle", { waiting: marks.waiting.has("a3"), unreviewed: false }), "react");
  assert.equal(columnFor("idle", { waiting: false, unreviewed: marks.review.has("a7") }), "review");
  assert.equal(columnFor("idle", { waiting: marks.waiting.has("a6"), unreviewed: marks.review.has("a6") }), "waiting");
  // a1: 결정 카드 한 장(판정은 겹쳐서 빠짐), a2: 질문 판정 한 장, a3: 에러 카드 한 장(판정은 빠짐), 막힌 보고 두 장.
  assert.equal(reactionCount(state, ["a3"], directory), 5);
  assert.equal(todoCount(state), 1);
  assert.equal(reviewCount(state), 2);
  // 진행 현황의 에이전트 카드는 그 에이전트의 마지막 보고를 보인다. 닫혔어도 보인다.
  assert.equal(latestReport(state, "a5")?.id, verified.id);
  assert.equal(latestReport(state, "a1"), null);
});

test("sub-agent decisions, judgments, reports and tasks stay out of the inbox and the badge", () => {
  const sub = decision({ agentId: "sub", status: "waiting" });
  const own = decision({ agentId: "parent", status: "waiting" });
  const state = stateWith({ decisions: [sub, own], reports: [report({ agentId: "sub", status: "blocked" })] });
  const shown = forPerson(state, new Set(["sub"]));
  assert.deepEqual(inboxGroups(shown).stopped.map(([agentId]) => agentId), ["parent"]);
  assert.equal(inboxGroups(shown).blockedReports.length, 0);
  assert.equal(reactionCount(shown, [], directoryOf({})), 1);
  // 사람이 할 일도 하위 에이전트 것은 올리지 않는다. 부모 것은 내가 할 일에 오르고, 내 결정 필요에는 세지 않는다.
  const t1 = todo({ agentId: "sub" });
  const t2 = todo({ agentId: "parent" });
  const withTodos = forPerson(stateWith({ todos: [t1, t2, todo({ agentId: "parent", status: "done" })] }), new Set(["sub"]));
  assert.deepEqual(inboxGroups(withTodos).todos.map((item) => item.id), [t2.id]);
  assert.equal(todoCount(withTodos), 1);
  assert.equal(reactionCount(withTodos, [], directoryOf({})), 0);
  // 하위 에이전트가 없으면 상태를 그대로 쓴다.
  assert.equal(forPerson(state, new Set()), state);
});

test("destructive commands get flagged even behind sudo, pipes and env vars; ordinary commands do not", () => {
  const flagged = [
    "rm -rf apps/report/.cache && pnpm build",
    "sudo rm file",
    "FOO=1 rm x",
    "/bin/rm -f x",
    "ls | xargs rm",
    "git reset --hard HEAD~1",
    "git clean -fd",
    "git push --force origin feature",
    "git branch -D old",
    "git checkout -- .",
    "git stash drop",
    "find . -name '*.log' -delete",
    'psql -c "DROP TABLE users"',
    'psql -c "DELETE FROM users"',
    "docker system prune -af",
    "kubectl delete pod web",
  ];
  const safe = ["pnpm build", "echo perform", "git reset HEAD", "git push origin main", "git checkout main", "find . -name x", 'psql -c "DELETE FROM users WHERE id=1"', "docker ps", "npm run lint -- --fix"];
  for (const command of flagged) assert.equal(isDestructiveCommand(command), true, command);
  for (const command of safe) assert.equal(isDestructiveCommand(command), false, command);
});

test("error card title: the summary's ask, else the first line of the error cut to 160 characters", () => {
  const summary = { id: "s1", agentId: "a1", workspaceId: "w1", trigger: "error" as const, decisionIds: [], status: "done" as const, at: "now", result: { background: [], ask: " Retry the test. " }, error: null };
  assert.equal(errorHeadline(summary, "API Error: 429"), "Retry the test.");
  assert.equal(errorHeadline({ ...summary, status: "running", result: null }, "\n  API Error: 429\n{json}"), "API Error: 429");
  assert.equal(errorHeadline(null, "x".repeat(200))?.length, 160);
  assert.equal(errorHeadline(null, null), null);
});

test("inbox cards of different kinds line up oldest first; unknown times go last and ties keep their order", () => {
  const items = [
    { id: "decision", at: "2026-11-27T10:12:00Z" },
    { id: "unknown", at: null },
    { id: "error", at: "2026-11-27T09:00:00Z" },
    { id: "question", at: "2026-11-27T10:00:00Z" },
    { id: "permission", at: "2026-11-27T10:12:00Z" },
  ];
  assert.deepEqual(oldestFirstBy(items, (item) => item.at).map((item) => item.id), ["error", "question", "decision", "permission", "unknown"]);
});

test("the waiting time of a permission or error card is when the agent started waiting, not its last activity", () => {
  const facts = factsOf({ pendingPermissions: [permission("t1", "tool")], lastError: null, attentionTimestamp: "2026-11-27T09:00:00Z", updatedAt: "2026-11-27T09:05:00Z" });
  assert.equal(toDirectory(new Map([["a1", facts]])).since.get("a1"), "2026-11-27T09:00:00Z");
  // 기다리는 것이 없는 에이전트는 시각을 남기지 않는다.
  const idle = factsOf({ pendingPermissions: [], lastError: null, updatedAt: "2026-11-27T09:05:00Z" });
  assert.equal(toDirectory(new Map([["a2", idle]])).since.has("a2"), false);
});

test("risk badges: assumption, hard or impossible to undo, blocked or unconfirmed reports", () => {
  const assumed = decision({ evidence: [{ basis: "assumption", text: "a" }] });
  const costly = decision({ reversible: "costly" });
  const never = decision({ reversible: "irreversible" });
  assert.deepEqual(decisionBadges([decision({})]), []);
  assert.deepEqual(decisionBadges([assumed, costly]).map((item) => item.key), ["assumption", "costly"]);
  // 되돌릴 수 없음이 있으면 되돌리기 어려움은 겹쳐 달지 않는다.
  assert.deepEqual(decisionBadges([costly, never]).map((item) => item.key), ["irreversible"]);
  assert.deepEqual(reviewBadges([assumed, decision({ restsOnAssumption: true }), decision({})]), [{ key: "assumptionCount", tone: "warning", count: 2 }]);
  const report = { id: "r1", agentId: "a1", workspaceId: "w1", projectId: "p1", at: "now", status: "done" as const, title: null, summary: "s", evidence: [{ basis: "verified" as const, text: "t" }], files: [], review: null, closed: false, callId: null };
  assert.deepEqual(reportBadges(report), []);
  assert.deepEqual(reportBadges({ ...report, status: "blocked", review: { verdict: "needsPerson", note: null, at: "now" } }).map((item) => item.key), ["blocked", "unverified"]);
});

test("counts: the inbox tab adds my decisions, my tasks and what to review, and the sidebar adds the agents' suggestions too", () => {
  const state = stateWith({
    // 내 결정 필요: 멈춘 결정 한 장과 막힌 보고 한 장. 내가 할 일: 열린 할 일 하나. 확인 필요: 한 워크스페이스의 기록하고 진행한 결정 두 개와
    // 대화와 어긋난 보고 하나. 검토하지 않은 완료 보고는 세지 않는다.
    decisions: [decision({ agentId: "a1", status: "waiting" }), decision({ agentId: "a2", status: "unreviewed" }), decision({ agentId: "a2", status: "unreviewed" })],
    reports: [
      report({ agentId: "a4", status: "blocked" }),
      report({ agentId: "a5", status: "done" }),
      report({ agentId: "a6", status: "done", review: { verdict: "needsPerson", note: null, at: "t" } }),
    ],
    todos: [todo({ title: "secret 등록" }), todo({ status: "done" })],
    requests: [request({ workspaceId: "w1", status: "suggested" }), request({ workspaceId: "w1", status: "queued" }), request({ workspaceId: "w2", status: "suggested" })],
  });
  // 에러로 멈춘 에이전트 한 명.
  const directory = directoryOf({ a3: { lastError: "boom" } });
  assert.equal(reactionCount(state, ["a3"], directory), 3);
  assert.equal(todoCount(state), 1);
  assert.equal(reviewCount(state), 3);
  assert.equal(inboxCount(state, ["a3"], directory), 7);
  assert.equal(suggestionCount(state), 2);
  assert.equal(sidebarCount(state, ["a3"], directory), 9);
  assert.equal(sidebarCount(null, [], directoryOf({})), 0);
});

test("facts answered for the person are listed newest first, at most five, and never counted", () => {
  const fact = (index: number) => ({
    id: `f${index}`,
    agentId: "a1",
    workspaceId: "w1",
    target: { kind: "branch" as const, workspaceId: "w2" },
    text: `answer ${index}`,
    at: `2026-12-01T03:0${index}:00.000Z`,
  });
  const state = stateWith({ facts: [1, 7, 3, 5, 2, 6].map(fact) });
  assert.deepEqual(answeredFacts(state).map((item) => item.id), ["f7", "f6", "f5", "f3", "f2"]);
  assert.deepEqual(answeredFacts(null), []);
  const directory = directoryOf({});
  assert.equal(reactionCount(state, [], directory), 0);
  assert.equal(todoCount(state), 0);
  assert.equal(reviewCount(state), 0);
  assert.equal(inboxCount(state, [], directory), 0);
  assert.equal(sidebarCount(state, [], directory), 0);
});

// 화면에 보일 글자만 꺼낸다. 블록 모양은 그대로 두고 칸 안의 글만 비교하려고 쓴다.
const words = (inline: readonly Inline[]) => plainText(inline);

test("markdown: paragraphs, headings and inline marks become styled runs without their symbols", () => {
  const [heading, paragraph] = parseMarkdown("## Plan\n**Bold** *em* ~~old~~ `a.b` [docs](https://example.com) [local](./x.md)") as [Block, Block];
  assert.deepEqual(heading, { kind: "heading", level: 2, inline: [{ kind: "text", text: "Plan" }] });
  assert.equal(paragraph.kind, "paragraph");
  const inline = (paragraph as Extract<Block, { kind: "paragraph" }>).inline;
  assert.deepEqual(
    inline.filter((node) => node.kind !== "text"),
    [
      { kind: "strong", children: [{ kind: "text", text: "Bold" }] },
      { kind: "em", children: [{ kind: "text", text: "em" }] },
      { kind: "del", children: [{ kind: "text", text: "old" }] },
      { kind: "code", text: "a.b" },
      { kind: "link", href: "https://example.com", children: [{ kind: "text", text: "docs" }] },
    ],
  );
  // 웹 주소가 아닌 링크는 눌러도 갈 곳이 없어 글자만 남는다.
  assert.equal(words(inline), "Bold em old a.b docs local");
});

test("markdown: a line break inside a paragraph stays a line break, and <br> too", () => {
  const [paragraph] = parseMarkdown("first line\nsecond<br>third", { sentences: false }) as [Extract<Block, { kind: "paragraph" }>];
  assert.equal(words(paragraph.inline), "first line\nsecond\nthird");
});

test("markdown: code blocks keep their text exactly, sentences and all", () => {
  assert.deepEqual(parseMarkdown("```ts\nconst a = 1. Then b. **not bold**\n```"), [{ kind: "code", text: "const a = 1. Then b. **not bold**" }]);
});

test("markdown: ordered, unordered, nested and task lists", () => {
  const [ordered, bullets, tasks] = parseMarkdown("3. three\n4. four\n\n- outer\n  - inner\n\n* [ ] open\n* [x] done") as Extract<Block, { kind: "list" }>[];
  assert.equal(ordered!.ordered, true);
  assert.equal(ordered!.start, 3);
  assert.deepEqual(ordered!.items.map((item) => item.blocks), [[{ kind: "paragraph", inline: [{ kind: "text", text: "three" }] }], [{ kind: "paragraph", inline: [{ kind: "text", text: "four" }] }]]);
  assert.equal(bullets!.ordered, false);
  const nested = bullets!.items[0]!.blocks[1] as Extract<Block, { kind: "list" }>;
  assert.equal(nested.kind, "list");
  assert.deepEqual(nested.items[0]!.blocks, [{ kind: "paragraph", inline: [{ kind: "text", text: "inner" }] }]);
  assert.deepEqual(tasks!.items.map((item) => item.checked), [false, true]);
  assert.equal(bullets!.items[0]!.checked, null);
});

test("markdown: blockquotes, rules and tables with their alignment", () => {
  const [quote, rule, table] = parseMarkdown("> quoted\n\n---\n\n| Name | Size |\n|:--|--:|\n| a.ts | 12 |\n| b.ts | 3 |");
  assert.deepEqual(quote, { kind: "quote", blocks: [{ kind: "paragraph", inline: [{ kind: "text", text: "quoted" }] }] });
  assert.deepEqual(rule, { kind: "rule" });
  assert.equal(table!.kind, "table");
  const grid = table as Extract<Block, { kind: "table" }>;
  assert.deepEqual(grid.align, ["left", "right"]);
  assert.deepEqual(grid.header.map(words), ["Name", "Size"]);
  assert.deepEqual(grid.rows.map((row) => row.map(words)), [["a.ts", "12"], ["b.ts", "3"]]);
});

test("markdown: sentences break into lines in paragraphs and list items, never in code, tables or headings", () => {
  const blocks = parseMarkdown("# Title. Still title\n\nFirst one. **Second** one.\n\n- Item a. Item b.\n\n| a. b | c |\n|--|--|\n| d. e | f |\n\n```\nx. y\n```");
  const [heading, paragraph, list, table, code] = blocks as [Extract<Block, { kind: "heading" }>, Extract<Block, { kind: "paragraph" }>, Extract<Block, { kind: "list" }>, Extract<Block, { kind: "table" }>, Extract<Block, { kind: "code" }>];
  assert.equal(words(heading.inline), "Title. Still title");
  // 문장 경계가 굵은 글씨 앞에 걸려도 나눈다.
  assert.equal(words(paragraph.inline), "First one.\nSecond one.");
  assert.equal(words((list.items[0]!.blocks[0] as Extract<Block, { kind: "paragraph" }>).inline), "Item a.\nItem b.");
  assert.deepEqual(table.rows.map((row) => row.map(words)), [["d. e", "f"]]);
  assert.equal(code.text, "x. y");
  // 에이전트가 문단을 나눠 쓴 글은 끄고 그대로 둔다.
  const [plain] = parseMarkdown("One. Two.", { sentences: false }) as [Extract<Block, { kind: "paragraph" }>];
  assert.equal(words(plain.inline), "One. Two.");
});

test("markdown: a lead goes in front of the first paragraph, or on its own line before a list", () => {
  const [first] = parseMarkdown("Assumes **v2**", { lead: "⚠ " }) as [Extract<Block, { kind: "paragraph" }>];
  assert.equal(words(first.inline), "⚠ Assumes v2");
  const [lead, list] = parseMarkdown("- one\n- two", { lead: "A. " });
  assert.deepEqual(lead, { kind: "paragraph", inline: [{ kind: "text", text: "A." }] });
  assert.equal(list!.kind, "list");
});

test("markdown: a collapsed preview shows no markdown symbols", () => {
  const source = [
    "## Result",
    "**Done.** See `src/app.ts` and [the PR](https://example.com/pr/1).",
    "",
    "- [x] tests pass",
    "- lint ~~fails~~ passes",
    "  1. nested step",
    "",
    "> note from the agent",
    "",
    "| File | Lines |",
    "|---|---:|",
    "| a.ts | 12 |",
    "",
    "```bash",
    "npm test",
    "```",
    "",
    "---",
    "end",
  ].join("\n");
  const preview = plainText(previewInline(parseMarkdown(source)));
  for (const symbol of ["**", "~~", "`", "|", "```", "##", "> ", "- ", "---", "[x]", "]("]) {
    assert.equal(preview.includes(symbol), false, `preview shows ${symbol}: ${preview}`);
  }
  // 글은 모두 남고, 목록은 글머리로, 표는 칸 사이 점으로 읽힌다.
  assert.equal(
    preview,
    "Result\nDone.\nSee src/app.ts and the PR.\n☑ tests pass\n• lint fails passes\n1. nested step\nnote from the agent\nFile · Lines\na.ts · 12\nnpm test\nend",
  );
});

test("markdown: a card title reads code and bold without their symbols", () => {
  assert.equal(plainText(parseInlineMarkdown("Run `npm test` in **web**")), "Run npm test in web");
});

test("photos: PNG, JPEG and WebP only, at most 4, 5 MiB each and 12 MiB in all, checked when picked", () => {
  const MiB = 1024 * 1024;
  const file = (name: string, size: number, type = "") => ({ name, size, type });
  // 붙여 넣은 스크린샷은 종류가 비어 오기도 해서 확장자로 본다.
  assert.equal(photoType(file("Screenshot.PNG", 10)), "image/png");
  assert.equal(photoType(file("x", 10, "image/webp")), "image/webp");
  assert.equal(checkPhotos([], [file("a.png", MiB), file("b.jpg", MiB), file("c.webp", MiB), file("d.jpeg", MiB)]), null);
  assert.equal(checkPhotos([], [file("a.gif", 10, "image/gif")]), "format");
  assert.equal(checkPhotos([], [file("notes.txt", 10)]), "format");
  assert.equal(checkPhotos([{ size: 10 }, { size: 10 }, { size: 10 }], [file("a.png", 10), file("b.png", 10)]), "count");
  assert.equal(checkPhotos([], [file("empty.png", 0)]), "size");
  assert.equal(checkPhotos([], [file("big.png", 5 * MiB + 1)]), "size");
  assert.equal(checkPhotos([], [file("max.png", 5 * MiB)]), null);
  assert.equal(checkPhotos([{ size: 5 * MiB }, { size: 5 * MiB }], [file("c.png", 3 * MiB)]), "total");
});

test("a question window answer from the card carries the questions back, like the Paseo app does", () => {
  const questions = [{ header: "#12", question: "Retry on failure?", options: [{ label: "No" }] }];
  const items = [{ question: "Retry on failure?", header: "#12", options: [{ label: "No" }], multiSelect: false, allowOther: true }];
  const response = questionResponse(items, { "Retry on failure?": ["No"] }, {}, { questions });
  // 서버는 header 에 적힌 결정 번호로 어느 결정의 답인지 가린다. questions 가 없으면 header 를 볼 수 없다.
  assert.deepEqual(response, { behavior: "allow", updatedInput: { questions, answers: { "Retry on failure?": "No" } } });
});

function wsEntry(patch: Partial<WorkspaceEntryLike> & { id: string }): WorkspaceEntryLike {
  return {
    projectRootPath: "/Users/cyb/projects/app",
    workspaceDirectory: `/Users/cyb/orca/workspaces/app/${patch.id}`,
    workspaceKind: "worktree",
    gitRuntime: { currentBranch: `branch-${patch.id}` },
    archivingAt: null,
    ...patch,
  };
}

function fakeButtons() {
  const log: string[] = [];
  const live = new Map<string, WorktreeInfo>();
  const register = (info: WorktreeInfo): ButtonHandle => {
    log.push(`add ${info.id} ${worktreeLabel(info)}`);
    live.set(info.id, info);
    return {
      update: (patch) => log.push(`update ${info.id} ${JSON.stringify(patch)}`),
      remove: () => {
        log.push(`remove ${info.id}`);
        live.delete(info.id);
      },
    };
  };
  return { log, live, register };
}

test("worktree label: worktree shows the last folder name, other kinds show local", () => {
  assert.equal(worktreeLabel({ kind: "worktree", directory: "/Users/cyb/orca/workspaces/goldengoose-supabase/rollout" }), "rollout");
  assert.equal(worktreeLabel({ kind: "worktree", directory: "/a/b/rollout/" }), "rollout");
  assert.equal(worktreeLabel({ kind: "worktree", directory: "C:\\work\\trees\\rollout" }), "rollout");
  for (const kind of ["local_checkout", "checkout", "directory"] as const) {
    assert.equal(worktreeLabel({ kind, directory: "/Users/cyb/projects/app" }), "local");
  }
  assert.equal(folderName("/"), "/");
});

test("worktree info: reads the same fields as the app snapshot and drops archiving workspaces", () => {
  assert.deepEqual(toWorktreeInfo(wsEntry({ id: "w1" })), {
    id: "w1",
    directory: "/Users/cyb/orca/workspaces/app/w1",
    branch: "branch-w1",
    kind: "worktree",
  });
  const local = toWorktreeInfo(wsEntry({ id: "w2", workspaceDirectory: undefined, workspaceKind: "local_checkout", gitRuntime: null }));
  assert.deepEqual(local, { id: "w2", directory: "/Users/cyb/projects/app", branch: null, kind: "local_checkout" });
  assert.equal(toWorktreeInfo(wsEntry({ id: "w3", archivingAt: "2026-12-10T00:00:00Z" })), null);
});

test("worktree buttons: one button per workspace, updated in place and removed on archive", () => {
  const { log, live, register } = fakeButtons();
  const sync = createWorktreeButtonSync(register);
  sync.replace([wsEntry({ id: "a" }), wsEntry({ id: "b", workspaceKind: "local_checkout", workspaceDirectory: "/Users/cyb/projects/app" })]);
  assert.deepEqual(log.splice(0), ["add a a", "add b local"]);

  // 같은 목록을 다시 받으면 아무것도 하지 않는다.
  sync.replace([wsEntry({ id: "a" }), wsEntry({ id: "b", workspaceKind: "local_checkout", workspaceDirectory: "/Users/cyb/projects/app" })]);
  assert.deepEqual(log.splice(0), []);

  // 브랜치만 바뀌면 버튼 모양은 그대로이고, 팝오버가 읽는 값만 바뀐다.
  let notified = 0;
  const unsubscribe = sync.subscribe(() => (notified += 1));
  sync.upsert(wsEntry({ id: "a", gitRuntime: { currentBranch: "next" } }));
  assert.deepEqual(log.splice(0), []);
  assert.equal(sync.get("a")?.branch, "next");
  assert.equal(notified, 1);

  // 경로가 바뀌면 label 과 title 을 고친다.
  sync.upsert(wsEntry({ id: "a", workspaceDirectory: "/Users/cyb/orca/workspaces/app/rollout" }));
  assert.deepEqual(log.splice(0), ['update a {"label":"rollout","title":"/Users/cyb/orca/workspaces/app/rollout"}']);

  // 새 워크스페이스는 추가하고, 보관을 시작하거나 목록에서 빠지면 지운다.
  sync.upsert(wsEntry({ id: "c" }));
  sync.upsert(wsEntry({ id: "c", archivingAt: "2026-12-10T00:00:00Z" }));
  sync.remove("b");
  sync.remove("missing");
  assert.deepEqual(log.splice(0), ["add c c", "remove c", "remove b"]);
  assert.deepEqual([...live.keys()], ["a"]);

  // 재연결 스냅샷에 없는 버튼은 지운다.
  sync.replace([wsEntry({ id: "d" })]);
  assert.deepEqual(log.splice(0), ["add d d", "remove a"]);
  unsubscribe();
});

test("worktree buttons: dispose removes every button and ignores later updates", () => {
  const { log, live, register } = fakeButtons();
  const sync = createWorktreeButtonSync(register);
  sync.replace([wsEntry({ id: "a" }), wsEntry({ id: "b" })]);
  log.splice(0);
  sync.dispose();
  assert.deepEqual(log.splice(0).sort(), ["remove a", "remove b"]);
  assert.equal(live.size, 0);
  sync.upsert(wsEntry({ id: "c" }));
  sync.replace([wsEntry({ id: "d" })]);
  sync.dispose();
  assert.deepEqual(log, []);
});

test("worktree button id passes the app's button id check", () => {
  // Paseo 0.20.2 앱의 requireButtonId 와 같은 식이다. 워크스페이스 id(wks_…)를 넣으면 `_` 때문에 거절됐다.
  assert.match(WORKTREE_BUTTON_ID, /^[a-z][a-z0-9-]*$/);
});

test("photo data URL: base64 whose length matches the file size is kept, a cut or non-base64 one is refused", () => {
  const file = { name: "shot.png", type: "image/png", size: 5 };
  assert.deepEqual(decodePhotoDataUrl("data:image/png;base64,aGVsbG8=", file), { mimeType: "image/png", data: "aGVsbG8=" });
  assert.throws(() => decodePhotoDataUrl("data:image/png;base64,aGVs", file), /read/);
  assert.throws(() => decodePhotoDataUrl("data:image/png,hello", file), /read/);
  assert.throws(() => decodePhotoDataUrl("data:image/gif;base64,aGVsbG8=", { ...file, name: "a.gif", type: "image/gif" }), /format/);
});

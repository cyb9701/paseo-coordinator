/// <reference types="node" />

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginNotificationSendInput } from "@getpaseo/plugin/server";
import { EMPTY_STATE, type CoordinatorState, type Decision, type Judgment, type Report, type Todo, type WorkRequest } from "../shared/model";
import { CardNotifier, cardNotification, newCards, stateCards } from "../server/notify";
import { StateStore } from "../server/store";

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
    at: "2026-12-01T00:00:00Z",
    stop: false,
    status: "unreviewed",
    reply: null,
    callId: null,
    shownAt: null,
    ...patch,
  };
}

function judgment(patch: Partial<Judgment>): Judgment {
  seq += 1;
  return { kind: "question", question: "q", recommendation: null, reason: null, needsInput: null, options: [], agentId: "a1", workspaceId: "w1", projectId: "p1", evidenceId: `e${seq}`, at: "t", ...patch };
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
  return { id: `r${seq}`, text: "t", projectId: "p1", workspaceId: "w1", agentId: "a1", source: "agent", status: "suggested", at: "now", sentAt: null, callId: null, imageCount: 0, ...patch };
}

const stateWith = (patch: Partial<CoordinatorState>): CoordinatorState => ({ ...EMPTY_STATE, ...patch });

test("cards: one per agent with stopped decisions, one per workspace to review, and a question folded into the stopped decision", () => {
  const state = stateWith({
    decisions: [
      decision({ agentId: "a1", status: "waiting" }),
      decision({ agentId: "a1", status: "waiting" }),
      decision({ agentId: "a2", workspaceId: "w2", status: "unreviewed" }),
      decision({ agentId: "a3", workspaceId: "w2", status: "unreviewed" }),
      decision({ agentId: "a4", status: "answered" }),
    ],
    judgments: [judgment({ agentId: "a1", evidenceId: "folded" }), judgment({ agentId: "a5", evidenceId: "e-a5" })],
    reports: [report({ id: "blocked", status: "blocked" }), report({ id: "off", review: { verdict: "needsPerson", note: null, at: "t" } }), report({ id: "plain" })],
    todos: [todo({ id: "t-open" }), todo({ id: "t-done", status: "done" })],
    requests: [request({ id: "s1" }), request({ id: "q1", status: "queued", source: "human" })],
  });
  assert.deepEqual(
    [...stateCards(state)].sort(),
    [
      ["decision:a1", "react"],
      ["question:a5:e-a5", "react"],
      ["report:blocked", "react"],
      ["report:off", "review"],
      ["request:s1", "suggestion"],
      ["review:w2", "review"],
      ["todo:t-open", "todo"],
    ].sort(),
  );
});

test("new cards are counted by section in screen order, and cards seen before are not", () => {
  const after = new Map([
    ["request:s1", "suggestion"],
    ["todo:t1", "todo"],
    ["decision:a1", "react"],
    ["todo:t2", "todo"],
  ] as const);
  assert.deepEqual([...newCards(new Set(["todo:t1"]), after)], [["react", 1], ["todo", 1], ["suggestion", 1]]);
  assert.equal(newCards(new Set(after.keys()), after).size, 0);
});

test("notification text follows the app language and opens the coordinator screen", () => {
  const counts = new Map([["react", 1], ["todo", 2]] as const);
  assert.deepEqual(cardNotification(counts, "ko"), { title: "Coordinator", body: "새 카드 3장: 내 결정 필요 1 · 내가 할 일 2", open: { type: "screen", screenId: "main" } });
  assert.equal(cardNotification(new Map([["review", 1]]), null).body, "1 new card: To review 1");
});

test("notifier: cards present at start are not announced, new ones are gathered into one notification, and a card back after closing is new", async () => {
  const store = new StateStore(await mkdtemp(join(tmpdir(), "coord-notify-")));
  await store.update((state) => ({ state: { ...state, todos: [todo({ id: "old" })] }, result: undefined }));
  const sent: PluginNotificationSendInput[] = [];
  const notifier = new CardNotifier(store, async (input) => (sent.push(input), { status: "sent", notificationId: `n${sent.length}` }), 20);
  const stop = notifier.start();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  await settle();
  assert.equal(sent.length, 0);

  // 몇 초 사이에 연달아 생긴 카드는 한 번에 알린다.
  await store.update((state) => ({ state: { ...state, decisions: [decision({ id: "x1", agentId: "a1", status: "waiting" })] }, result: undefined }));
  await store.update((state) => ({ state: { ...state, requests: [request({ id: "s1" })] }, result: undefined }));
  await settle();
  assert.deepEqual(sent.map((item) => item.body), ["2 new cards: Needs my decision 1 · Suggestion 1"]);

  // 이미 있는 카드에 결정이 더해지는 것은 새 카드가 아니다.
  await store.update((state) => ({ state: { ...state, decisions: [...state.decisions, decision({ agentId: "a1", status: "waiting" })] }, result: undefined }));
  await settle();
  assert.equal(sent.length, 1);

  // 답해서 닫힌 뒤 같은 에이전트가 다시 멈추면 새 카드다.
  await store.update((state) => ({ state: { ...state, decisions: state.decisions.map((item) => ({ ...item, status: "answered" as const })) }, result: undefined }));
  await settle();
  await store.update((state) => ({ state: { ...state, decisions: [...state.decisions, decision({ agentId: "a1", status: "waiting" })] }, result: undefined }));
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.body, "1 new card: Needs my decision 1");
  stop();
});

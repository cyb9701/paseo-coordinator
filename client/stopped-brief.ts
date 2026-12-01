import { type Decision, type WorkspaceStatus, decisionTitle } from "../shared/model";
import { isOpenPullRequest } from "../shared/model";

/**
 * 멈춘 결정 카드의 '놓치면 안 되는 것' 한 줄. 모델 없이 기록된 것(결정 기록, git, Paseo 의 PR 상태)으로만 만든다. 예전에는 요약 모델이
 * watchOut 으로 썼는데, 결정 하나에 여덟 줄씩 붙고 기록에 없는 짐작이 섞였다(사용자 결정, 2026-12-01).
 * - assumption: 결정 #n 의 근거 중 확인하지 않은 가정. 에이전트가 쓴 글 그대로다.
 * - undo: 되돌리기 어렵거나 되돌릴 수 없는 결정. 질문 창이 떠 있으면 결정 목록이 접혀 번호만으로는 무엇인지 몰라 제목을 함께 둔다.
 * - overlap: 이 카드의 결정이 바꿀 파일 중 같은 프로젝트의 다른 워크스페이스가 이미 바꾼 것. 머지할 때 충돌하거나 한쪽이 다른 쪽을 덮는다.
 * - failingChecks: 이 워크스페이스의 열린 PR 에서 실패한 체크.
 */
export type MustNotMiss =
  | { kind: "assumption"; decision: number; text: string }
  | { kind: "undo"; decision: number; title: string; reversible: "costly" | "irreversible" }
  | { kind: "overlap"; workspaceId: string; files: string[]; decisions: number[] }
  | { kind: "failingChecks"; pullRequest: number | null; names: string[] };

/**
 * 이 카드의 결정들과 워크스페이스 상태에서 '놓치면 안 되는 것'을 모은다. 순서는 가정, 되돌리기, 겹치는 파일, 실패한 체크다.
 * 겹치는 파일은 이 워크스페이스의 overlaps(양쪽이 이미 바꾼 파일)가 아니라 다른 워크스페이스의 바뀐 파일과 결정의 파일을 맞댄다.
 * 멈춘 결정은 아직 실행 전이라, 이 워크스페이스에서 그 파일을 아직 바꾸지 않았어도 다른 쪽이 바꿨다면 지금 알아야 한다.
 */
export function mustNotMiss(decisions: readonly Decision[], statuses: readonly WorkspaceStatus[] | undefined): MustNotMiss[] {
  const first = decisions[0];
  if (!first) return [];
  const items: MustNotMiss[] = [];
  for (const decision of decisions) {
    for (const item of decision.evidence) {
      if (item.basis === "assumption") items.push({ kind: "assumption", decision: decision.number, text: item.text });
    }
  }
  for (const decision of decisions) {
    if (decision.reversible !== "easy") items.push({ kind: "undo", decision: decision.number, title: decisionTitle(decision), reversible: decision.reversible });
  }
  const mine = statuses?.find((item) => item.workspaceId === first.workspaceId) ?? null;
  const projectId = mine?.projectId ?? first.projectId;
  for (const other of statuses ?? []) {
    if (other.workspaceId === first.workspaceId || other.projectId !== projectId) continue;
    const changed = new Set(other.changedFiles);
    const touching = decisions.filter((decision) => decision.files.some((file) => changed.has(file)));
    if (!touching.length) continue;
    const files = [...new Set(touching.flatMap((decision) => decision.files.filter((file) => changed.has(file))))];
    items.push({ kind: "overlap", workspaceId: other.workspaceId, files, decisions: touching.map((decision) => decision.number) });
  }
  const pr = mine?.pullRequest;
  if (pr && isOpenPullRequest(pr) && pr.checks === "failure") items.push({ kind: "failingChecks", pullRequest: pr.number, names: pr.failedChecks });
  return items;
}

/**
 * 멈춘 결정 카드에 펼쳐 둘 구역과 그 순서(사용자 결정, 2026-12-01: 배경 먼저).
 * - background: 요약 모델이 쓴 배경 두세 줄. 요약이 없거나 도는 중이어도 그 상태와 요약 버튼을 보이므로 늘 있다.
 * - mustNotMiss: 기록에서 만든 놓치면 안 되는 것. 비어 있으면 뺀다.
 * - questionWindow: 에이전트가 질문 창을 띄웠으면 그 질문과 선택지 원문, 그리고 질문 창의 답 버튼.
 * - proposals: 질문 창이 없으면(메시지로 물었으면) 결정마다 제목, 제안 원문, 대안 원문을 고를 수 있게 두고 답 칸을 둔다.
 * 질문 창이 떠 있으면 결정 목록을 펼치지 않는다. 에이전트가 질문 창에 같은 결정을 이미 묻고 있어 같은 내용을 두 번 읽게 된다.
 * 결정 기록 전체(근거, 대안, 파일, diff)는 어느 쪽이든 '원문' 접힘에 있다.
 */
export type StoppedSection = "background" | "mustNotMiss" | "questionWindow" | "proposals";

export function openSections(questionOpen: boolean, misses: readonly MustNotMiss[]): StoppedSection[] {
  const sections: StoppedSection[] = ["background"];
  if (misses.length) sections.push("mustNotMiss");
  sections.push(questionOpen ? "questionWindow" : "proposals");
  return sections;
}

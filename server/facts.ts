import { factMessage } from "../shared/messages";
import type { FactKind, FactTarget, PullRequest, WorkspaceStatus } from "../shared/model";
import type { PaseoApi } from "./paseo-api";
import { type WorkspaceStatusReader, pullRequestOf, watchedEntries } from "./workspace-status";
import type { WorkspaceDirectory, WorkspaceEntry } from "./workspaces";

/**
 * 에이전트의 사실 질문에 서버가 대신 답한다(사용자 결정, 2026-12-01).
 * 예전에는 사람이 다이제스트를 누를 때만 코디네이터가 답을 직접 써서 보냈다(answer_fact). 한 번도 쓰이지 않아 에이전트는 브랜치 이름 하나를
 * 사람이 볼 때까지 기다렸고, 모델이 쓴 값이 틀려도 그대로 갈 수 있었다. 이제 턴마다 도는 코디네이터는 사실의 종류와 대상만 고르고, 값은 여기서 Paseo 와
 * git 에서 새로 읽어 정해진 틀에 넣는다. 모델의 글은 보내는 글에 들어가지 않는다. 읽지 못하면 아무것도 보내지 않고 질문 카드가 된다.
 */

/** 바뀐 파일 목록에 적는 최대 수. 에이전트가 읽을 만큼만 적고 나머지는 수만 적는다. */
const MAX_LISTED_FILES = 100;

/** 코디네이터 프롬프트에 주는 워크스페이스. id 와 이름만 준다. 값을 주면 모델이 그 값을 다른 칸에 옮겨 적을 수 있다. */
export interface FactWorkspace {
  id: string;
  name: string;
  project: string;
}

/** 대답할 때 읽은 워크스페이스 하나. Paseo 워크스페이스 목록에 있는 그대로다. */
export interface WorkspaceReading extends FactWorkspace {
  /** Paseo 의 git 정보. 브랜치에 있지 않거나(detached) Paseo 가 모르면 null. */
  branch: string | null;
  /** Paseo 의 GitHub 정보. 읽지 못했으면 null 이고, 읽었는데 PR 이 없으면 pullRequest 가 null 이다. */
  github: { pullRequest: PullRequest | null; refreshedAt: string } | null;
}

/** 한 번에 읽은 값. composeFact 는 이것만 보고 글을 쓴다. */
export interface FactReading {
  readAt: string;
  workspaces: readonly WorkspaceReading[];
  /** git 으로 읽은 바뀐 파일. 브랜치·PR 만 물으면 git 을 돌리지 않아 비어 있다. */
  statuses: readonly WorkspaceStatus[];
}

/** 물은 에이전트. 그 워크스페이스는 대답에서 'your workspace' 로 밝히고, PR 정보는 물은 때보다 새로워야 쓴다. */
export interface FactAsker {
  workspaceId: string;
  askedAt: string;
}

export function factWorkspace(entry: WorkspaceEntry): FactWorkspace {
  return { id: entry.id, name: entry.title ?? entry.name, project: entry.projectDisplayName };
}

/**
 * Paseo 워크스페이스 항목에서 대답에 쓸 값을 꺼낸다. GitHub 정보가 꺼져 있거나 에러가 났거나 아직 읽지 않았으면 PR 이 없는 것과 구분할 수
 * 없어서 github 를 null 로 둔다.
 */
export function workspaceReading(entry: WorkspaceEntry): WorkspaceReading {
  const github = entry.githubRuntime;
  const refreshedAt = github && github.featuresEnabled !== false && !github.error ? (github.refreshedAt ?? null) : null;
  return {
    ...factWorkspace(entry),
    branch: entry.gitRuntime?.currentBranch ?? null,
    github: refreshedAt ? { pullRequest: pullRequestOf(entry), refreshedAt } : null,
  };
}

function label(workspace: FactWorkspace, asker: FactAsker): string {
  return `workspace "${workspace.name}" (project ${workspace.project}${workspace.id === asker.workspaceId ? ", your workspace" : ""})`;
}

interface Context {
  reading: FactReading;
  asker: FactAsker;
}

interface CatalogEntry<T extends FactTarget> {
  /** 바뀐 파일을 git 으로 읽어야 하는지. 브랜치와 PR 은 Paseo 목록만 읽는다. */
  git: boolean;
  /** 대답 본문. 대상이 없거나 값을 읽지 못했으면 null 이고, 그러면 질문 카드가 된다. */
  body(target: T, context: Context): string | null;
}

/** 사실의 종류마다 읽을 곳과 대답의 틀. 종류를 더하면 FACT_KINDS 와 여기에 한 칸씩 더한다. */
const CATALOG: { [K in FactKind]: CatalogEntry<Extract<FactTarget, { kind: K }>> } = {
  branch: {
    git: false,
    body(target, { reading, asker }) {
      const workspace = reading.workspaces.find((item) => item.id === target.workspaceId);
      if (!workspace?.branch) return null;
      return `Branch of ${label(workspace, asker)}: ${workspace.branch}\nSource: Paseo git info, read ${reading.readAt}.`;
    },
  },
  pullRequest: {
    git: false,
    body(target, { reading, asker }) {
      const workspace = reading.workspaces.find((item) => item.id === target.workspaceId);
      const github = workspace?.github;
      // Paseo 가 GitHub 에서 읽은 때가 에이전트가 물은 때보다 앞이면 그 사이 머지되거나 체크가 끝났을 수 있다. 낡은 값으로 답하지 않는다.
      if (!workspace || !github || !(Date.parse(github.refreshedAt) >= Date.parse(asker.askedAt))) return null;
      const source = `Source: Paseo GitHub info, fetched from GitHub ${github.refreshedAt}, read ${reading.readAt}.`;
      const pr = github.pullRequest;
      if (!pr) return `Pull request of ${label(workspace, asker)}: none\n${source}`;
      return [
        `Pull request of ${label(workspace, asker)}: ${pr.number === null ? "" : `#${pr.number} `}"${pr.title}" ${pr.url}`,
        `State: ${pr.state}, ${pr.isMerged ? "merged" : "not merged"}, ${pr.isDraft ? "draft" : "not a draft"}`,
        `Checks: ${pr.checks ?? "not reported"}${pr.failedChecks.length ? ` (failed: ${pr.failedChecks.join(", ")})` : ""}`,
        `Review decision: ${pr.reviewDecision ?? "none"}`,
        source,
      ].join("\n");
    },
  },
  changedFiles: {
    git: true,
    body(target, { reading, asker }) {
      const workspace = reading.workspaces.find((item) => item.id === target.workspaceId);
      const status = reading.statuses.find((item) => item.workspaceId === target.workspaceId);
      if (!workspace || !status?.base || status.error) return null;
      const files = status.changedFiles;
      const listed = files.slice(0, MAX_LISTED_FILES).map((file) => `- ${file}`);
      if (files.length > MAX_LISTED_FILES) listed.push(`- … and ${files.length - MAX_LISTED_FILES} more`);
      return [`Files changed in ${label(workspace, asker)} compared with ${status.base}: ${files.length}`, ...listed, `Source: git diff against the workspace's base, read ${reading.readAt}.`].join("\n");
    },
  },
  fileChangedBy: {
    git: true,
    body(target, { reading, asker }) {
      // 한 워크스페이스라도 읽지 못하면 '아무도 바꾸지 않았다'가 틀릴 수 있다. 그때는 답하지 않는다.
      if (!reading.statuses.length || reading.statuses.some((status) => !status.base || status.error)) return null;
      // 에이전트는 'api.ts' 처럼 경로의 끝만 쓰기도 한다. 경로가 그 이름으로 끝나는 파일까지 찾고, 찾은 파일은 전체 경로로 적는다.
      const wanted = target.path.replace(/^(\.\/)+/, "");
      const lines: string[] = [];
      for (const status of reading.statuses) {
        const matched = status.changedFiles.filter((file) => file === wanted || file.endsWith(`/${wanted}`));
        if (!matched.length) continue;
        const workspace = reading.workspaces.find((item) => item.id === status.workspaceId);
        if (!workspace) return null;
        lines.push(`- ${label(workspace, asker)}: ${matched.join(", ")}`);
      }
      const what = `"${wanted}" or a path ending in "/${wanted}"`;
      const source = `Source: git diff of each workspace against its base, read ${reading.readAt}.`;
      if (!lines.length) return `No workspace in the watched projects has changed ${what} compared with its base.\n${source}`;
      return [`Workspaces in the watched projects whose changes compared with their base include ${what}:`, ...lines, source].join("\n");
    },
  },
};

function entryOf(target: FactTarget): CatalogEntry<FactTarget> {
  // 표의 칸은 같은 kind 의 대상만 받는다. target.kind 로 꺼낸 칸이므로 대상의 모양이 맞다.
  return CATALOG[target.kind] as CatalogEntry<FactTarget>;
}

/** 에이전트에게 보낼 사실 대답 글 그대로. 대상이 없거나 값을 읽지 못했으면 null 이다. */
export function composeFact(target: FactTarget, reading: FactReading, asker: FactAsker): string | null {
  const body = entryOf(target).body(target, { reading, asker });
  return body === null ? null : factMessage(body);
}

/**
 * 사실의 지금 값을 읽어 보낼 글을 만든다. 대상 워크스페이스가 코디네이터에 준 목록에 없거나 값을 읽지 못하면 null 이고, 그러면 질문 카드가
 * 된다. Paseo 목록은 새로 받고 git 은 캐시와 이미 돌고 있는 읽기를 건너뛴다. 턴보다 오래된 값으로 답하지 않기 위해서다.
 */
export async function readFact(
  paseo: PaseoApi,
  sources: { directory: WorkspaceDirectory; statuses: WorkspaceStatusReader },
  projectIds: readonly string[],
  target: FactTarget,
  listed: readonly FactWorkspace[],
  asker: FactAsker,
): Promise<string | null> {
  if (target.kind !== "fileChangedBy" && !listed.some((item) => item.id === target.workspaceId)) return null;
  const readAt = new Date().toISOString();
  const entries = watchedEntries(await sources.directory.list(paseo, true), projectIds);
  const statuses = entryOf(target).git ? await sources.statuses.read(paseo, projectIds, true) : [];
  return composeFact(target, { readAt, workspaces: entries.map(workspaceReading), statuses }, asker);
}

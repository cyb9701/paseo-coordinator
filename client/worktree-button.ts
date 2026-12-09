// 워크스페이스 헤더의 워크트리 버튼에 들어갈 값과, 워크스페이스 목록을 버튼 등록으로 맞추는 로직이다.
// React 와 Paseo 런타임 없이 시험하려고 .tsx 와 나눴다.

export type WorkspaceKind = "directory" | "local_checkout" | "checkout" | "worktree";

export interface WorktreeInfo {
  id: string;
  directory: string;
  branch: string | null;
  kind: WorkspaceKind;
}

/**
 * client.paseo.workspaces.list 와 workspace_update 가 주는 데몬 descriptor 중 버튼에 쓰는 칸만 적었다.
 * Paseo SDK 의 전체 타입에 묶으면 시험에서 그 모양을 다 만들어야 한다.
 */
export interface WorkspaceEntryLike {
  id: string;
  projectRootPath: string;
  workspaceDirectory?: string;
  workspaceKind: WorkspaceKind;
  gitRuntime?: { currentBranch?: string | null } | null;
  archivingAt?: string | null;
}

/**
 * 앱이 플러그인 워크스페이스 스냅샷을 만들 때와 같은 칸을 읽는다(Paseo 0.20.2 앱 번들:
 * directory = workspaceDirectory, branch = gitRuntime.currentBranch ?? null, kind = workspaceKind).
 * workspaceDirectory 는 프로토콜에서 선택 칸이라 없으면 프로젝트 루트를 쓴다(server/workspaces.ts 의 workspaceDirectoryPath 와 같다).
 * 보관(archive)을 시작한 워크스페이스는 null 이다. 버튼을 지운다.
 */
export function toWorktreeInfo(entry: WorkspaceEntryLike): WorktreeInfo | null {
  if (entry.archivingAt) return null;
  return {
    id: entry.id,
    directory: entry.workspaceDirectory ?? entry.projectRootPath,
    branch: entry.gitRuntime?.currentBranch ?? null,
    kind: entry.workspaceKind,
  };
}

/** 경로의 마지막 폴더 이름. 끝의 구분자는 무시하고, Windows 경로의 `\` 도 구분자로 본다. */
export function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).pop();
  return name || path;
}

/**
 * worktree 만 폴더 이름을 보인다. local_checkout(프로젝트 저장소 자체), checkout(Paseo 가 만들지 않은 git checkout),
 * directory(git 이 아닌 폴더)는 워크트리가 아니라서 `local` 로 묶는다.
 */
export function worktreeLabel(info: Pick<WorktreeInfo, "kind" | "directory">): string {
  return info.kind === "worktree" ? folderName(info.directory) : "local";
}

/**
 * 앱은 버튼 id 를 /^[a-z][a-z0-9-]*$/ 로 검사하고(Paseo 0.20.2 requireButtonId), 중복은 워크스페이스마다 따로 본다.
 * 워크스페이스 id(wks_…)에는 `_` 가 있어 id 에 넣으면 등록이 거절된다. 모든 워크스페이스에 같은 id 를 쓴다.
 */
export const WORKTREE_BUTTON_ID = "worktree";

export interface WorktreePresentation {
  label: string;
  title: string;
}

export function presentWorktree(info: WorktreeInfo): WorktreePresentation {
  return { label: worktreeLabel(info), title: info.directory };
}

export interface ButtonHandle {
  update(patch: Partial<WorktreePresentation>): void;
  remove(): void;
}

export interface WorktreeButtonSync {
  /** 목록 전체를 받았을 때(처음, 재연결). 목록에 없는 워크스페이스의 버튼은 지운다. */
  replace(entries: readonly WorkspaceEntryLike[]): void;
  /** workspace_update 의 upsert. 보관을 시작했으면 지운다. */
  upsert(entry: WorkspaceEntryLike): void;
  /** workspace_update 의 remove. */
  remove(id: string): void;
  get(id: string): WorktreeInfo | undefined;
  /** 팝오버가 열린 채로 브랜치나 경로가 바뀌어도 다시 그리게 한다. */
  subscribe(listener: () => void): () => void;
  /** 플러그인 정리. 모든 버튼을 지우고 이후 호출은 무시한다. */
  dispose(): void;
}

/** register 는 워크스페이스 하나에 버튼 하나를 등록한다. 등록은 이 함수만 하므로 워크스페이스마다 버튼은 하나다. */
export function createWorktreeButtonSync(register: (info: WorktreeInfo) => ButtonHandle): WorktreeButtonSync {
  const buttons = new Map<string, { info: WorktreeInfo; handle: ButtonHandle }>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const put = (info: WorktreeInfo): boolean => {
    const current = buttons.get(info.id);
    if (!current) {
      buttons.set(info.id, { info, handle: register(info) });
      return true;
    }
    if (sameInfo(current.info, info)) return false;
    const before = presentWorktree(current.info);
    const after = presentWorktree(info);
    const patch: Partial<WorktreePresentation> = {};
    if (before.label !== after.label) patch.label = after.label;
    if (before.title !== after.title) patch.title = after.title;
    if (patch.label !== undefined || patch.title !== undefined) current.handle.update(patch);
    current.info = info;
    return true;
  };

  const drop = (id: string): boolean => {
    const current = buttons.get(id);
    if (!current) return false;
    current.handle.remove();
    buttons.delete(id);
    return true;
  };

  return {
    replace(entries) {
      if (disposed) return;
      let changed = false;
      const infos = entries.map(toWorktreeInfo).filter((info): info is WorktreeInfo => info !== null);
      const seen = new Set(infos.map((info) => info.id));
      for (const info of infos) changed = put(info) || changed;
      for (const id of [...buttons.keys()]) if (!seen.has(id)) changed = drop(id) || changed;
      if (changed) notify();
    },
    upsert(entry) {
      if (disposed) return;
      const info = toWorktreeInfo(entry);
      const changed = info ? put(info) : drop(entry.id);
      if (changed) notify();
    },
    remove(id) {
      if (disposed) return;
      if (drop(id)) notify();
    },
    get(id) {
      return buttons.get(id)?.info;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of [...buttons.keys()]) drop(id);
      notify();
      listeners.clear();
    },
  };
}

function sameInfo(a: WorktreeInfo, b: WorktreeInfo): boolean {
  return a.directory === b.directory && a.branch === b.branch && a.kind === b.kind;
}

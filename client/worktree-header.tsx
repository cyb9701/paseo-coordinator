import type { PluginButtonContentProps, PluginClientContext } from "@getpaseo/plugin/client";
import { useCallback, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { FontProvider, useFonts } from "./fonts";
import { useT } from "./i18n";
import { LEADING, SPACE } from "./ui";
import { WORKTREE_BUTTON_ID, type WorktreeButtonSync, type WorkspaceEntryLike, createWorktreeButtonSync, presentWorktree } from "./worktree-button";

// 워크스페이스 헤더 오른쪽에 그 워크스페이스의 워크트리 이름을 보인다. 같은 프로젝트의 워크스페이스 여러 개를 오갈 때
// 지금 어느 폴더에서 일하는지 헤더만 보고 알게 하려는 것이다.
//
// 버튼의 label 과 title 은 React 밖에서 정해야 한다. 플러그인 클라이언트 상태(useWorkspaces)는 React hook 으로만 읽을 수 있어서,
// contribute 에서 쓸 수 있는 client.paseo 로 워크스페이스 목록을 구독한다.

/** 데몬은 한 페이지에 최대 200개를 준다(server/workspaces.ts 와 같다). 정렬은 페이지를 넘기는 사이에 바뀌지 않는 키로 한다. */
const PAGE_LIMIT = 200;
const MAX_PAGES = 20;

type ListResult = Awaited<ReturnType<PluginClientContext["paseo"]["workspaces"]["list"]>>;

function listOptions(cursor?: string) {
  return {
    includeBackground: true,
    filter: { includeBackground: true },
    sort: [
      { key: "project_id" as const, direction: "asc" as const },
      { key: "name" as const, direction: "asc" as const },
    ],
    page: { limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
  };
}

export function registerWorktreeButtons(client: PluginClientContext): () => void {
  const sync = createWorktreeButtonSync((info) => {
    const { label, title } = presentWorktree(info);
    try {
      return client.addHeaderButton({
        id: WORKTREE_BUTTON_ID,
        workspaceId: info.id,
        button: { title, label, icon: "Folder", behavior: { kind: "popover", Content } },
      });
    } catch (error) {
      // 한 워크스페이스의 등록이 거절돼도 나머지 워크스페이스의 버튼은 등록한다.
      console.error(`[paseo-coordinator] worktree header button for ${info.id} was rejected`, error);
      return { update() {}, remove() {} };
    }
  });

  function Content(props: PluginButtonContentProps) {
    return (
      <FontProvider>
        <WorktreePopover {...props} sync={sync} />
      </FontProvider>
    );
  }

  let released = false;
  let stopObserving: (() => void) | undefined;
  let releaseSubscription: (() => void) | undefined;

  // 첫 페이지 뒤의 페이지는 구독 없이 이어 받는다. 구독 스냅샷은 첫 페이지만 담는다.
  const applySnapshot = async (first: ListResult) => {
    const entries: WorkspaceEntryLike[] = [...first.entries];
    let page = first.pageInfo;
    for (let count = 1; count < MAX_PAGES && page?.hasMore && page.nextCursor; count += 1) {
      const next = await client.paseo.workspaces.list(listOptions(page.nextCursor));
      entries.push(...next.entries);
      page = next.pageInfo;
    }
    if (!released) sync.replace(entries);
  };
  const fail = (error: unknown) => console.error("[paseo-coordinator] worktree header buttons: workspace list failed", error);

  void (async () => {
    try {
      const result = await client.paseo.workspaces.list({ ...listOptions(), subscribe: {} });
      const subscription = result.subscription;
      releaseSubscription = () => void subscription.release().catch(() => {});
      if (released) {
        await subscription.release();
        return;
      }
      // snapshot 은 재연결 뒤에 다시 온다. 연결이 끊긴 동안 생기거나 보관된 워크스페이스를 거기서 맞춘다.
      stopObserving = subscription.subscribe({
        snapshot: (snapshot) => void applySnapshot(snapshot).catch(fail),
        update: (message) => {
          if (released || message.type !== "workspace_update") return;
          const payload = message.payload;
          if (payload.kind === "upsert") sync.upsert(payload.workspace);
          else sync.remove(payload.id);
        },
        error: fail,
      });
      await applySnapshot(result);
    } catch (error) {
      fail(error);
    }
  })();

  return () => {
    released = true;
    stopObserving?.();
    releaseSubscription?.();
    sync.dispose();
  };
}

function WorktreePopover({ theme, workspaceId, sync }: PluginButtonContentProps & { sync: WorktreeButtonSync }) {
  const { t } = useT();
  const fonts = useFonts();
  const subscribe = useCallback((listener: () => void) => sync.subscribe(listener), [sync]);
  const info = useSyncExternalStore(subscribe, () => sync.get(workspaceId));
  if (!info) return null;
  const rows: [string, string][] = [
    [t("worktree.path"), info.directory],
    [t("worktree.branch"), info.branch ?? t("worktree.noBranch")],
    [t("worktree.kind"), info.kind],
  ];
  return (
    <View style={{ padding: SPACE.lg, gap: SPACE.md, backgroundColor: theme.colors.surface0 }}>
      {rows.map(([label, value]) => (
        <View key={label} style={{ gap: SPACE.xxs }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fonts.meta, lineHeight: Math.round(fonts.meta * LEADING.meta) }}>{label}</Text>
          {/* 긴 경로도 자르지 않는다. numberOfLines 를 두지 않으면 줄을 바꿔 전부 보인다. */}
          <Text selectable style={{ color: theme.colors.foreground, fontSize: fonts.label, lineHeight: Math.round(fonts.label * LEADING.body) }}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

"use client";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  type MenuController,
} from "@ui-sdk/react/menu";
import { CheckIcon } from "lucide-react";
import { normalizeExternalSourceUrl } from "@/lib/arbok/sidebar-order";
import type { Subscription, SubscriptionFolder } from "./types";

export type SidebarContextMenuPayload =
  | {
      kind: "subscription";
      subId: string;
      bucketKey: string;
      siblingIds: string[];
      fromPinned?: boolean;
    }
  | { kind: "folder"; folderId: string };

interface SidebarContextMenuProps {
  controller: MenuController<SidebarContextMenuPayload>;
  subscriptions: Subscription[];
  folders: SubscriptionFolder[];
  pinnedIds: string[];
  mutedIds: string[];
  collapsedFolders: Record<string, boolean>;
  onTogglePinSubscription: (subId: string) => void;
  onRefreshChannel: (subId: string) => void;
  onMarkChannelAllRead: (subId: string) => void;
  onRequestRenameSubscription: (sub: Subscription) => void;
  onReorderSubscription: (
    bucketKey: string,
    siblingIds: string[],
    subId: string,
    direction: "up" | "down"
  ) => void;
  onMoveSubscriptionToFolder: (subId: string, folderId: string | null) => void;
  onRequestNewFolderAndMove: (sub: Subscription) => void;
  onOpenManageSubscriptions: () => void;
  onToggleMuteSubscription: (subId: string) => void;
  onOpenExternalUrl: (url: string) => void;
  onCopySourceUrl: (url: string) => void;
  onUnsubscribe: (subId: string) => void;
  onToggleFolderCollapsed: (folderId: string) => void;
  onMarkFolderAllRead: (folderId: string) => void;
  onRequestRenameFolder: (folder: SubscriptionFolder) => void;
  onReorderFolder: (folderId: string, direction: "up" | "down") => void;
  onToggleAllFolders: (collapseAll: boolean) => void;
  onDeleteFolder: (folderId: string) => void;
}

function ActionRow({
  value,
  label,
  checked = false,
  destructive = false,
  onSelect,
}: {
  value: string;
  label: string;
  checked?: boolean;
  destructive?: boolean;
  onSelect: () => void;
}) {
  return (
    <MenuItem
      value={value}
      destructive={destructive}
      data-checked={checked ? "true" : undefined}
      onSelect={onSelect}
    >
      <span
        className="inline-flex w-4 shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        {checked && (
          <CheckIcon
            data-testid="menu-item-check"
            className="size-3.5 stroke-[2.5]"
          />
        )}
      </span>
      <span className="truncate">{label}</span>
    </MenuItem>
  );
}

export function SidebarContextMenu(props: SidebarContextMenuProps) {
  const {
    controller,
    subscriptions,
    folders,
    pinnedIds,
    mutedIds,
    collapsedFolders,
  } = props;
  const validFolderIds = new Set(folders.map((f) => f.id));
  const pinnedSet = new Set(pinnedIds);
  const mutedSet = new Set(mutedIds);

  return (
    <Menu controller={controller}>
      <MenuContent<SidebarContextMenuPayload>
        keepMounted
        className="arbok-context-menu"
        aria-label="侧边栏右键菜单"
        collisionPadding={12}
        sideOffset={2}
      >
        {(state) => {
          const payload = state.payload;
          if (!payload) return null;

          if (payload.kind === "folder") {
            const folderIdx = folders.findIndex((f) => f.id === payload.folderId);
            const folder = folderIdx >= 0 ? folders[folderIdx] : undefined;
            if (!folder) return null;

            const isCollapsed = Boolean(collapsedFolders[folder.id]);
            const hasFolderSubs = subscriptions.some(
              (s) => s.folderId === folder.id
            );
            const allExpanded =
              folders.length > 0 && folders.every((f) => !collapsedFolders[f.id]);

            return (
              <>
                <ActionRow value="toggle-collapse" label={isCollapsed ? "展开分组" : "折叠分组"} onSelect={() => props.onToggleFolderCollapsed(folder.id)} />
                {hasFolderSubs && (
                  <ActionRow value="mark-folder-read" label="分组全部标为已读" onSelect={() => props.onMarkFolderAllRead(folder.id)} />
                )}
                <ActionRow value="rename-folder" label="重命名分组…" onSelect={() => props.onRequestRenameFolder(folder)} />
                {folderIdx > 0 && (
                  <ActionRow value="move-folder-up" label="上移分组" onSelect={() => props.onReorderFolder(folder.id, "up")} />
                )}
                {folderIdx < folders.length - 1 && (
                  <ActionRow value="move-folder-down" label="下移分组" onSelect={() => props.onReorderFolder(folder.id, "down")} />
                )}
                <MenuSeparator />
                <ActionRow value="toggle-all-folders" label={allExpanded ? "折叠全部分组" : "展开全部分组"} onSelect={() => props.onToggleAllFolders(allExpanded)} />
                <ActionRow value="delete-folder" label="删除分组（保留订阅）" destructive onSelect={() => props.onDeleteFolder(folder.id)} />
                <MenuSeparator />
                <ActionRow value="manage-folders" label="管理分组…" onSelect={props.onOpenManageSubscriptions} />
              </>
            );
          }

          const sub = subscriptions.find((s) => s.id === payload.subId);
          if (!sub) return null;

          const isPinned = pinnedSet.has(sub.id);
          const isMuted = mutedSet.has(sub.id);
          const idx = payload.siblingIds.indexOf(sub.id);
          const hasValidFolder = Boolean(
            sub.folderId && validFolderIds.has(sub.folderId)
          );
          const externalUrl = normalizeExternalSourceUrl(sub.sourceUrl);

          return (
            <>
              <ActionRow value="toggle-pin" label={isPinned ? "取消星标置顶" : "星标置顶到顶部"} checked={isPinned} onSelect={() => props.onTogglePinSubscription(sub.id)} />
              <MenuSeparator />
              <ActionRow value="refresh-channel" label="立即刷新" onSelect={() => props.onRefreshChannel(sub.id)} />
              <ActionRow value="mark-channel-read" label="全部标为已读" onSelect={() => props.onMarkChannelAllRead(sub.id)} />
              <ActionRow value="rename-sub" label="重命名…" onSelect={() => props.onRequestRenameSubscription(sub)} />
              {idx > 0 && (
                <ActionRow value="move-up" label="上移" onSelect={() => props.onReorderSubscription(payload.bucketKey, payload.siblingIds, sub.id, "up")} />
              )}
              {idx >= 0 && idx < payload.siblingIds.length - 1 && (
                <ActionRow value="move-down" label="下移" onSelect={() => props.onReorderSubscription(payload.bucketKey, payload.siblingIds, sub.id, "down")} />
              )}
              <MenuSeparator />
              {folders.map((folder) => (
                <ActionRow
                  key={folder.id}
                  value={`move-to:${folder.id}`}
                  label={`移至「${folder.name}」`}
                  checked={sub.folderId === folder.id}
                  onSelect={() => props.onMoveSubscriptionToFolder(sub.id, folder.id)}
                />
              ))}
              {hasValidFolder && (
                <ActionRow value="ungroup" label="移出分组" onSelect={() => props.onMoveSubscriptionToFolder(sub.id, null)} />
              )}
              <ActionRow value="new-folder-move" label="新建分组并移入…" onSelect={() => props.onRequestNewFolderAndMove(sub)} />
              <ActionRow value="manage-subs" label="批量管理订阅…" onSelect={props.onOpenManageSubscriptions} />
              <MenuSeparator />
              <ActionRow value="toggle-mute" label={isMuted ? "恢复未读计数" : "静默（不计未读）"} checked={isMuted} onSelect={() => props.onToggleMuteSubscription(sub.id)} />
              {externalUrl && (
                <>
                  <MenuSeparator />
                  <ActionRow value="open-external" label="在浏览器打开主页" onSelect={() => props.onOpenExternalUrl(externalUrl)} />
                  <ActionRow value="copy-source-url" label="复制源链接" onSelect={() => props.onCopySourceUrl(externalUrl)} />
                </>
              )}
              <MenuSeparator />
              <ActionRow value="unsubscribe" label="取消订阅" destructive onSelect={() => props.onUnsubscribe(sub.id)} />
            </>
          );
        }}
      </MenuContent>
    </Menu>
  );
}

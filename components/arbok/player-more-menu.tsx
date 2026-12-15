"use client";

import { useEffect, useRef, useState } from "react";
import {
  CaptionsIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  ListPlusIcon,
  MoreHorizontalIcon,
  QuoteIcon,
  SparklesIcon,
  UserMinusIcon,
} from "lucide-react";
import type { Platform } from "@/components/arbok/types";
import { IconTooltip } from "./icon-tooltip";

interface PlayerMoreMenuProps {
  platform: Platform;
  isRead: boolean;
  inPlayQueue: boolean;
  canUnsubscribe: boolean;
  canGenerateChapters: boolean;
  onToggleQueue: () => void;
  onGrabCurrentQuote: () => void;
  onToggleRead: () => void;
  onOpenExport: () => void;
  onCopyMarkdown: () => void;
  onOpenExportSubtitles: () => void;
  onGenerateChapters: () => void;
  onUnsubscribe: () => void;
  onOpenExternal: () => void;
}

export function PlayerMoreMenu({
  platform,
  isRead,
  inPlayQueue,
  canUnsubscribe,
  canGenerateChapters,
  onToggleQueue,
  onGrabCurrentQuote,
  onToggleRead,
  onOpenExport,
  onCopyMarkdown,
  onOpenExportSubtitles,
  onGenerateChapters,
  onUnsubscribe,
  onOpenExternal,
}: PlayerMoreMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const externalLabel =
    platform === "youtube"
      ? "在 YouTube 打开 (看评论/原片)"
      : platform === "bilibili"
        ? "在哔哩哔哩打开 (看评论/原片)"
        : "在原页面打开";

  const runAndClose = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={rootRef} className="relative shrink-0" data-testid="player-more-menu">
      <IconTooltip label="更多操作">
        <button
          type="button"
          aria-label="更多操作"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ui-border)] bg-[var(--arbok-surface)] text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
        >
          <MoreHorizontalIcon className="size-4" aria-hidden="true" />
        </button>
      </IconTooltip>

      {open && (
        <div
          role="menu"
          aria-label="更多单集操作"
          className="absolute right-0 bottom-full z-50 mb-1.5 w-60 overflow-hidden rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-1.5 shadow-xl backdrop-blur-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onToggleQueue)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <ListPlusIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">
              {inPlayQueue ? "移出播放列表" : "加入播放列表"}
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onGrabCurrentQuote)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <QuoteIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">抓当前金句</span>
            <kbd className="rounded bg-[var(--ui-muted)] px-1.5 py-0.5 font-sans text-[10px] text-[var(--ui-muted-foreground)]">
              S
            </kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onToggleRead)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <CheckIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">{isRead ? "标为未看" : "标为已看"}</span>
          </button>

          <div className="my-1 h-px bg-[var(--ui-border)]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onOpenExport)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <DownloadIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">导出 Markdown 笔记…</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onCopyMarkdown)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <CopyIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">复制 Markdown</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => runAndClose(onOpenExportSubtitles)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
          >
            <CaptionsIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
            <span className="flex-1">导出字幕</span>
          </button>

          {canGenerateChapters && (
            <button
              type="button"
              role="menuitem"
              onClick={() => runAndClose(onGenerateChapters)}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
            >
              <SparklesIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
              <span className="flex-1">AI 划分章节</span>
            </button>
          )}

          {canUnsubscribe && (
            <>
              <div className="my-1 h-px bg-[var(--ui-border)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => runAndClose(onUnsubscribe)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-destructive)] transition-colors hover:bg-red-500/10"
              >
                <UserMinusIcon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="flex-1">取消订阅</span>
              </button>
            </>
          )}

          {platform !== "local" && (
            <>
              <div className="my-1 h-px bg-[var(--ui-border)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => runAndClose(onOpenExternal)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
              >
                <ExternalLinkIcon className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
                <span className="flex-1 truncate">{externalLabel}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

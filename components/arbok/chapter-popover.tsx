"use client";

import { useEffect, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ListIcon,
  Loader2Icon,
  SparklesIcon,
} from "lucide-react";
import { formatTime } from "@/components/arbok/mock-data";
import type { EpisodeChapter } from "@/components/arbok/types";
import { findActiveChapterIndex } from "@/lib/arbok/chapters";

interface ChapterPopoverProps {
  chapters: EpisodeChapter[];
  currentSec: number;
  generating?: boolean;
  canGenerate?: boolean;
  onSeek: (sec: number) => void;
  onGenerateChapters?: () => void;
}

export function ChapterPopover({
  chapters,
  currentSec,
  generating = false,
  canGenerate = true,
  onSeek,
  onGenerateChapters,
}: ChapterPopoverProps) {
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

  if (chapters.length === 0) {
    if (!canGenerate || !onGenerateChapters) return null;
    return (
      <div className="relative shrink-0">
        <button
          type="button"
          disabled={generating}
          onClick={onGenerateChapters}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--ui-border)] bg-[var(--arbok-surface)] px-2.5 text-xs font-medium text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)] disabled:opacity-60"
        >
          {generating ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <SparklesIcon className="size-3.5 text-[var(--arbok-settings-icon-active)]" aria-hidden="true" />
          )}
          <span>{generating ? "AI 划分中…" : "AI 划分章节"}</span>
        </button>
      </div>
    );
  }

  const activeIdx = Math.max(0, findActiveChapterIndex(chapters, currentSec));
  const activeChapter = chapters[activeIdx] ?? chapters[0];

  return (
    <div ref={rootRef} className="relative shrink-0" data-testid="chapter-popover">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`章节导航：${activeChapter.title} (${activeIdx + 1}/${chapters.length})`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 max-w-[260px] items-center gap-1.5 rounded-lg border border-[var(--ui-border)] bg-[var(--arbok-surface)] px-2.5 text-xs text-[var(--ui-foreground)] transition-colors hover:bg-[var(--ui-muted)]"
      >
        <ListIcon
          className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
          aria-hidden="true"
        />
        <span className="min-w-0 truncate font-medium">
          {activeChapter.title}
        </span>
        <span className="tabular-nums shrink-0 rounded bg-[var(--ui-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ui-muted-foreground)]">
          {activeIdx + 1}/{chapters.length}
        </span>
        {open ? (
          <ChevronUpIcon
            className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
            aria-hidden="true"
          />
        ) : (
          <ChevronDownIcon
            className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
            aria-hidden="true"
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="章节列表"
          className="absolute top-full right-0 z-40 mt-1.5 w-[320px] max-w-[85vw] overflow-hidden rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] shadow-xl backdrop-blur-xl"
        >
          <div className="flex items-center justify-between border-b border-[var(--ui-border)] px-3.5 py-2.5">
            <span className="text-xs font-semibold text-[var(--ui-foreground)]">
              章节 ({chapters.length})
            </span>
            {canGenerate && onGenerateChapters && (
              <button
                type="button"
                disabled={generating}
                onClick={() => {
                  onGenerateChapters();
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--ui-muted-foreground)] transition-colors hover:bg-[var(--ui-muted)] hover:text-[var(--ui-foreground)] disabled:opacity-50"
              >
                {generating ? (
                  <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <SparklesIcon className="size-3" aria-hidden="true" />
                )}
                <span>{generating ? "正在划分…" : "AI 重新划分"}</span>
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5">
            {chapters.map((ch, idx) => {
              const isActive = idx === activeIdx;
              return (
                <button
                  key={`${ch.start}-${idx}`}
                  type="button"
                  onClick={() => {
                    onSeek(ch.start);
                    setOpen(false);
                  }}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    isActive
                      ? "bg-[var(--arbok-accent-soft)] text-[var(--arbok-accent-text)]"
                      : "text-[var(--ui-foreground)] hover:bg-[var(--ui-muted)]"
                  }`}
                >
                  <span
                    className={`tabular-nums mt-0.5 w-10 shrink-0 text-[11px] ${
                      isActive
                        ? "font-semibold text-[var(--arbok-accent-text)]"
                        : "text-[var(--ui-muted-foreground)]"
                    }`}
                  >
                    {formatTime(ch.start)}
                  </span>
                  <span className="min-w-0 flex-1 leading-snug font-medium">
                    {ch.title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

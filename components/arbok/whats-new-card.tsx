"use client";

import { SparklesIcon, XIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { getRecentHighlights } from "@/lib/arbok/changelog";

interface WhatsNewCardProps {
  version: string;
  aboveMini?: boolean;
  onOpenChangelog: () => void;
  onDismiss: () => void;
}

export function WhatsNewCard({
  version,
  aboveMini = false,
  onOpenChangelog,
  onDismiss,
}: WhatsNewCardProps) {
  const highlights = getRecentHighlights(version);

  return (
    <aside
      data-testid="whats-new-card"
      role="status"
      aria-label={`已更新到 V${version}`}
      className={`fixed right-5 z-[75] w-[280px] rounded-2xl border border-[var(--ui-border)] bg-[var(--arbok-surface)]/95 p-3.5 text-[var(--ui-foreground)] shadow-2xl backdrop-blur-xl transition-all ${
        aboveMini ? "bottom-[84px]" : "bottom-5"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SparklesIcon
            className="size-3.5 shrink-0 text-[var(--arbok-accent-text)]"
            aria-hidden="true"
          />
          <span className="truncate text-[13px] font-semibold">
            已更新到 V{version}
          </span>
        </div>
        <button
          type="button"
          aria-label="关闭更新提示"
          onClick={onDismiss}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--ui-muted-foreground)] transition-colors hover:bg-[var(--ui-muted)] hover:text-[var(--ui-foreground)]"
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {highlights.length > 0 && (
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {highlights.map((text, idx) => (
            <li
              key={idx}
              className="flex items-start gap-2 text-[11.5px] leading-relaxed text-[var(--ui-muted-foreground)]"
            >
              <span
                aria-hidden="true"
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--arbok-accent-text)]"
              />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex items-center gap-2">
        <Button
          data-variant="solid"
          className="h-7 flex-1 px-2.5 text-xs"
          onClick={onOpenChangelog}
        >
          看看变化
        </Button>
        <Button
          className="h-7 border-transparent bg-transparent px-2.5 text-xs text-[var(--ui-muted-foreground)] hover:bg-[var(--ui-muted)] hover:text-[var(--ui-foreground)]"
          onClick={onDismiss}
        >
          知道了
        </Button>
      </div>
    </aside>
  );
}

"use client";

import { useEffect } from "react";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { CHANGELOG, type ChangelogItemKind } from "@/lib/arbok/changelog";

const KIND_META: Record<
  ChangelogItemKind,
  { label: string; className: string }
> = {
  new: {
    label: "新增",
    className:
      "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
  },
  improve: {
    label: "优化",
    className:
      "bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  },
  fix: {
    label: "修复",
    className:
      "bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  },
};

interface ChangelogModalProps {
  open: boolean;
  currentVersion: string;
  repoUrl?: string;
  pendingVersion?: string | null;
  pendingReady?: boolean;
  pendingNotes?: string | null;
  onClose: () => void;
}

export function ChangelogModal({
  open,
  currentVersion,
  repoUrl = "https://github.com/luqiming19820311/Arbok1",
  pendingVersion,
  pendingReady = false,
  pendingNotes,
  onClose,
}: ChangelogModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const releasesUrl = `${repoUrl.replace(/\/+$/, "")}/releases`;
  const hasExactMatch = CHANGELOG.some((c) => c.version === currentVersion);

  return (
    <div
      data-testid="changelog-modal-backdrop"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        data-testid="changelog-modal"
        role="dialog"
        aria-modal="true"
        aria-label="更新日志"
        className="flex max-h-[82vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-[var(--ui-border)] bg-[var(--ui-background)] text-[var(--ui-foreground)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--ui-border)] px-5 py-3.5">
          <h2 className="text-[15px] font-semibold">更新日志</h2>
          <button
            type="button"
            aria-label="关闭更新日志"
            onClick={onClose}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[var(--ui-muted-foreground)] transition-colors hover:bg-[var(--ui-muted)] hover:text-[var(--ui-foreground)]"
          >
            <XIcon className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {pendingVersion && pendingVersion !== currentVersion && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--ui-foreground)]">
                  即将更新：V{pendingVersion}
                </span>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                  {pendingReady ? "已就绪" : "可更新"}
                </span>
              </div>
              {pendingNotes && (
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                  {pendingNotes}
                </p>
              )}
            </div>
          )}

          {CHANGELOG.map((entry, idx) => {
            const isCurrent =
              entry.version === currentVersion || (!hasExactMatch && idx === 0);
            return (
              <section
                key={entry.version}
                className={`rounded-xl border p-4 ${
                  isCurrent
                    ? "border-[var(--arbok-accent-border)] bg-[var(--arbok-surface)]"
                    : "border-[var(--ui-border)] bg-[var(--arbok-surface)]/75"
                }`}
              >
                <header className="flex items-center gap-2">
                  <span className="tabular-nums text-[15px] font-bold tracking-tight text-[var(--ui-foreground)]">
                    v{entry.version}
                  </span>
                  {isCurrent && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        background: "var(--arbok-accent-soft)",
                        color: "var(--arbok-accent-text)",
                      }}
                    >
                      当前
                    </span>
                  )}
                  <span className="flex-1" />
                  <span className="tabular-nums text-xs text-[var(--ui-muted-foreground)]">
                    {entry.date}
                  </span>
                </header>

                <ul className="mt-3 flex flex-col gap-2">
                  {entry.items.map((item, k) => {
                    const meta = KIND_META[item.kind];
                    return (
                      <li
                        key={k}
                        className="flex items-start gap-2.5 text-[13px] leading-relaxed text-[var(--ui-foreground)]/90"
                      >
                        <span
                          className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${meta.className}`}
                        >
                          {meta.label}
                        </span>
                        <span>{item.text}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ui-border)] px-5 py-3">
          <a
            href={releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--ui-muted-foreground)] transition-colors hover:bg-[var(--ui-muted)] hover:text-[var(--ui-foreground)]"
          >
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
            <span>在 GitHub 查看全部发布</span>
          </a>
          <Button className="h-8 gap-1 px-3 text-xs" onClick={onClose}>
            <XIcon className="size-3.5" aria-hidden="true" />
            <span>关闭</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

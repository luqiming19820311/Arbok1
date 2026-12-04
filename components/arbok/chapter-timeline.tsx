"use client";

import { useMemo, useRef, useState } from "react";
import { formatTime } from "@/components/arbok/mock-data";
import type { EpisodeChapter } from "@/components/arbok/types";
import {
  buildChapterTimelineSpans,
  findActiveChapterIndex,
} from "@/lib/arbok/chapters";

interface ChapterTimelineProps {
  positionSec: number;
  durationSec: number;
  chapters: EpisodeChapter[];
  onSeek: (sec: number) => void;
}

export function ChapterTimeline({
  positionSec,
  durationSec,
  chapters,
  onSeek,
}: ChapterTimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    sec: number;
    pct: number;
    chapterTitle?: string;
  } | null>(null);
  const [draggingSec, setDraggingSec] = useState<number | null>(null);

  const safeDur = Math.max(1, durationSec);
  const effectivePos = Math.max(
    0,
    Math.min(safeDur, draggingSec ?? positionSec)
  );
  const progressPct = Math.max(0, Math.min(100, (effectivePos / safeDur) * 100));

  const spans = useMemo(
    () => buildChapterTimelineSpans(chapters, safeDur),
    [chapters, safeDur]
  );

  const calcSecFromClientX = (clientX: number): { sec: number; pct: number } => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return { sec: 0, pct: 0 };
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return { sec: Math.round(ratio * safeDur), pct: ratio * 100 };
  };

  const resolveChapterTitleAt = (sec: number): string | undefined => {
    if (chapters.length === 0) return undefined;
    const idx = findActiveChapterIndex(chapters, sec);
    return idx >= 0 ? chapters[idx]?.title : undefined;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const { sec, pct } = calcSecFromClientX(e.clientX);
    setDraggingSec(sec);
    setHoverInfo({ sec, pct, chapterTitle: resolveChapterTitleAt(sec) });

    const onMove = (ev: PointerEvent) => {
      const next = calcSecFromClientX(ev.clientX);
      setDraggingSec(next.sec);
      setHoverInfo({
        sec: next.sec,
        pct: next.pct,
        chapterTitle: resolveChapterTitleAt(next.sec),
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const finalVal = calcSecFromClientX(ev.clientX);
      setDraggingSec(null);
      onSeek(finalVal.sec);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      onSeek(Math.min(safeDur, Math.floor(effectivePos + 5)));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      onSeek(Math.max(0, Math.floor(effectivePos - 5)));
    } else if (e.key === "Home") {
      e.preventDefault();
      onSeek(0);
    } else if (e.key === "End") {
      e.preventDefault();
      onSeek(safeDur);
    }
  };

  return (
    <div
      data-testid="chapter-timeline"
      className="mt-4 flex items-center gap-3 select-none"
    >
      <span className="tabular-nums w-11 shrink-0 text-right text-[11px] text-[var(--ui-muted-foreground)]">
        {formatTime(effectivePos)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.floor(safeDur)}
        aria-valuenow={Math.floor(effectivePos)}
        onPointerDown={handlePointerDown}
        onPointerMove={(e) => {
          if (draggingSec !== null) return;
          const next = calcSecFromClientX(e.clientX);
          setHoverInfo({
            sec: next.sec,
            pct: next.pct,
            chapterTitle: resolveChapterTitleAt(next.sec),
          });
        }}
        onPointerLeave={() => {
          if (draggingSec === null) setHoverInfo(null);
        }}
        onKeyDown={handleKeyDown}
        className="group/timeline relative flex h-6 flex-1 cursor-pointer items-center focus:outline-none"
      >
        {hoverInfo && (
          <div
            className="pointer-events-none absolute bottom-full z-30 mb-1.5 max-w-[260px] -translate-x-1/2 truncate rounded-md border border-[var(--ui-border)] bg-[var(--ui-foreground)] px-2 py-1 text-[11px] font-medium text-[var(--ui-background)] shadow-md"
            style={{
              left: `${Math.max(8, Math.min(92, hoverInfo.pct))}%`,
            }}
          >
            <span className="tabular-nums">{formatTime(hoverInfo.sec)}</span>
            {hoverInfo.chapterTitle ? ` · ${hoverInfo.chapterTitle}` : ""}
          </div>
        )}

        <div className="flex h-1.5 w-full items-center gap-[3px] transition-all group-hover/timeline:h-2">
          {spans.map((span, idx) => {
            const segDur = Math.max(0.01, span.end - span.start);
            let fillPct = 0;
            if (effectivePos >= span.end) fillPct = 100;
            else if (effectivePos > span.start) {
              fillPct = ((effectivePos - span.start) / segDur) * 100;
            }
            const isHovered =
              hoverInfo !== null &&
              hoverInfo.sec >= span.start &&
              hoverInfo.sec <= span.end;

            return (
              <div
                key={`${span.start}-${idx}`}
                data-chapter-segment="true"
                className={`relative h-full overflow-hidden rounded-full bg-[var(--ui-border)] transition-transform ${
                  isHovered ? "scale-y-125" : ""
                }`}
                style={{ flexGrow: Math.max(0.5, span.widthPct), flexBasis: 0 }}
              >
                <div
                  className="h-full rounded-full bg-[var(--ui-primary)]"
                  style={{ width: `${fillPct}%` }}
                />
              </div>
            );
          })}
        </div>

        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ui-background)] bg-[var(--ui-primary)] shadow-sm transition-transform group-hover/timeline:scale-125"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      <span className="tabular-nums w-11 shrink-0 text-[11px] text-[var(--ui-muted-foreground)]">
        {formatTime(safeDur)}
      </span>
    </div>
  );
}

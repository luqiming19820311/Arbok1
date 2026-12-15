"use client";

import { useMemo, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { CopyIcon, DownloadIcon, XIcon } from "lucide-react";
import {
  buildSubtitlesExport,
  buildSubtitlesMarkdown,
  type SubtitleExportFormat,
} from "@/lib/arbok/subtitle-export";
import type { TranscriptSegment } from "./types";

interface ExportSubtitlesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  transcript: TranscriptSegment[];
  onCopy: (text: string, format: SubtitleExportFormat) => void;
  onDownload: (text: string, format: SubtitleExportFormat) => void;
}

export function ExportSubtitlesDialog({
  open,
  onOpenChange,
  title,
  transcript,
  onCopy,
  onDownload,
}: ExportSubtitlesDialogProps) {
  const [format, setFormat] = useState<SubtitleExportFormat>("txt");

  const exportedText = useMemo(
    () => buildSubtitlesExport(transcript, format, title),
    [transcript, format, title]
  );

  const markdownText = useMemo(
    () => buildSubtitlesMarkdown(transcript, title),
    [transcript, title]
  );

  const validCount = useMemo(
    () =>
      transcript.filter((seg) => Boolean(seg.orig?.trim() || seg.zh?.trim()))
        .length,
    [transcript]
  );

  const hasBilingual = useMemo(
    () =>
      transcript.some((seg) => {
        const orig = seg.orig?.trim();
        const zh = seg.zh?.trim();
        return Boolean(orig && zh && zh !== orig);
      }),
    [transcript]
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent keepMounted className="arbok-dialog-wide">
        <div className="flex items-center justify-between border-b border-[var(--ui-border)] px-5 py-3.5">
          <div>
            <DialogTitle className="text-[15px] font-semibold text-[var(--ui-foreground)]">
              导出字幕
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-[var(--ui-muted-foreground)]">
              共 {validCount} 条字幕
              {hasBilingual
                ? "（含原文与中文翻译，按识别顺序逐条带时间戳导出）"
                : "（按识别顺序逐条带时间戳导出）"}
              （{title}）
            </DialogDescription>
          </div>
          <DialogClose aria-label="关闭导出字幕预览">
            <XIcon className="size-4" aria-hidden="true" />
          </DialogClose>
        </div>

        <div className="space-y-3 p-5">
          <div
            role="group"
            aria-label="导出字幕格式"
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-muted)] p-1"
          >
            <button
              type="button"
              aria-pressed={format === "txt"}
              onClick={() => setFormat("txt")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                format === "txt"
                  ? "bg-[var(--arbok-surface)] text-[var(--ui-foreground)] shadow-sm"
                  : "text-[var(--ui-muted-foreground)] hover:text-[var(--ui-foreground)]"
              }`}
            >
              原字幕文本 (.txt)
            </button>
            <button
              type="button"
              aria-pressed={format === "srt"}
              onClick={() => setFormat("srt")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                format === "srt"
                  ? "bg-[var(--arbok-surface)] text-[var(--ui-foreground)] shadow-sm"
                  : "text-[var(--ui-muted-foreground)] hover:text-[var(--ui-foreground)]"
              }`}
            >
              SRT 字幕 (.srt)
            </button>
            <button
              type="button"
              aria-pressed={format === "md"}
              onClick={() => setFormat("md")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                format === "md"
                  ? "bg-[var(--arbok-surface)] text-[var(--ui-foreground)] shadow-sm"
                  : "text-[var(--ui-muted-foreground)] hover:text-[var(--ui-foreground)]"
              }`}
            >
              原字幕文本 (.md)
            </button>
          </div>

          <pre
            data-testid="export-subtitles-preview"
            className="tabular-nums max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--ui-border)] bg-[var(--ui-muted)] p-4 text-xs leading-relaxed text-[var(--ui-foreground)] select-text"
          >
            {exportedText}
          </pre>
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--ui-border)] px-5 py-3">
          <DialogClose>关闭预览</DialogClose>
          <Button onClick={() => onDownload(markdownText, "md")}>
            <DownloadIcon className="size-3.5" aria-hidden="true" />
            保存 .md 文件
          </Button>
          {format !== "md" && (
            <Button onClick={() => onDownload(exportedText, format)}>
              <DownloadIcon className="size-3.5" aria-hidden="true" />
              保存 .{format} 文件
            </Button>
          )}
          <Button
            data-variant="solid"
            onClick={() => onCopy(exportedText, format)}
          >
            <CopyIcon className="size-3.5" aria-hidden="true" />
            一键复制全部字幕
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

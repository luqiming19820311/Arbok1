import { formatTime } from "@/components/arbok/mock-data";
import type { TranscriptSegment } from "@/components/arbok/types";

export type SubtitleExportFormat = "txt" | "srt" | "md";

function getSegmentLines(seg: TranscriptSegment): string[] {
  const orig = (seg.orig ?? "").trim();
  const zh = (seg.zh ?? "").trim();

  if (orig && zh && zh !== orig) {
    return [orig, zh];
  }
  if (orig) {
    return [orig];
  }
  if (zh) {
    return [zh];
  }
  return [];
}

export function buildSubtitlesText(transcript: TranscriptSegment[]): string {
  const blocks: string[] = [];

  for (const seg of transcript) {
    const lines = getSegmentLines(seg);
    if (lines.length === 0) continue;

    const ts = formatTime(seg.start);
    blocks.push(
      lines.length > 1 ? `[${ts}] ${lines[0]}\n${lines[1]}` : `[${ts}] ${lines[0]}`
    );
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

export function formatSrtTimestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function buildSubtitlesSrt(transcript: TranscriptSegment[]): string {
  const nonEmptySegments: Array<{ seg: TranscriptSegment; lines: string[] }> = [];

  for (const seg of transcript) {
    const lines = getSegmentLines(seg);
    if (lines.length === 0) continue;
    nonEmptySegments.push({ seg, lines });
  }

  const blocks: string[] = [];
  for (let i = 0; i < nonEmptySegments.length; i++) {
    const { seg, lines } = nonEmptySegments[i];
    const start = Math.max(0, Number.isFinite(seg.start) ? seg.start : 0);
    const nextSeg = nonEmptySegments[i + 1]?.seg;
    const nextStart =
      nextSeg && Number.isFinite(nextSeg.start) ? nextSeg.start : undefined;

    let end = start + 3;
    if (Number.isFinite(seg.end) && seg.end > start) {
      end = seg.end;
    } else if (nextStart !== undefined && nextStart > start) {
      end = nextStart;
    }

    blocks.push(
      `${i + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${lines.join("\n")}`
    );
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

export function buildSubtitlesMarkdown(
  transcript: TranscriptSegment[],
  title?: string
): string {
  const body = buildSubtitlesText(transcript);
  if (!body) return "";
  const heading = title?.trim();
  return heading ? `# ${heading}\n\n${body}` : body;
}

export function buildSubtitlesExport(
  transcript: TranscriptSegment[],
  format: SubtitleExportFormat,
  title?: string
): string {
  if (format === "srt") {
    return buildSubtitlesSrt(transcript);
  }
  if (format === "md") {
    return buildSubtitlesMarkdown(transcript, title);
  }
  return buildSubtitlesText(transcript);
}

export function buildSubtitleExportFilename(
  title: string,
  format: SubtitleExportFormat
): string {
  const base =
    title
      .trim()
      .slice(0, 40)
      .replace(/[\\/:*?"<>|]/g, "")
      .trim() || "subtitles";
  return `${base}-subtitles.${format}`;
}

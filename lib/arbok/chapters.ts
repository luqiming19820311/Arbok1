import type { Episode, EpisodeChapter } from "@/components/arbok/types";

const TS_LINE_RE =
  /^\s*(?:[-*•]\s*)?(?:\[|\()?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\]|\))?\s*(?:[-–—:|·]\s*)?(.+?)\s*$/;

export function parseChaptersFromNotes(
  text: string | undefined,
  durationSec = 0
): EpisodeChapter[] {
  if (!text || !text.trim()) return [];
  const raw: EpisodeChapter[] = [];
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(TS_LINE_RE);
    if (!m) continue;
    const hours = m[1] ? Number.parseInt(m[1], 10) : 0;
    const mins = Number.parseInt(m[2], 10);
    const secs = Number.parseInt(m[3], 10);
    if (mins >= 60 || secs >= 60) continue;
    const start = hours * 3600 + mins * 60 + secs;
    if (durationSec > 0 && start >= durationSec) continue;
    const title = m[4]
      .replace(/\s*\(\d{1,2}:\d{2}(?::\d{2})?\)\s*$/, "")
      .replace(/^[-–—:|·\s]+/, "")
      .trim()
      .slice(0, 140);
    if (!title) continue;
    raw.push({ start, title, source: "notes" });
  }

  raw.sort((a, b) => a.start - b.start);
  const deduped: EpisodeChapter[] = [];
  for (const ch of raw) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(ch.start - prev.start) < 3) continue;
    deduped.push(ch);
  }
  return deduped.length >= 2 ? deduped : [];
}

export function resolveEpisodeChapters(episode: Episode): EpisodeChapter[] {
  if (Array.isArray(episode.chapters) && episode.chapters.length > 0) {
    return [...episode.chapters].sort((a, b) => a.start - b.start);
  }
  if (episode.guide?.timeline && episode.guide.timeline.length >= 2) {
    return episode.guide.timeline
      .map((item) => ({
        start: Math.max(0, Math.round(item.start)),
        title: item.title.trim(),
        source: "guide" as const,
      }))
      .filter((c) => c.title.length > 0)
      .sort((a, b) => a.start - b.start);
  }
  return parseChaptersFromNotes(episode.description, episode.durationSec);
}

export function findActiveChapterIndex(
  chapters: EpisodeChapter[],
  currentSec: number
): number {
  if (chapters.length === 0) return -1;
  let activeIdx = 0;
  for (let i = 0; i < chapters.length; i++) {
    if (currentSec + 0.25 >= chapters[i].start) {
      activeIdx = i;
    } else {
      break;
    }
  }
  return activeIdx;
}

export interface TimelineChapterSpan {
  index: number;
  title: string;
  start: number;
  end: number;
  leftPct: number;
  widthPct: number;
}

export function buildChapterTimelineSpans(
  chapters: EpisodeChapter[],
  durationSec: number
): TimelineChapterSpan[] {
  const safeDur = Math.max(1, durationSec);
  if (chapters.length < 2) {
    return [
      {
        index: 0,
        title: chapters[0]?.title ?? "",
        start: 0,
        end: safeDur,
        leftPct: 0,
        widthPct: 100,
      },
    ];
  }

  const normalized = [...chapters]
    .filter((c) => Number.isFinite(c.start) && c.start >= 0 && c.start < safeDur)
    .sort((a, b) => a.start - b.start);

  if (normalized.length < 2) {
    return [
      {
        index: 0,
        title: normalized[0]?.title ?? "",
        start: 0,
        end: safeDur,
        leftPct: 0,
        widthPct: 100,
      },
    ];
  }

  const spans: TimelineChapterSpan[] = [];
  if (normalized[0].start > 2) {
    spans.push({
      index: -1,
      title: "开场",
      start: 0,
      end: normalized[0].start,
      leftPct: 0,
      widthPct: (normalized[0].start / safeDur) * 100,
    });
  }

  for (let i = 0; i < normalized.length; i++) {
    const start = i === 0 && spans.length === 0 ? 0 : normalized[i].start;
    const nextStart =
      i + 1 < normalized.length ? normalized[i + 1].start : safeDur;
    const end = Math.max(start, Math.min(safeDur, nextStart));
    const widthPct = ((end - start) / safeDur) * 100;
    if (widthPct <= 0) continue;
    spans.push({
      index: i,
      title: normalized[i].title,
      start,
      end,
      leftPct: (start / safeDur) * 100,
      widthPct,
    });
  }

  return spans.length > 0
    ? spans
    : [
        {
          index: 0,
          title: "",
          start: 0,
          end: safeDur,
          leftPct: 0,
          widthPct: 100,
        },
      ];
}

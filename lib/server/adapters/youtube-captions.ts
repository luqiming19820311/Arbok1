import type { TranscriptSegment } from "@/components/arbok/types";
import { parseSrtOrVtt } from "../asr";
import { YT_WEB_UA } from "./youtube-page";

export function parseJson3Subtitles(raw: string): TranscriptSegment[] {
  const data = JSON.parse(raw) as {
    events?: Array<{
      tStartMs?: number;
      dDurationMs?: number;
      segs?: Array<{ utf8?: string }>;
    }>;
  };

  const rawItems: Array<{ start: number; end: number; text: string }> = [];
  for (const ev of data.events ?? []) {
    const text = (ev.segs ?? [])
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const start = Number(((ev.tStartMs ?? 0) / 1000).toFixed(2));
    const end = Number(
      (((ev.tStartMs ?? 0) + (ev.dDurationMs ?? 3000)) / 1000).toFixed(2)
    );
    rawItems.push({ start, end, text });
  }

  /* Group fragmented auto-caption chunks into readable sentences while keeping 100% of words and full duration. */
  const merged: TranscriptSegment[] = [];
  let bufStart = 0;
  let bufEnd = 0;
  let bufText = "";

  const flush = () => {
    const clean = bufText.trim();
    if (!clean) return;
    merged.push({
      id: merged.length + 1,
      start: bufStart,
      end: Math.max(bufEnd, bufStart + 0.5),
      orig: clean,
    });
    bufText = "";
  };

  for (const item of rawItems) {
    if (!bufText) {
      bufStart = item.start;
      bufEnd = item.end;
      bufText = item.text;
    } else {
      const gap = item.start - bufEnd;
      const combined = `${bufText} ${item.text}`;
      const duration = item.end - bufStart;
      const endsSentence = /[.?!。？！]$/.test(bufText);

      if (endsSentence || gap > 2.5 || combined.length > 140 || duration > 10) {
        flush();
        bufStart = item.start;
        bufEnd = item.end;
        bufText = item.text;
      } else {
        bufText = combined;
        bufEnd = Math.max(bufEnd, item.end);
      }
    }
  }
  flush();

  return merged;
}

function parseTimedText(body: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (const [, tag, attrs, content] of body.matchAll(/<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const ms = tag === "p";
    const start = Number(attrs.match(ms ? /\bt="(\d+)"/ : /\bstart="([\d.]+)"/)?.[1]) / (ms ? 1000 : 1);
    const duration = Number(attrs.match(ms ? /\bd="(\d+)"/ : /\bdur="([\d.]+)"/)?.[1]) / (ms ? 1000 : 1);
    const orig = content.replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    if (!orig || !Number.isFinite(start)) continue;
    segments.push({ id: segments.length + 1, start, end: start + (duration || 3), orig });
  }
  return segments;
}

export async function readCaptionTrack(
  url: string,
  fetchImpl: typeof fetch,
  userAgent = YT_WEB_UA,
  parseJson3 = parseJson3Subtitles,
  signal = AbortSignal.timeout(8_000)
): Promise<TranscriptSegment[]> {
  // Keep signed query parameters byte-for-byte intact.
  const base = url.replace(/([?&])fmt=[^&]*&?/, (_, sep) => sep).replace(/[?&]$/, "");
  const urls = /[?&]fmt=/.test(url) ? [url, base] : [url + (url.includes("?") ? "&" : "?") + "fmt=json3", url];
  for (const candidate of urls) {
    if (signal.aborted) break;
    try {
      const res = await fetchImpl(candidate, {
        headers: { "User-Agent": userAgent },
        signal,
      });
      if (res.status === 429) break;
      if (!res.ok) continue;
      const body = (await res.text()).trim();
      if (!body) continue;
      const segments = body.startsWith("{") ? parseJson3(body)
        : body.startsWith("<") ? parseTimedText(body)
        : parseSrtOrVtt(body).map((s, i) => ({ id: i + 1, ...s }));
      if (segments.length) return segments;
    } catch {
      // A stale track or invalid payload must not block other formats or clients.
    }
  }
  return [];
}

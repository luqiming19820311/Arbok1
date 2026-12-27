import type { Episode } from "@/components/arbok/types";
import { listSubscriptions } from "../db";
import { proxyFetch } from "../proxy";
import { parseDurationToSeconds } from "./podcast";
import { YT_WEB_UA } from "./youtube-page";

type Show = Pick<Episode, "title" | "channel">;

// A title match alone cannot distinguish reuploads, clips and earlier episodes.
const verifiedFeeds = new Map([
  ["latentspace", "https://podcast.latent.space/feed.xml"],
]);

function normalize(raw: string) {
  return raw.replace(/&#(?:x[0-9a-f]+|\d+);/gi, " ").replace(/&amp;/g, "&")
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function httpsUrl(raw?: string) {
  if (!raw) return;
  const url = URL.parse(raw.replace(/&amp;/g, "&"));
  if (url?.protocol === "https:" && !url.username && !url.password) return url.href;
}

function findItem(xml: string, videoId: string, title: string) {
  for (const [item] of xml.matchAll(/<item\b[^>]*>[\s\S]*?<\/item>/gi)) {
    if (!item.includes(videoId)) continue;
    const itemTitle = item.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
      ?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
    if (!itemTitle || normalize(itemTitle) !== normalize(title)) continue;
    const videos = item.matchAll(/https:\/\/(?:(?:www\.)?youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{11})(?![\w-])/gi);
    if (![...videos].some(match => match[1] === videoId)) continue;
    const durationSec = parseDurationToSeconds(item.match(/<itunes:duration>([^<]+)</i)?.[1]);
    const audioUrl = httpsUrl(item.match(/<enclosure\b[^>]*\burl=["']([^"']+)/i)?.[1]);
    const captions = [...item.matchAll(/<podcast:transcript\b[^>]*>/gi)]
      .filter(([tag]) => /text\/vtt|\.vtt|\.srt|subrip/i.test(tag))
      .map(([tag]) => httpsUrl(tag.match(/\burl=["']([^"']+)/i)?.[1]))
      .find(Boolean);
    if (audioUrl || captions) return { audioUrl, captions, durationSec };
  }
}

export async function findPublisherEpisode(
  show: Show,
  videoId: string,
  fetchImpl: typeof fetch = proxyFetch,
  signal?: AbortSignal
) {
  const key = normalize(show.channel);
  const feed = verifiedFeeds.get(key) ?? listSubscriptions().find(
    sub => sub.platform === "podcast" && normalize(sub.name) === key
  )?.sourceUrl;
  const url = httpsUrl(feed);
  if (!url) return;
  const timeout = AbortSignal.timeout(12_000);
  try {
    const response = await fetchImpl(url, {
      headers: { "User-Agent": YT_WEB_UA },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) return findItem(await response.text(), videoId, show.title);
  } catch {
    signal?.throwIfAborted();
  }
}

export async function loadPublisherCaptions(
  show: Show, videoId: string, fetchImpl: typeof fetch = proxyFetch
) {
  const item = await findPublisherEpisode(show, videoId, fetchImpl);
  if (!item?.captions) return;
  try {
    const response = await fetchImpl(item.captions, {
      headers: { "User-Agent": YT_WEB_UA }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return;
    const { parseSrtOrVtt } = await import("../asr");
    const transcript = parseSrtOrVtt(await response.text())
      .filter(seg => seg.end > seg.start)
      .map((seg, i) => ({ ...seg, id: i + 1 }));
    if (transcript.length) return { transcript, durationSec: item.durationSec };
  } catch {
    // Continue with the YouTube fallback if the publisher's track is unavailable.
  }
}

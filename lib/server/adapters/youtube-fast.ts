import crypto from "node:crypto";
import type {
  Episode,
  Subscription,
  TranscriptSegment,
} from "@/components/arbok/types";
import { parseSrtOrVtt } from "../asr";
import { proxyFetch } from "../proxy";
import { detectLanguageFromText, formatRelativeDate } from "./podcast";

const YT_WEB_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const YT_CLIENTS = [
  {
    name: "ANDROID",
    version: "20.10.38",
    clientNameId: "3",
    userAgent:
      "com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8) gzip",
    context: {
      client: {
        clientName: "ANDROID",
        clientVersion: "20.10.38",
        androidSdkVersion: 34,
        hl: "en",
        gl: "US",
      },
    },
  },
  {
    name: "IOS",
    version: "20.10.3",
    clientNameId: "5",
    userAgent:
      "com.google.ios.youtube/20.10.3 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X; en_US)",
    context: {
      client: {
        clientName: "IOS",
        clientVersion: "20.10.3",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        hl: "en",
        gl: "US",
      },
    },
  },
];

interface CachedChannelMeta {
  channelId: string;
  title?: string;
  description?: string;
  avatarUrl?: string;
  fetchedAt: number;
}

const channelMetaCache = new Map<string, CachedChannelMeta>();
const CHANNEL_META_TTL_MS = 30 * 60 * 1000;

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .trim();
}

export function extractYouTubeVideoIdFromUrl(url: string): string | null {
  const m = url.match(
    /(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([0-9A-Za-z_-]{11})/i
  );
  return m ? m[1] : null;
}

export function extractYouTubePlaylistId(url: string): string | null {
  try {
    const u = new URL(url);
    const list = u.searchParams.get("list")?.trim();
    if (list && /^[0-9A-Za-z_-]{10,}$/.test(list)) return list;
  } catch {
    const m = url.match(/[?&]list=([0-9A-Za-z_-]{10,})/i);
    if (m) return m[1];
  }
  return null;
}

export function extractDirectChannelId(url: string): string | null {
  const m = url.match(/youtube\.com\/channel\/(UC[0-9A-Za-z_-]{22})/i);
  return m ? m[1] : null;
}

export function extractChannelMetaFromHtml(html: string): {
  channelId: string | null;
  title?: string;
  description?: string;
  avatarUrl?: string;
} {
  // Ordered 3-regex fast path inspired by Subcast (no DOM parser needed)
  const idPatterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/channel\/(UC[0-9A-Za-z_-]{22})["']/i,
    /"externalId"\s*:\s*"(UC[0-9A-Za-z_-]{22})"/,
    /"channelId"\s*:\s*"(UC[0-9A-Za-z_-]{22})"/,
    /\/channel\/(UC[0-9A-Za-z_-]{22})/,
  ];
  let channelId: string | null = null;
  for (const re of idPatterns) {
    const m = html.match(re);
    if (m?.[1]) {
      channelId = m[1];
      break;
    }
  }

  const metaVal = (key: string): string | undefined => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m =
      html.match(
        new RegExp(
          `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
          "i"
        )
      ) ??
      html.match(
        new RegExp(
          `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
          "i"
        )
      );
    return m?.[1] ? decodeHtmlEntities(m[1]) : undefined;
  };

  const rawTitle = metaVal("og:title")?.replace(/\s*-\s*YouTube$/i, "").trim();
  const description = metaVal("og:description") || metaVal("description");
  let avatarUrl = metaVal("og:image");
  if (avatarUrl) {
    avatarUrl = avatarUrl.replace(/=s\d+-c-k/, "=s176-c-k");
  }

  return {
    channelId,
    title: rawTitle || undefined,
    description: description || undefined,
    avatarUrl: avatarUrl || undefined,
  };
}

export interface AtomFeedVideoEntry {
  videoId: string;
  title: string;
  publishedAt?: number;
  dateLabel: string;
  description?: string;
  thumbnail: string;
  durationSec?: number;
}

export interface ParsedYouTubeAtomFeed {
  channelTitle?: string;
  channelId?: string;
  entries: AtomFeedVideoEntry[];
}

export function parseYouTubeAtomFeed(xml: string): ParsedYouTubeAtomFeed {
  const header = xml.split(/<entry[\s>]/i)[0] ?? xml;
  const matchTag = (src: string, tag: string): string => {
    const m = src.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
    return m ? decodeHtmlEntities(m[1]) : "";
  };

  const authorName =
    header.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i)?.[1] ??
    xml.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i)?.[1] ??
    "";
  const rawFeedTitle = matchTag(header, "title")
    .replace(/^Uploads from\s+/i, "")
    .trim();
  const channelTitle =
    decodeHtmlEntities(authorName) ||
    (rawFeedTitle && !/^videos$/i.test(rawFeedTitle) ? rawFeedTitle : "") ||
    undefined;
  const channelId = matchTag(header, "yt:channelId") || undefined;

  const entryBlocks = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  const entries: AtomFeedVideoEntry[] = [];
  const seen = new Set<string>();

  for (const block of entryBlocks) {
    const linkHref = block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] ?? "";
    // Skip YouTube Shorts in Atom feed just like Subcast
    if (/\/shorts\//i.test(linkHref)) continue;

    const videoId =
      matchTag(block, "yt:videoId") ||
      extractYouTubeVideoIdFromUrl(linkHref) ||
      "";
    const title = matchTag(block, "title");
    if (!videoId || !title || seen.has(videoId)) continue;
    seen.add(videoId);

    const publishedRaw = matchTag(block, "published") || matchTag(block, "updated");
    const pubMs = publishedRaw ? Date.parse(publishedRaw) : Number.NaN;
    const description = matchTag(block, "media:description") || undefined;
    const thumbAttr = block.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i)?.[1];
    const thumbnail = thumbAttr
      ? decodeHtmlEntities(thumbAttr)
      : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    entries.push({
      videoId,
      title,
      publishedAt: Number.isNaN(pubMs) ? undefined : pubMs,
      dateLabel: publishedRaw ? formatRelativeDate(publishedRaw) : "近期",
      description,
      thumbnail,
    });
  }

  return { channelTitle, channelId, entries };
}

function parseLengthTextToSec(text?: string): number | undefined {
  if (!text) return undefined;
  const parts = text
    .trim()
    .split(":")
    .map((p) => Number.parseInt(p, 10));
  if (parts.length < 2 || parts.length > 3) return undefined;
  if (parts.some((n) => !Number.isFinite(n))) return undefined;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return undefined;
}

function findClockTextInNode(node: unknown): number | undefined {
  if (typeof node === "string") {
    const trimmed = node.trim();
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      return parseLengthTextToSec(trimmed);
    }
    return undefined;
  }
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findClockTextInNode(item);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  for (const val of Object.values(node as Record<string, unknown>)) {
    const hit = findClockTextInNode(val);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

export function extractVideosFromYtInitialData(html: string): AtomFeedVideoEntry[] {
  const markerIdx = html.indexOf("var ytInitialData = ");
  if (markerIdx < 0) return [];
  const jsonStart = html.indexOf("{", markerIdx);
  if (jsonStart < 0) return [];

  // Extract balanced JSON object quickly
  let depth = 0;
  let inString = false;
  let escaped = false;
  let jsonEnd = -1;
  for (let i = jsonStart; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }
  if (jsonEnd <= jsonStart) return [];

  let root: unknown;
  try {
    root = JSON.parse(html.slice(jsonStart, jsonEnd));
  } catch {
    return [];
  }

  const out: AtomFeedVideoEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (
    videoId: string,
    title: string,
    durationSec?: number
  ) => {
    if (!videoId || videoId.length !== 11 || !title || seen.has(videoId)) return;
    seen.add(videoId);
    out.push({
      videoId,
      title,
      dateLabel: "近期",
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      durationSec:
        typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
          ? durationSec
          : undefined,
    });
  };

  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;

    const pvr = obj.playlistVideoRenderer as Record<string, unknown> | undefined;
    if (pvr && typeof pvr.videoId === "string") {
      const titleRuns = pvr.title as
        | { runs?: Array<{ text?: string }>; simpleText?: string }
        | undefined;
      const title =
        titleRuns?.runs?.map((r) => r.text ?? "").join("").trim() ||
        titleRuns?.simpleText?.trim() ||
        "";
      const lengthSec =
        Number.parseInt(String(pvr.lengthSeconds ?? ""), 10) ||
        findClockTextInNode(pvr.lengthText);
      pushEntry(pvr.videoId, title, lengthSec);
      return;
    }

    const lvm = obj.lockupViewModel as Record<string, unknown> | undefined;
    if (lvm && typeof lvm.contentId === "string" && lvm.contentId.length === 11) {
      const metadata = lvm.metadata as
        | {
            lockupMetadataViewModel?: {
              title?: { content?: string };
            };
          }
        | undefined;
      const title = metadata?.lockupMetadataViewModel?.title?.content?.trim() ?? "";
      const lengthSec = findClockTextInNode(lvm.contentImage);
      pushEntry(lvm.contentId, title, lengthSec);
      return;
    }

    const vr = obj.videoRenderer as Record<string, unknown> | undefined;
    if (vr && typeof vr.videoId === "string") {
      const titleRuns = vr.title as
        | { runs?: Array<{ text?: string }>; simpleText?: string }
        | undefined;
      const title =
        titleRuns?.runs?.map((r) => r.text ?? "").join("").trim() ||
        titleRuns?.simpleText?.trim() ||
        "";
      const lengthSec = findClockTextInNode(vr.lengthText);
      pushEntry(vr.videoId, title, lengthSec);
      return;
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") walk(val);
    }
  };

  walk(root);
  return out;
}

async function fetchTextWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 10_000,
  extraHeaders?: Record<string, string>
): Promise<string | null> {
  try {
    const res = await fetchImpl(url, {
      headers: {
        "User-Agent": YT_WEB_UA,
        "Accept-Language": "en-US,en;q=0.9",
        ...extraHeaders,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function resolveChannelIdViaInnerTube(
  channelUrl: string,
  fetchImpl: typeof fetch
): Promise<string | null> {
  try {
    const res = await fetchImpl(
      "https://www.youtube.com/youtubei/v1/navigation/resolve_url?prettyPrint=false",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": YT_WEB_UA,
        },
        body: JSON.stringify({
          url: channelUrl,
          context: {
            client: {
              clientName: "WEB",
              clientVersion: "2.20250101.00.00",
              hl: "en",
              gl: "US",
            },
          },
        }),
        signal: AbortSignal.timeout(6_000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      endpoint?: { browseEndpoint?: { browseId?: string } };
    };
    const browseId = json?.endpoint?.browseEndpoint?.browseId?.trim();
    if (browseId && /^UC[0-9A-Za-z_-]{22}$/.test(browseId)) {
      return browseId;
    }
    return null;
  } catch {
    return null;
  }
}

export async function parseYouTubeChannelFast(
  rawUrl: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<{ subscription: Subscription; episodes: Episode[] } | null> {
  const fetchImpl = options?.fetchImpl ?? proxyFetch;
  const limit = options?.limit ?? 15;
  const cleanUrl = rawUrl.trim().replace(/\/+$/, "");

  const playlistId = extractYouTubePlaylistId(cleanUrl);
  let channelId = extractDirectChannelId(cleanUrl);
  let channelTitle: string | undefined;
  let channelDesc: string | undefined;
  let channelAvatar: string | undefined;

  if (!playlistId && !channelId) {
    // Strip trailing /videos|/streams|/shorts so canonical channel page returns clean metadata
    const baseChannelUrl = cleanUrl.replace(/\/(videos|streams|shorts|playlists)$/i, "");
    const cacheKey = baseChannelUrl.toLowerCase();
    const cached = channelMetaCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CHANNEL_META_TTL_MS) {
      channelId = cached.channelId;
      channelTitle = cached.title;
      channelDesc = cached.description;
      channelAvatar = cached.avatarUrl;
    } else {
      // Tier 0: InnerTube navigation/resolve_url (~0.5–1.1s, 200-byte JSON vs 2.5MB HTML!)
      channelId = await resolveChannelIdViaInnerTube(baseChannelUrl, fetchImpl);

      // Tier 1 fallback: full channel HTML regex extraction if resolve_url unavailable
      if (!channelId) {
        const html = await fetchTextWithTimeout(baseChannelUrl, fetchImpl, 15_000, {
          Cookie: "CONSENT=YES+cb.20230531-07-p0.en+FX+999; SOCS=CAI",
        });
        if (!html) return null;
        const meta = extractChannelMetaFromHtml(html);
        if (!meta.channelId) return null;
        channelId = meta.channelId;
        channelTitle = meta.title;
        channelDesc = meta.description;
        channelAvatar = meta.avatarUrl;
      }

      channelMetaCache.set(cacheKey, {
        channelId,
        title: channelTitle,
        description: channelDesc,
        avatarUrl: channelAvatar,
        fetchedAt: Date.now(),
      });
    }
  }

  let atomFeed: ParsedYouTubeAtomFeed | null = null;
  let extraPlaylistEntries: AtomFeedVideoEntry[] = [];

  if (playlistId) {
    const xml = await fetchTextWithTimeout(
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`,
      fetchImpl,
      10_000
    );
    if (xml && /<feed[\s>]/i.test(xml)) {
      atomFeed = parseYouTubeAtomFeed(xml);
    }
  } else if (channelId) {
    // Prefer UULF (long-form uploads only) just like Subcast, falling back to channel_id if empty
    const uulfPlaylist = `UULF${channelId.slice(2)}`;
    const uuPlaylist = `UU${channelId.slice(2)}`;

    const atomPromise = (async () => {
      const uulfXml = await fetchTextWithTimeout(
        `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(uulfPlaylist)}`,
        fetchImpl,
        9_000
      );
      if (uulfXml && /<entry[\s>]/i.test(uulfXml)) {
        const parsed = parseYouTubeAtomFeed(uulfXml);
        if (parsed.entries.length > 0) return parsed;
      }
      const ucXml = await fetchTextWithTimeout(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
        fetchImpl,
        9_000
      );
      if (ucXml && /<entry[\s>]/i.test(ucXml)) {
        return parseYouTubeAtomFeed(ucXml);
      }
      return null;
    })();

    // When requesting >15 videos (e.g. refresh up to 60), fetch uploads playlist ytInitialData in parallel!
    const extraPromise =
      limit > 15
        ? fetchTextWithTimeout(
            `https://www.youtube.com/playlist?list=${encodeURIComponent(uuPlaylist)}`,
            fetchImpl,
            9_000
          ).then((html) => (html ? extractVideosFromYtInitialData(html) : []))
        : Promise.resolve([]);

    const [atomRes, extraRes] = await Promise.all([atomPromise, extraPromise]);
    atomFeed = atomRes;
    extraPlaylistEntries = extraRes;
  }

  // Merge Atom entries (which carry exact publishedAt & descriptions) + extra ytInitialData entries (durations & >15 history)
  const mergedMap = new Map<string, AtomFeedVideoEntry>();
  for (const item of atomFeed?.entries ?? []) {
    mergedMap.set(item.videoId, { ...item });
  }
  for (const item of extraPlaylistEntries) {
    const existing = mergedMap.get(item.videoId);
    if (existing) {
      if (!existing.durationSec && item.durationSec) {
        existing.durationSec = item.durationSec;
      }
    } else {
      mergedMap.set(item.videoId, item);
    }
  }

  const finalEntries = Array.from(mergedMap.values()).slice(0, limit);
  if (finalEntries.length === 0) return null;

  const resolvedChannelId = channelId ?? atomFeed?.channelId;
  const finalTitle =
    channelTitle || atomFeed?.channelTitle || "YouTube 频道";
  const normalizedSourceUrl = playlistId
    ? `https://www.youtube.com/playlist?list=${playlistId}`
    : cleanUrl.replace(/\/(videos|streams|shorts|playlists)$/i, "") + "/videos";
  const subId = `sub-yt-${resolvedChannelId ?? playlistId ?? crypto.createHash("sha1").update(normalizedSourceUrl).digest("hex").slice(0, 10)}`;

  const subscription: Subscription = {
    id: subId,
    name: finalTitle,
    platform: "youtube",
    sourceUrl: normalizedSourceUrl,
    externalId: resolvedChannelId ?? playlistId ?? normalizedSourceUrl,
    description: channelDesc,
    coverUrl: channelAvatar ?? finalEntries[0]?.thumbnail,
    gradient: "linear-gradient(135deg, #9f1239 0%, #e11d48 55%, #1e1b4b 100%)",
    shortLabel: finalTitle.slice(0, 3).toUpperCase(),
  };

  const episodes: Episode[] = finalEntries.map((entry) => ({
    id: `ep-yt-${entry.videoId}`,
    subId,
    externalId: entry.videoId,
    platform: "youtube",
    channel: finalTitle,
    title: entry.title,
    description: entry.description,
    coverUrl: entry.thumbnail,
    date: entry.dateLabel,
    publishedAt: entry.publishedAt,
    durationSec: entry.durationSec && entry.durationSec > 0 ? entry.durationSec : 600,
    positionSec: 0,
    mediaType: "video",
    language: detectLanguageFromText(entry.title),
    hasOfficialSub: false,
    isBilingual: false,
    hasAiGuide: false,
    isOffline: false,
    gradient: "linear-gradient(135deg, #1e293b 0%, #312e81 55%, #0f172a 100%)",
    coverKicker: "YOUTUBE",
    coverLabel: finalTitle.slice(0, 8),
    pageUrl: `https://www.youtube.com/watch?v=${entry.videoId}`,
    transcript: [],
    guide: null,
    chat: [],
  }));

  return { subscription, episodes };
}

export async function fetchYouTubeVideoMetaFast(
  videoUrl: string,
  options?: {
    fetchSubtitles?: boolean;
    fetchImpl?: typeof fetch;
    parseJson3?: (raw: string) => TranscriptSegment[];
  }
): Promise<{
  videoId: string;
  title: string;
  channel: string;
  description?: string;
  coverUrl?: string;
  durationSec: number;
  language: "en" | "zh";
  transcript: TranscriptSegment[];
} | null> {
  const videoId = extractYouTubeVideoIdFromUrl(videoUrl);
  if (!videoId) return null;
  const fetchImpl = options?.fetchImpl ?? proxyFetch;

  let bestMeta: {
    title: string;
    channel: string;
    description?: string;
    coverUrl?: string;
    durationSec: number;
    captionTracks: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>;
  } | null = null;

  // Tier 1: Direct InnerTube POST /youtubei/v1/player (ANDROID -> IOS, 8s timeout)
  for (const client of YT_CLIENTS) {
    try {
      const res = await fetchImpl(
        "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": client.userAgent,
            "X-YouTube-Client-Name": client.clientNameId,
            "X-YouTube-Client-Version": client.version,
          },
          body: JSON.stringify({
            videoId,
            context: client.context,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        videoDetails?: {
          title?: string;
          author?: string;
          shortDescription?: string;
          lengthSeconds?: string;
          thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
        };
        captions?: {
          playerCaptionsTracklistRenderer?: {
            captionTracks?: Array<{
              baseUrl?: string;
              languageCode?: string;
              kind?: string;
            }>;
          };
        };
      };

      const vd = json.videoDetails;
      if (!vd?.title) continue;
      const thumbs = vd.thumbnail?.thumbnails ?? [];
      const bestThumb =
        thumbs.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ??
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      const tracks =
        json.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
      const candidate = {
        title: vd.title,
        channel: vd.author || "YouTube",
        description: vd.shortDescription?.trim() || undefined,
        coverUrl: bestThumb,
        durationSec: Number.parseInt(vd.lengthSeconds ?? "0", 10) || 600,
        captionTracks: tracks,
      };
      if (!bestMeta || tracks.length > 0) {
        bestMeta = candidate;
      }
      if (tracks.length > 0) break;
    } catch {
      continue;
    }
  }

  // Tier 2: oEmbed ultra-light fallback (<300ms)
  if (!bestMeta) {
    try {
      const res = await fetchImpl(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${videoId}`
        )}&format=json`,
        { signal: AbortSignal.timeout(6_000) }
      );
      if (res.ok) {
        const oe = (await res.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        if (oe.title) {
          bestMeta = {
            title: oe.title,
            channel: oe.author_name || "YouTube",
            coverUrl:
              oe.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
            durationSec: 600,
            captionTracks: [],
          };
        }
      }
    } catch {
      // ignore
    }
  }

  if (!bestMeta) return null;

  const titleLang = detectLanguageFromText(bestMeta.title);
  let transcript: TranscriptSegment[] = [];
  let language: "en" | "zh" = titleLang;

  if (options?.fetchSubtitles !== false && bestMeta.captionTracks.length > 0) {
    const manual = bestMeta.captionTracks.filter((t) => t.kind !== "asr");
    const asr = bestMeta.captionTracks.filter((t) => t.kind === "asr");
    const prefPrefix = titleLang === "zh" ? ["zh", "en"] : ["en", "zh"];
    const ordered = [...manual, ...asr].sort((a, b) => {
      const aLang = (a.languageCode ?? "").toLowerCase();
      const bLang = (b.languageCode ?? "").toLowerCase();
      const aScore = prefPrefix.findIndex((p) => aLang.startsWith(p));
      const bScore = prefPrefix.findIndex((p) => bLang.startsWith(p));
      return (aScore < 0 ? 9 : aScore) - (bScore < 0 ? 9 : bScore);
    });

    for (const track of ordered.slice(0, 3)) {
      if (!track.baseUrl) continue;
      try {
        const subUrl = track.baseUrl.includes("fmt=")
          ? track.baseUrl
          : `${track.baseUrl}&fmt=json3`;
        const res = await fetchImpl(subUrl, {
          headers: { "User-Agent": YT_WEB_UA },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) continue;
        const body = await res.text();
        const segs =
          body.trim().startsWith("{") && options?.parseJson3
            ? options.parseJson3(body)
            : parseSrtOrVtt(body).map((s, i) => ({ id: i + 1, ...s }));
        if (segs.length > 0) {
          transcript = segs;
          language = (track.languageCode ?? "").toLowerCase().startsWith("zh")
            ? "zh"
            : "en";
          break;
        }
      } catch {
        continue;
      }
    }
  }

  return {
    videoId,
    title: bestMeta.title,
    channel: bestMeta.channel,
    description: bestMeta.description,
    coverUrl: bestMeta.coverUrl,
    durationSec: bestMeta.durationSec,
    language,
    transcript,
  };
}

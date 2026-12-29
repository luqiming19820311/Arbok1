import crypto from "node:crypto";
import type {
  Episode,
  Subscription,
  TranscriptSegment,
} from "@/components/arbok/types";
import { runIsolatedSubprocess } from "../asr";
import { parseJson3Subtitles } from "./youtube-captions";
export { parseJson3Subtitles } from "./youtube-captions";
import { proxyFetch } from "../proxy";
import { detectLanguageFromText, formatRelativeDate } from "./podcast";
import {
  fetchYouTubeVideoMetaFast,
  parseYouTubeChannelFast,
} from "./youtube-fast";

import {
  buildJsRuntimeArgs, buildProxyArgs, fetchBestYouTubeSubtitle, findYtDlp,
  type YtDlpFormat, type YtDlpVideoInfo,
} from "./youtube-dlp";
import { requestSubtitleBrowser } from "./youtube-auth";
import { extractYouTubeVideoIdFromUrl } from "./youtube-page";
import { withYoutubeSession } from "./youtube-session";

function qualityToTargetHeight(quality?: string): number {
  switch (quality) {
    case "4K":
      return 2160;
    case "2K":
      return 1440;
    case "1080P":
      return 1080;
    case "720P":
      return 720;
    case "480P":
      return 480;
    default:
      return 1080;
  }
}

function audioTrackPreferenceScore(f: YtDlpFormat): number {
  let score = (f.language_preference ?? 0) * 10;
  const note = f.format_note ?? "";
  if (/\boriginal\b/i.test(note)) score += 120;
  if (/\bdefault\b/i.test(note)) score += 25;
  if (/\b(dubbed|auto[- ]?dub|translated)\b/i.test(note)) score -= 150;
  return score;
}

export function pickStreamsFromFormats(
  formats: YtDlpFormat[] = [],
  quality?: string
): {
  videoUrl?: string;
  audioUrl?: string;
  hlsManifestUrl?: string;
  videoHeaders?: Record<string, string>;
  audioHeaders?: Record<string, string>;
  hlsHeaders?: Record<string, string>;
} {
  const hlsFormat = formats.find(
    (f) =>
      (f.protocol === "m3u8_native" ||
        f.protocol === "m3u8" ||
        Boolean(f.url?.includes(".m3u8"))) &&
      Boolean(f.manifest_url || f.url)
  );
  const httpFormats = formats.filter(
    (f) =>
      f.url &&
      f.protocol !== "m3u8_native" &&
      f.protocol !== "m3u8" &&
      !f.url.includes(".m3u8")
  );

  const muxedMp4 = httpFormats
    .filter(
      (f) =>
        f.vcodec &&
        f.vcodec !== "none" &&
        f.acodec &&
        f.acodec !== "none" &&
        (f.ext === "mp4" || f.ext === "webm")
    )
    .sort((a, b) => {
      const prefDiff = audioTrackPreferenceScore(b) - audioTrackPreferenceScore(a);
      if (prefDiff !== 0) return prefDiff;
      return (b.height ?? 0) - (a.height ?? 0);
    });

  const targetHeight = qualityToTargetHeight(quality);
  const topMuxedScore = muxedMp4.length > 0 ? audioTrackPreferenceScore(muxedMp4[0]) : 0;
  const preferredMuxed = muxedMp4.filter(
    (f) => audioTrackPreferenceScore(f) >= topMuxedScore - 20
  );
  const bestMuxed =
    preferredMuxed.find((f) => (f.height ?? 0) <= targetHeight) ??
    preferredMuxed[0] ??
    muxedMp4[0];

  const audioOnly = httpFormats
    .filter(
      (f) =>
        (!f.vcodec || f.vcodec === "none") &&
        f.acodec &&
        f.acodec !== "none" &&
        (f.ext === "m4a" || f.ext === "mp4" || f.ext === "webm")
    )
    .sort((a, b) => {
      const prefDiff = audioTrackPreferenceScore(b) - audioTrackPreferenceScore(a);
      if (prefDiff !== 0) return prefDiff;
      const drcDiff = Number(Boolean(a.format_id?.endsWith("-drc"))) - Number(Boolean(b.format_id?.endsWith("-drc")));
      if (drcDiff !== 0) return drcDiff;
      return (b.tbr ?? 0) - (a.tbr ?? 0);
    });

  const chosenAudio = audioOnly[0] ?? bestMuxed;
  return {
    videoUrl: bestMuxed?.url,
    audioUrl: chosenAudio?.url,
    hlsManifestUrl: hlsFormat?.manifest_url ?? hlsFormat?.url,
    videoHeaders: bestMuxed?.http_headers,
    audioHeaders: chosenAudio?.http_headers,
    hlsHeaders: hlsFormat?.http_headers,
  };
}

function parseUploadDateMs(raw?: string, fallbackTs?: number): number | undefined {
  if (raw && raw.length === 8) {
    const ms = Date.parse(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T12:00:00Z`);
    if (!Number.isNaN(ms)) return ms;
  }
  if (typeof fallbackTs === "number" && fallbackTs > 0) {
    return fallbackTs > 1e12 ? fallbackTs : fallbackTs * 1000;
  }
  return undefined;
}

function formatUploadDate(raw?: string): string {
  if (!raw || raw.length !== 8) return "近期";
  const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T00:00:00Z`;
  return formatRelativeDate(iso);
}

export function isYouTubeChannelOrPlaylist(url: string): boolean {
  return /youtube\.com\/(@|channel\/|c\/|user\/|playlist\?)/i.test(url);
}

export function normalizeYouTubeChannelUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (/youtube\.com\/playlist\?/i.test(trimmed)) return trimmed;
  if (/\/(videos|streams|shorts|playlists)$/i.test(trimmed)) return trimmed;
  if (/youtube\.com\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)$/i.test(trimmed)) {
    return `${trimmed}/videos`;
  }
  return trimmed;
}

function flattenYtDlpEntries(entries: YtDlpVideoInfo[] = []): YtDlpVideoInfo[] {
  const out: YtDlpVideoInfo[] = [];
  for (const entry of entries) {
    if (Array.isArray(entry.entries) && entry.entries.length > 0) {
      out.push(...flattenYtDlpEntries(entry.entries));
    } else if (
      entry.id &&
      entry.title &&
      entry._type !== "playlist" &&
      !/^UC[0-9A-Za-z_-]{20,}$/.test(entry.id)
    ) {
      out.push(entry);
    }
  }
  return out;
}

export function isHlsManifestUrl(url?: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return lower.includes(".m3u8") || lower.includes("/manifest/hls");
}

export function parseYouTubeHardExpiry(url?: string): number | null {
  if (!url) return null;
  const match = url.match(/(?:[?&]expire=|\/expire\/)(\d{9,11})/);
  if (!match) return null;
  const expireMs = Number.parseInt(match[1], 10) * 1000;
  if (!Number.isFinite(expireMs) || expireMs <= 0) return null;
  return expireMs;
}

export function parseYouTubeStreamExpiry(url?: string): number {
  const now = Date.now();
  const fallback = now + 4 * 3600 * 1000;
  const expireMs = parseYouTubeHardExpiry(url);
  if (expireMs === null) return fallback;
  if (expireMs <= now) return expireMs;
  // Refresh 20 minutes before YouTube's signed URL expires, never past expireMs itself.
  return Math.min(expireMs, Math.max(now + 60_000, expireMs - 20 * 60 * 1000));
}

export async function resolveYouTubeStreamAndSubtitles(
  videoUrl: string,
  options?: {
    fetchSubtitles?: boolean;
    quality?: string;
    fetchImpl?: typeof fetch;
    needHls?: boolean;
    needDirectVideo?: boolean;
    needAudio?: boolean;
    preferAndroidFallback?: boolean;
    attemptTimeoutMs?: number;
    totalTimeoutMs?: number;
    deadlineMs?: number;
  }
): Promise<{
  videoUrl?: string;
  audioUrl?: string;
  hlsManifestUrl?: string;
  videoHeaders?: Record<string, string>;
  audioHeaders?: Record<string, string>;
  hlsHeaders?: Record<string, string>;
  durationSec: number;
  coverUrl?: string;
  title?: string;
  description?: string;
  channel?: string;
  externalId?: string;
  language?: "en" | "zh";
  transcript: TranscriptSegment[];
  streamExpiresAt: number;
}> {
  const attemptTimeoutMs = options?.attemptTimeoutMs ?? 45_000;
  const totalDeadline =
    options?.deadlineMs !== undefined
      ? options.deadlineMs
      : options?.totalTimeoutMs !== undefined
        ? Date.now() + options.totalTimeoutMs
        : null;
  const nextAttemptTimeout = (): number | null => {
    if (totalDeadline === null) return attemptTimeoutMs;
    const remaining = totalDeadline - Date.now();
    if (remaining <= 1000) return null;
    return Math.min(attemptTimeoutMs, remaining);
  };

  const ytdlp = findYtDlp();
  const baseArgs = [
    "--ignore-config",
    "--dump-single-json",
    "--no-warnings",
    "--no-playlist",
    "--socket-timeout",
    "15",
    "--extractor-retries",
    "1",
    ...buildJsRuntimeArgs(),
    ...buildProxyArgs(),
  ];

  const videoId = extractYouTubeVideoIdFromUrl(videoUrl);
  // Automatic playback may reuse the in-app Arbok YouTube session cookie jar,
  // but must never silently read an external browser's cookie DB (which is scoped
  // solely to manual subtitle/audio transcription per user consent).
  const authTimeoutMs =
    totalDeadline !== null
      ? Math.max(500, Math.min(8_000, totalDeadline - Date.now()))
      : undefined;
  const rawAuth = videoId
    ? authTimeoutMs !== undefined
      ? await requestSubtitleBrowser(videoId, false, false, true, authTimeoutMs)
      : await requestSubtitleBrowser(videoId, false, false, true)
    : undefined;
  const auth = rawAuth && typeof rawAuth === "object" ? rawAuth : undefined;

  let info: YtDlpVideoInfo | null = null;
  const parsedInfos: YtDlpVideoInfo[] = [];
  let streams: {
    videoUrl?: string;
    audioUrl?: string;
    hlsManifestUrl?: string;
    videoHeaders?: Record<string, string>;
    audioHeaders?: Record<string, string>;
    hlsHeaders?: Record<string, string>;
  } = {};
  let usedAuthDefaultClient = false;
  let usedAnonDefaultClient = false;

  const mergeCandidate = (
    parsed: YtDlpVideoInfo,
    candidate: typeof streams,
    preferDirectFromCandidate: boolean
  ) => {
    parsedInfos.push(parsed);
    const hasFormats = Array.isArray(parsed.formats) && parsed.formats.length > 0;
    const topUrl = parsed.url && !isHlsManifestUrl(parsed.url) ? parsed.url : undefined;
    // Never promote yt-dlp's top-level `url` to `videoUrl` when `formats` is present
    // (pickStreamsFromFormats already inspected all formats) or when top-level `vcodec === "none"`.
    const topVideoUrl = !hasFormats && parsed.vcodec !== "none" ? topUrl : undefined;
    const topAudioUrl = !hasFormats && parsed.acodec !== "none" ? topUrl : undefined;
    const candVideo =
      candidate.videoUrl && !isHlsManifestUrl(candidate.videoUrl)
        ? candidate.videoUrl
        : topVideoUrl;
    const candAudio =
      candidate.audioUrl && !isHlsManifestUrl(candidate.audioUrl)
        ? candidate.audioUrl
        : topAudioUrl;
    if (!info && (candidate.hlsManifestUrl || candVideo || candAudio)) {
      info = parsed;
    } else if (candidate.hlsManifestUrl && !streams.hlsManifestUrl) {
      info = parsed;
    }
    const takeCandHls = Boolean(candidate.hlsManifestUrl && !streams.hlsManifestUrl);
    const takeCandVideo = Boolean(candVideo && (preferDirectFromCandidate || !streams.videoUrl));
    const takeCandAudio = Boolean(candAudio && (preferDirectFromCandidate || !streams.audioUrl));
    streams = {
      hlsManifestUrl: takeCandHls ? candidate.hlsManifestUrl : streams.hlsManifestUrl,
      hlsHeaders: takeCandHls ? candidate.hlsHeaders : streams.hlsHeaders,
      videoUrl: takeCandVideo ? candVideo : streams.videoUrl,
      videoHeaders: takeCandVideo
        ? (candidate.videoUrl === candVideo ? candidate.videoHeaders : undefined)
        : streams.videoHeaders,
      audioUrl: takeCandAudio ? candAudio : streams.audioUrl,
      audioHeaders: takeCandAudio
        ? (candidate.audioUrl === candAudio ? candidate.audioHeaders : undefined)
        : streams.audioHeaders,
    };
  };

  const needHls = options?.needHls !== false;
  const needDirectVideo = options?.needDirectVideo !== false;
  const needAudio = options?.needAudio === true;
  const preferAndroidFallback = options?.preferAndroidFallback === true;
  const hasRequiredStreams = () =>
    (!needDirectVideo || Boolean(streams.videoUrl)) &&
    (!needHls || Boolean(streams.hlsManifestUrl)) &&
    (!needAudio || Boolean(streams.audioUrl || streams.videoUrl));
  // When retrying after an upstream 403/410 on a web-session MP4, try the Range-friendly
  // unauthenticated Android client first before falling back to authenticated web clients.
  if (preferAndroidFallback) {
    const timeoutMs = nextAttemptTimeout();
    if (timeoutMs !== null) {
      try {
        const { stdout } = await runIsolatedSubprocess(
          ytdlp,
          ["--extractor-args", "youtube:player_client=android", ...baseArgs, videoUrl],
          { signal: AbortSignal.timeout(timeoutMs) }
        );
        const parsed = JSON.parse(stdout) as YtDlpVideoInfo;
        const candidate = pickStreamsFromFormats(parsed.formats, options?.quality);
        mergeCandidate(parsed, candidate, true);
      } catch {
        // Fall through to normal authenticated/anonymous attempts.
      }
    }
  }
  // When the user has connected an in-app Arbok YouTube account, prefer web_safari/tv/web
  // for 1080P/4K HLS manifests while ensuring we also discover a direct MP4/audio fallback
  // (for offline downloads and non-HLS playback).
  if (auth && !hasRequiredStreams()) {
    const authAttempts: string[][] = [
      ["--extractor-args", "youtube:player_client=web_safari,tv,web"],
      [],
    ];
    for (const extraArgs of authAttempts) {
      const timeoutMs = nextAttemptTimeout();
      if (timeoutMs === null) break;
      try {
        const { stdout } = await withYoutubeSession(auth, (authArgs) =>
          runIsolatedSubprocess(ytdlp, [...baseArgs, ...extraArgs, ...authArgs, videoUrl], {
            signal: AbortSignal.timeout(timeoutMs),
          })
        );
        const parsed = JSON.parse(stdout) as YtDlpVideoInfo;
        const candidate = pickStreamsFromFormats(parsed.formats, options?.quality);
        if (extraArgs.length === 0) usedAuthDefaultClient = true;
        mergeCandidate(parsed, candidate, true);
        if (hasRequiredStreams()) {
          break;
        }
      } catch {
        // Try next authenticated client configuration.
      }
    }
  }

  /* Prefer YouTube android client for Range-friendly MP4 fallback when unauthenticated
   * (or when authenticated clients lacked a direct videoUrl), while still
   * discovering 1080P/4K HLS manifests via tv/web_safari/mweb if not yet found. */
  if (!info || !hasRequiredStreams()) {
    const anonAttempts: string[][] = [];
    if ((needDirectVideo && !streams.videoUrl) || (needAudio && !streams.audioUrl && !streams.videoUrl)) {
      anonAttempts.push(["--extractor-args", "youtube:player_client=android"]);
    }
    if (
      (needDirectVideo && !streams.videoUrl) ||
      (needAudio && !streams.audioUrl && !streams.videoUrl) ||
      (needHls && !streams.hlsManifestUrl)
    ) {
      anonAttempts.push(["--extractor-args", "youtube:player_client=tv,web_safari,mweb"]);
    }
    for (const extraArgs of anonAttempts) {
      const timeoutMs = nextAttemptTimeout();
      if (timeoutMs === null) break;
      try {
        const { stdout } = await runIsolatedSubprocess(
          ytdlp,
          [...extraArgs, ...baseArgs, videoUrl],
          { signal: AbortSignal.timeout(timeoutMs) }
        );
        const parsed = JSON.parse(stdout) as YtDlpVideoInfo;
        const candidate = pickStreamsFromFormats(parsed.formats, options?.quality);
        mergeCandidate(parsed, candidate, false);
        if (hasRequiredStreams()) {
          break;
        }
      } catch {
        // Try next anonymous client configuration.
      }
    }
  }

  if (
    !info ||
    (!usedAnonDefaultClient && !hasRequiredStreams())
  ) {
    const timeoutMs = nextAttemptTimeout();
    if (timeoutMs !== null) {
      try {
        const { stdout } = await runIsolatedSubprocess(
          ytdlp,
          [...baseArgs, videoUrl],
          { signal: AbortSignal.timeout(timeoutMs) }
        );
        const parsed = JSON.parse(stdout) as YtDlpVideoInfo;
        const candidate = pickStreamsFromFormats(parsed.formats, options?.quality);
        mergeCandidate(parsed, candidate, !streams.videoUrl);
        if (!info) info = parsed;
        usedAnonDefaultClient = true;
      } catch (err) {
        if (!info) throw err;
      }
    }
  }

  if (!info) {
    throw new Error("YouTube 媒体流解析超时，请检查代理或稍后重试");
  }

  let subResult: { segments: TranscriptSegment[]; language: "en" | "zh" } = {
    segments: [],
    language: detectLanguageFromText(info.title ?? ""),
  };
  if (options?.fetchSubtitles !== false) {
    const uniqueInfos: YtDlpVideoInfo[] = [];
    const seenInfos = new Set<YtDlpVideoInfo>();
    for (const candidateInfo of [info, ...parsedInfos]) {
      if (!candidateInfo || seenInfos.has(candidateInfo)) continue;
      seenInfos.add(candidateInfo);
      uniqueInfos.push(candidateInfo);
    }
    // Prefer manual subtitles from any attempt before falling back to auto-generated captions.
    for (const candidateInfo of uniqueInfos) {
      if (!candidateInfo.subtitles || Object.keys(candidateInfo.subtitles).length === 0) continue;
      const res = await fetchBestYouTubeSubtitle(
        { ...candidateInfo, automatic_captions: undefined },
        options?.fetchImpl ?? proxyFetch
      );
      if (res.segments.length > 0) {
        subResult = res;
        break;
      }
    }
    if (subResult.segments.length === 0) {
      for (const candidateInfo of uniqueInfos) {
        const res = await fetchBestYouTubeSubtitle(
          candidateInfo,
          options?.fetchImpl ?? proxyFetch
        );
        if (res.segments.length > 0) {
          subResult = res;
          break;
        }
      }
    }
  }

  if (options?.fetchSubtitles !== false && subResult.segments.length === 0) {
    try {
      const fastSub = await fetchYouTubeVideoMetaFast(videoUrl, {
        fetchSubtitles: true,
        fetchImpl: options?.fetchImpl ?? proxyFetch,
        parseJson3: parseJson3Subtitles,
      });
      if (fastSub && fastSub.transcript.length > 0) {
        subResult = {
          segments: fastSub.transcript,
          language: fastSub.language,
        };
      }
    } catch {
      // Fall through to yt-dlp web fallback below.
    }
  }

  if (options?.fetchSubtitles !== false && subResult.segments.length === 0) {
    const subFallbackCalls: Array<() => Promise<{ stdout: string }>> = [];
    if (auth && !usedAuthDefaultClient) {
      subFallbackCalls.push(() =>
        withYoutubeSession(auth, (authArgs) =>
          runIsolatedSubprocess(ytdlp, [...baseArgs, ...authArgs, videoUrl], {
            signal: AbortSignal.timeout(attemptTimeoutMs),
          })
        )
      );
    }
    if (!usedAnonDefaultClient) {
      subFallbackCalls.push(() =>
        runIsolatedSubprocess(ytdlp, [...baseArgs, videoUrl], {
          signal: AbortSignal.timeout(attemptTimeoutMs),
        })
      );
    }
    for (const call of subFallbackCalls) {
      try {
        const { stdout } = await call();
        const webInfo = JSON.parse(stdout) as YtDlpVideoInfo;
        const webSubs = await fetchBestYouTubeSubtitle(
          webInfo,
          options?.fetchImpl ?? proxyFetch
        );
        if (webSubs.segments.length > 0) {
          subResult = webSubs;
          break;
        }
      } catch {
        // Try next subtitle fallback.
      }
    }
  }

  const finalVideoUrl = streams.videoUrl;
  const finalAudioUrl = streams.audioUrl ?? streams.videoUrl;

  return {
    videoUrl: finalVideoUrl,
    audioUrl: finalAudioUrl,
    hlsManifestUrl: streams.hlsManifestUrl,
    videoHeaders: streams.videoHeaders,
    audioHeaders: streams.audioHeaders,
    hlsHeaders: streams.hlsHeaders,
    durationSec: Math.round(info.duration ?? 0),
    coverUrl: info.thumbnail,
    title: info.title,
    description: info.description?.trim() || undefined,
    channel: info.channel ?? info.uploader,
    externalId: info.id,
    language: subResult.language,
    transcript: subResult.segments,
    streamExpiresAt: parseYouTubeStreamExpiry(streams.hlsManifestUrl ?? finalVideoUrl ?? finalAudioUrl),
  };
}

export async function parseYouTubeUrl(
  url: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<{ subscription?: Subscription; episodes: Episode[] }> {
  const limit = options?.limit ?? 15;

  if (isYouTubeChannelOrPlaylist(url)) {
    // Fast path (Subcast-inspired): 1 HTML fetch for @handle -> YouTube Atom RSS (UULF/UC) + optional ytInitialData.
    // Zero yt-dlp cold start (~0.5–1.5s instead of 15–35s).
    const fastChannel = await parseYouTubeChannelFast(url, {
      limit,
      fetchImpl: options?.fetchImpl,
    });
    if (fastChannel && fastChannel.episodes.length > 0) {
      return fastChannel;
    }

    // Fallback to yt-dlp --flat-playlist only if fast HTTP/RSS path fails
    const ytdlp = findYtDlp();
    const normalizedUrl = normalizeYouTubeChannelUrl(url);
    const { stdout } = await runIsolatedSubprocess(ytdlp, [
      "--flat-playlist",
      "--dump-single-json",
      "--no-warnings",
      "--socket-timeout",
      "15",
      "--playlist-end",
      String(limit),
      ...buildProxyArgs(),
      normalizedUrl,
    ]);
    const info = JSON.parse(stdout) as YtDlpVideoInfo;
    const channelTitle =
      (info.channel ?? info.uploader ?? info.title ?? "YouTube 频道").replace(
        /\s*-\s*Videos$/i,
        ""
      );
    const subId = `sub-yt-${info.channel_id ?? crypto.createHash("sha1").update(normalizedUrl).digest("hex").slice(0, 10)}`;
    const flatEntries = flattenYtDlpEntries(info.entries).slice(0, limit);
    const firstThumb = flatEntries[0]?.id
      ? `https://i.ytimg.com/vi/${flatEntries[0].id}/hqdefault.jpg`
      : undefined;

    const subscription: Subscription = {
      id: subId,
      name: channelTitle,
      platform: "youtube",
      sourceUrl: normalizedUrl,
      externalId: info.channel_id ?? normalizedUrl,
      description: info.description?.trim() || undefined,
      coverUrl: info.thumbnail ?? firstThumb,
      gradient: "linear-gradient(135deg, #9f1239 0%, #e11d48 55%, #1e1b4b 100%)",
      shortLabel: channelTitle.slice(0, 3).toUpperCase(),
    };

    const episodes: Episode[] = flatEntries.map((entry) => {
      const videoPage = entry.url?.startsWith("http")
        ? entry.url
        : `https://www.youtube.com/watch?v=${entry.id}`;
      const thumb =
        entry.thumbnail ?? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`;
      return {
        id: `ep-yt-${entry.id}`,
        subId,
        externalId: entry.id,
        platform: "youtube",
        channel: channelTitle,
        title: entry.title!,
        coverUrl: thumb,
        date: formatUploadDate(entry.upload_date),
        publishedAt: parseUploadDateMs(
          entry.upload_date,
          entry.timestamp ?? entry.release_timestamp
        ),
        durationSec: Math.round(entry.duration ?? 600),
        positionSec: 0,
        mediaType: "video",
        language: detectLanguageFromText(entry.title!),
        hasOfficialSub: false,
        isBilingual: false,
        hasAiGuide: false,
        isOffline: false,
        gradient: "linear-gradient(135deg, #1e293b 0%, #312e81 55%, #0f172a 100%)",
        coverKicker: "YOUTUBE",
        coverLabel: channelTitle.slice(0, 8),
        pageUrl: videoPage,
        transcript: [],
        guide: null,
        chat: [],
      };
    });

    if (episodes.length === 0) {
      throw new Error("未从该 YouTube 频道/播放列表解析到视频条目");
    }

    return { subscription, episodes };
  }

  // Single YouTube video fast path: direct InnerTube player API + captions (~0.4–1.2s, zero yt-dlp)
  const fastVideo = await fetchYouTubeVideoMetaFast(url, {
    fetchSubtitles: true,
    fetchImpl: options?.fetchImpl,
    parseJson3: parseJson3Subtitles,
  });
  if (fastVideo) {
    const episode: Episode = {
      id: `ep-yt-${fastVideo.videoId}`,
      subId: null,
      externalId: fastVideo.videoId,
      platform: "youtube",
      channel: fastVideo.channel,
      title: fastVideo.title,
      description: fastVideo.description,
      coverUrl: fastVideo.coverUrl,
      date: "刚刚",
      durationSec: fastVideo.durationSec || 600,
      positionSec: 0,
      mediaType: "video",
      language: fastVideo.language,
      hasOfficialSub: fastVideo.transcript.length > 0,
      isBilingual: false,
      hasAiGuide: false,
      isOffline: false,
      gradient: "linear-gradient(135deg, #1e293b 0%, #312e81 55%, #0f172a 100%)",
      coverKicker: "YOUTUBE",
      coverLabel: fastVideo.channel.slice(0, 8),
      pageUrl: `https://www.youtube.com/watch?v=${fastVideo.videoId}`,
      transcript: fastVideo.transcript,
      guide: null,
      chat: [],
    };
    return { episodes: [episode] };
  }

  const resolved = await resolveYouTubeStreamAndSubtitles(url, {
    fetchSubtitles: true,
    fetchImpl: options?.fetchImpl,
  });
  const epId = `ep-yt-${resolved.externalId ?? crypto.createHash("sha1").update(url).digest("hex").slice(0, 10)}`;
  const channel = resolved.channel ?? "YouTube";

  const episode: Episode = {
    id: epId,
    subId: null,
    externalId: resolved.externalId ?? url,
    platform: "youtube",
    channel,
    title: resolved.title ?? "YouTube 视频",
    description: resolved.description,
    coverUrl: resolved.coverUrl,
    date: "刚刚",
    durationSec: resolved.durationSec || 600,
    positionSec: 0,
    mediaType: "video",
    language: resolved.language ?? "en",
    hasOfficialSub: resolved.transcript.length > 0,
    isBilingual: false,
    hasAiGuide: false,
    isOffline: false,
    gradient: "linear-gradient(135deg, #1e293b 0%, #312e81 55%, #0f172a 100%)",
    coverKicker: "YOUTUBE",
    coverLabel: channel.slice(0, 8),
    pageUrl: url,
    audioUrl: resolved.audioUrl,
    videoUrl: resolved.videoUrl,
    streamExpiresAt: resolved.streamExpiresAt,
    transcript: resolved.transcript,
    guide: null,
    chat: [],
  };

  return { episodes: [episode] };
}

import type { TranscriptSegment } from "@/components/arbok/types";
import { proxyFetch } from "../proxy";
import { detectLanguageFromText } from "./podcast";
import { extractYouTubeVideoIdFromUrl, readPageObject, YT_WEB_UA } from "./youtube-page";
import { readCaptionTrack } from "./youtube-captions";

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
  {
    version: "1.60.19",
    clientNameId: "28",
    userAgent: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L) gzip",
    context: {
      client: { clientName: "ANDROID_VR", clientVersion: "1.60.19", androidSdkVersion: 32, hl: "en" },
    },
  },
];

type Options = {
  fetchSubtitles?: boolean;
  fetchImpl?: typeof fetch;
  parseJson3?: (raw: string) => TranscriptSegment[];
};

type Track = { baseUrl?: string; languageCode?: string; kind?: string };
interface Player {
  playabilityStatus?: { status?: string };
  videoDetails?: {
    title?: string;
    author?: string;
    shortDescription?: string;
    lengthSeconds?: string;
    thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
  };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: Track[] } };
}

async function getPlayer(
  videoId: string,
  client: typeof YT_CLIENTS[number] | undefined,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<Player | null> {
  if (!client) {
    const res = await fetchImpl(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
      headers: { "User-Agent": YT_WEB_UA }, signal,
    });
    if (!res.ok) return null;
    return readPageObject(await res.text(), "ytInitialPlayerResponse =") as Player | null;
  }
  const res = await fetchImpl("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": client.userAgent,
      "X-YouTube-Client-Name": client.clientNameId,
      "X-YouTube-Client-Version": client.version,
    },
    body: JSON.stringify({ videoId, context: client.context, contentCheckOk: true, racyCheckOk: true }),
    signal,
  });
  return res.ok ? res.json() : null;
}

function metadata(videoId: string, details: NonNullable<Player["videoDetails"]>) {
  const thumbs = details.thumbnail?.thumbnails ?? [];
  return {
    videoId,
    title: details.title || "YouTube",
    channel: details.author || "YouTube",
    description: details.shortDescription?.trim() || undefined,
    coverUrl: thumbs.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ??
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec: Number.parseInt(details.lengthSeconds ?? "0", 10) || 600,
    language: detectLanguageFromText(details.title ?? ""),
    transcript: [] as TranscriptSegment[],
  };
}

export async function lookupPlayer(videoId: string, options: Options) {
  const fetchImpl = options.fetchImpl ?? proxyFetch;
  const deadline = AbortSignal.timeout(15_000);
  let meta: ReturnType<typeof metadata> | null = null;
  let loginRequired = false;
  let hasTracks = false;
  for (const client of [...YT_CLIENTS, undefined]) {
    if (deadline.aborted) break;
    try {
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(5_000)]);
      const player = await getPlayer(videoId, client, fetchImpl, signal);
      if (!player) continue;
      if (player.playabilityStatus?.status === "LOGIN_REQUIRED") loginRequired = true;
      const details = player.videoDetails;
      if (details?.title) meta ??= metadata(videoId, details);
      if (options.fetchSubtitles === false && meta) break;
      const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
      if (!tracks.length || options.fetchSubtitles === false) continue;
      hasTracks = true;
      const rank = (t: Track) => {
        const lang = t.languageCode || "";
        return (lang.startsWith(meta?.language ?? "en") ? 0 : /^(zh|en)/.test(lang) ? 2 : 4)
          + Number(t.kind === "asr");
      };
      for (const track of tracks.sort((a, b) => rank(a) - rank(b)).slice(0, 3)) {
        if (!track.baseUrl || deadline.aborted) continue;
        const segments = await readCaptionTrack(track.baseUrl, fetchImpl, client?.userAgent,
          options.parseJson3, AbortSignal.any([deadline, AbortSignal.timeout(5_000)]));
        if (segments.length) {
          meta ??= metadata(videoId, details ?? {});
          meta.transcript = segments;
          meta.language = track.languageCode?.startsWith("zh") ? "zh" : "en";
          return { meta, hasTracks, loginRequired };
        }
      }
    } catch {
      // Try another player response, then the watch page.
    }
  }
  return { meta, hasTracks, loginRequired };
}

export async function fetchYouTubeVideoMetaFast(videoUrl: string, options: Options = {}) {
  const videoId = extractYouTubeVideoIdFromUrl(videoUrl);
  if (!videoId) return null;
  const { meta } = await lookupPlayer(videoId, options);
  if (meta) return meta;
  try {
    const url = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const res = await (options.fetchImpl ?? proxyFetch)(
      `https://www.youtube.com/oembed?url=${url}&format=json`,
      { signal: AbortSignal.timeout(6_000) }
    );
    if (!res.ok) return null;
    const oe = await res.json();
    if (!oe.title) return null;
    return metadata(videoId, {
      title: oe.title, author: oe.author_name,
      thumbnail: { thumbnails: [{ url: oe.thumbnail_url }] },
    });
  } catch {
    return null;
  }
}

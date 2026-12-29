import path from "node:path";
import type { TranscriptSegment } from "@/components/arbok/types";
import { resolveBinary } from "../env";
import { proxyFetch, resolveEffectiveProxyUrl } from "../proxy";
import { detectLanguageFromText } from "./podcast";
import { readCaptionTrack } from "./youtube-captions";

export interface YtDlpFormat {
  format_id?: string;
  format_note?: string;
  language?: string;
  language_preference?: number;
  url?: string;
  manifest_url?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  height?: number;
  tbr?: number;
  protocol?: string;
  http_headers?: Record<string, string>;
}

interface YtDlpSubtitleTrack {
  ext?: string;
  url?: string;
}

export interface YtDlpVideoInfo {
  id?: string;
  title?: string;
  description?: string;
  channel?: string;
  uploader?: string;
  channel_id?: string;
  channel_url?: string;
  thumbnail?: string;
  duration?: number;
  upload_date?: string;
  timestamp?: number;
  release_timestamp?: number;
  webpage_url?: string;
  url?: string;
  vcodec?: string;
  acodec?: string;
  _type?: string;
  formats?: YtDlpFormat[];
  subtitles?: Record<string, YtDlpSubtitleTrack[]>;
  automatic_captions?: Record<string, YtDlpSubtitleTrack[]>;
  entries?: YtDlpVideoInfo[];
}

export function findYtDlp(): string {
  const home = process.env.HOME ?? "";
  const bin = resolveBinary([
    path.join(home, ".local", "bin", "yt-dlp"),
    "/opt/homebrew/bin/yt-dlp",
    "/usr/local/bin/yt-dlp",
    "yt-dlp",
  ]);
  if (!bin) {
    throw new Error("未检测到 yt-dlp，请先运行 brew install yt-dlp");
  }
  return bin;
}

export function buildProxyArgs(): string[] {
  const proxyUrl = resolveEffectiveProxyUrl();
  if (proxyUrl) {
    return ["--proxy", proxyUrl];
  }
  return [];
}

export function buildJsRuntimeArgs(): string[] {
  const args: string[] = [];
  const bundledNode = process.env.ARBOK_NODE_RUNTIME_PATH?.trim();
  const nodeBin = resolveBinary([
    ...(bundledNode ? [bundledNode] : []),
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "node",
  ]);
  if (nodeBin) {
    args.push("--js-runtimes", `node:${nodeBin}`);
  }
  const denoBin = resolveBinary([
    "/opt/homebrew/bin/deno",
    "/usr/local/bin/deno",
    "deno",
  ]);
  if (denoBin) {
    args.push("--js-runtimes", `deno:${denoBin}`);
  }
  return args;
}

function selectSubtitleLanguages(
  map: Record<string, YtDlpSubtitleTrack[]>,
  preferredTitleLang: "zh" | "en"
): string[] {
  const keys = Object.keys(map);
  if (keys.length === 0) return [];

  const exactOrder =
    preferredTitleLang === "zh"
      ? ["zh-Hans", "zh-CN", "zh", "zh-Hant", "zh-TW", "en", "en-US", "en-orig", "en-GB"]
      : ["en", "en-orig", "en-US", "en-GB", "zh-Hans", "zh-CN", "zh", "zh-Hant"];

  const chosen: string[] = [];
  for (const k of exactOrder) {
    if (map[k] && !chosen.includes(k)) chosen.push(k);
  }
  for (const k of keys) {
    if ((k.startsWith("en") || k.startsWith("zh")) && !chosen.includes(k)) {
      chosen.push(k);
    }
  }
  for (const k of keys) {
    if (!chosen.includes(k)) chosen.push(k);
  }
  return chosen;
}

export async function fetchBestYouTubeSubtitle(
  info: YtDlpVideoInfo,
  fetchImpl: typeof fetch = proxyFetch
): Promise<{ segments: TranscriptSegment[]; language: "zh" | "en" }> {
  const titleLang = detectLanguageFromText(info.title ?? "");
  const deadline = AbortSignal.timeout(10_000);
  const sources = [info.subtitles ?? {}, info.automatic_captions ?? {}];

  for (const map of sources) {
    const orderedLangs = selectSubtitleLanguages(map, titleLang);
    for (const lang of orderedLangs.filter((key) => key !== "live_chat").slice(0, 3)) {
      if (deadline.aborted) break;
      const tracks = map[lang];
      if (!tracks || tracks.length === 0) continue;
      const track =
        tracks.find((t) => t.ext === "json3") ??
        tracks.find((t) => t.ext === "vtt") ??
        tracks.find((t) => t.ext === "srv3") ??
        tracks[0];
      if (!track?.url) continue;
      const segments = await readCaptionTrack(track.url, fetchImpl, undefined, undefined, deadline);
      if (segments.length) {
        return { segments, language: lang.startsWith("zh") ? "zh" : "en" };
      }
    }
  }

  return {
    segments: [],
    language: titleLang,
  };
}

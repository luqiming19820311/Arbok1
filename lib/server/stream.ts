import fs from "node:fs";
import path from "node:path";
import type { Episode } from "@/components/arbok/types";
import { resolveBilibiliStream } from "./adapters/bilibili";
import {
  isHlsManifestUrl,
  parseYouTubeHardExpiry,
  parseYouTubeStreamExpiry,
  resolveYouTubeStreamAndSubtitles,
} from "./adapters/youtube";
import { cacheEpisodeHlsManifest, getEpisodeHlsEpoch } from "./hls-proxy";
import { getEpisodeById, replaceEpisodeTranscript, updateEpisodeFields } from "./db";
import { getSecret } from "./keychain";
import { proxyFetch } from "./proxy";
import {
  bumpEpisodeVideoVersion,
  getEpisodeVideoVersion,
  getRememberedStreamExpiry,
  getRememberedStreamHeaders,
  isAllowedMediaMime,
  rememberStreamExpiry,
  rememberStreamHeaders,
} from "./stream-headers";

const PROXY_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function isDemoPlaceholderEpisode(ep: Episode): boolean {
  if (
    ep.audioUrl ||
    ep.videoUrl ||
    (ep.localFilePath && fs.existsSync(ep.localFilePath))
  ) {
    return false;
  }
  return (
    /arbok/i.test(ep.pageUrl) ||
    ep.pageUrl === "https://lexfridman.com/podcast/462"
  );
}

function serveLocalFileWithRange(
  filePath: string,
  rangeHeader: string | null
): Response {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType =
    ext === ".mp4"
      ? "video/mp4"
      : ext === ".mov"
        ? "video/quicktime"
        : ext === ".m4a"
          ? "audio/mp4"
          : ext === ".wav"
            ? "audio/wav"
            : ext === ".webm"
              ? "video/webm"
              : ext === ".ogg"
                ? "audio/ogg"
                : ext === ".flac"
                  ? "audio/flac"
                  : ext === ".aac"
                    ? "audio/aac"
                    : "audio/mpeg";

  if (rangeHeader && total > 0) {
    const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = Math.max(0, match[1] ? Number(match[1]) : 0);
      if (start >= total) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${total}` },
        });
      }
      const end = match[2]
        ? Math.min(total - 1, Number(match[2]))
        : Math.min(total - 1, start + 1024 * 1024 - 1);
      const length = Math.max(0, end - start + 1);
      const fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      fs.closeSync(fd);
      return new Response(new Uint8Array(buf), {
        status: 206,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(length),
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
        },
      });
    }
  }

  const stream = fs.createReadStream(filePath);
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on("data", (chunk) => {
        const bytes =
          typeof chunk === "string"
            ? Buffer.from(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        controller.enqueue(bytes);
      });
      stream.on("end", () => controller.close());
      stream.on("error", (err) => controller.error(err));
    },
    cancel() {
      stream.destroy();
    },
  });

  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(total),
      "Accept-Ranges": "bytes",
    },
  });
}

function upstreamHeadersForPlatform(
  platform: Episode["platform"],
  rangeHeader: string | null,
  targetUrl?: string
): Record<string, string> {
  const formatHeaders = getRememberedStreamHeaders(targetUrl);
  const headers: Record<string, string> = {
    "User-Agent": (platform === "youtube" && formatHeaders?.["User-Agent"]) || PROXY_UA,
  };
  if (rangeHeader) {
    headers.Range = rangeHeader;
  }
  if (platform === "bilibili") {
    headers.Referer = "https://www.bilibili.com/";
    headers.Origin = "https://www.bilibili.com";
    const cookie = getSecret("auth:bilibili");
    if (cookie) {
      headers.Cookie = cookie.includes("SESSDATA=") ? cookie : `SESSDATA=${cookie}`;
    }
  } else if (platform === "xiaoyuzhou") {
    headers.Referer = "https://www.xiaoyuzhoufm.com/";
  }
  return headers;
}

const resolvedQualityByEpisode = new Map<string, string>();
const inFlightStreamRefresh = new Map<string, Promise<{ audioUrl?: string; videoUrl?: string }>>();

export { getRememberedStreamHeaders, rememberStreamHeaders };

async function refreshEpisodeStreamUrls(
  ep: Episode,
  fetchImpl: typeof fetch,
  quality?: string,
  force = false,
  mode: "video" | "audio" = "video",
  preferAndroidFallback = false
): Promise<{ audioUrl?: string; videoUrl?: string }> {
  const key = `${ep.id}:${mode}:${quality ?? ""}:${force ? "force" : "normal"}:${preferAndroidFallback ? "android" : "std"}`;
  const existing = inFlightStreamRefresh.get(key);
  if (existing) return existing;

  const task = (async () => {
    if (ep.platform === "youtube") {
      const hlsEpochBefore = getEpisodeHlsEpoch(ep.id);
      const videoVerBefore = getEpisodeVideoVersion(ep.id);
      const resolved = await resolveYouTubeStreamAndSubtitles(ep.pageUrl, {
        fetchSubtitles: false,
        quality,
        fetchImpl,
        needHls: false,
        needDirectVideo: mode === "video",
        needAudio: mode === "audio",
        preferAndroidFallback,
      });
      rememberStreamHeaders(resolved.videoUrl, resolved.videoHeaders);
      rememberStreamHeaders(resolved.audioUrl, resolved.audioHeaders);
      rememberStreamExpiry(
        resolved.videoUrl,
        resolved.videoUrl && parseYouTubeHardExpiry(resolved.videoUrl) !== null
          ? parseYouTubeStreamExpiry(resolved.videoUrl)
          : resolved.streamExpiresAt
      );
      rememberStreamExpiry(
        resolved.audioUrl,
        resolved.audioUrl && parseYouTubeHardExpiry(resolved.audioUrl) !== null
          ? parseYouTubeStreamExpiry(resolved.audioUrl)
          : resolved.streamExpiresAt
      );
      cacheEpisodeHlsManifest(
        ep.id,
        resolved.hlsManifestUrl,
        resolved.streamExpiresAt,
        resolved.hlsHeaders,
        { expectedEpoch: hlsEpochBefore, preserveFresh: true }
      );
      // Re-read the latest DB row and video version so an earlier audio refresh never
      // overwrites a newer video refresh's URL or expiry (even when audio response includes a 360p muxed URL).
      const latestEp = getEpisodeById(ep.id) ?? ep;
      const videoUnchanged = getEpisodeVideoVersion(ep.id) === videoVerBefore;
      const shouldWriteVideo =
        mode === "video" ||
        (Boolean(resolved.videoUrl) && videoUnchanged && !latestEp.videoUrl);
      const shouldUpdateExpiry =
        mode === "video" || (videoUnchanged && !latestEp.videoUrl);
      if (shouldWriteVideo) {
        bumpEpisodeVideoVersion(ep.id);
      }
      updateEpisodeFields(ep.id, {
        audioUrl: resolved.audioUrl ?? undefined,
        ...(shouldWriteVideo
          ? { videoUrl: resolved.videoUrl ?? null }
          : {}),
        ...(shouldUpdateExpiry ? { streamExpiresAt: resolved.streamExpiresAt } : {}),
        durationSec: resolved.durationSec || latestEp.durationSec,
      });
      if (mode === "video" && quality) resolvedQualityByEpisode.set(ep.id, quality);
      if (ep.transcript.length === 0 && resolved.transcript.length > 0) {
        replaceEpisodeTranscript(ep.id, resolved.transcript);
      }
      return { audioUrl: resolved.audioUrl, videoUrl: resolved.videoUrl };
    }

    if (ep.platform === "bilibili") {
      const resolved = await resolveBilibiliStream(ep.pageUrl, {
        fetchSubtitles: ep.transcript.length === 0,
        quality,
        fetchImpl,
      });
      updateEpisodeFields(ep.id, {
        audioUrl: resolved.audioUrl,
        videoUrl: resolved.videoUrl,
        streamExpiresAt: resolved.streamExpiresAt,
        durationSec: resolved.durationSec || ep.durationSec,
      });
      if (quality) resolvedQualityByEpisode.set(ep.id, quality);
      if (ep.transcript.length === 0 && resolved.transcript.length > 0) {
        replaceEpisodeTranscript(ep.id, resolved.transcript);
      }
      return { audioUrl: resolved.audioUrl, videoUrl: resolved.videoUrl };
    }

    return { audioUrl: ep.audioUrl, videoUrl: ep.videoUrl };
  })();

  inFlightStreamRefresh.set(key, task);
  try {
    return await task;
  } finally {
    if (inFlightStreamRefresh.get(key) === task) {
      inFlightStreamRefresh.delete(key);
    }
  }
}

function isVideoFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return (
    ext === ".mp4" ||
    ext === ".mov" ||
    ext === ".webm" ||
    ext === ".mkv" ||
    ext === ".m4v"
  );
}

export async function proxyEpisodeMediaStream(
  episodeId: string,
  options: {
    mode: "audio" | "video";
    quality?: string;
    rangeHeader: string | null;
    fetchImpl?: typeof fetch;
  }
): Promise<Response> {
  const ep = getEpisodeById(episodeId);
  if (!ep) {
    return Response.json({ error: "未找到该单集" }, { status: 404 });
  }

  if (
    ep.localFilePath &&
    fs.existsSync(ep.localFilePath) &&
    (options.mode !== "video" || isVideoFilePath(ep.localFilePath))
  ) {
    return serveLocalFileWithRange(ep.localFilePath, options.rangeHeader);
  }

  if (isDemoPlaceholderEpisode(ep)) {
    return Response.json(
      {
        code: "DEMO_PLACEHOLDER",
        error:
          "该条目为内置演示占位数据（无真实音视频源），请导入真实播客、YouTube 或 B站链接播放",
      },
      { status: 422 }
    );
  }

  const doFetch = options.fetchImpl ?? proxyFetch;
  try {
    const requireDirectVideo = options.mode === "video" && ep.platform === "youtube";
    let targetUrl = requireDirectVideo
      ? ep.videoUrl
      : options.mode === "video"
        ? ep.videoUrl ?? ep.audioUrl
        : ep.audioUrl ?? ep.videoUrl;
    const rememberedExp = getRememberedStreamExpiry(targetUrl);
    const urlSignedExp =
      ep.platform === "youtube" && targetUrl && parseYouTubeHardExpiry(targetUrl) !== null
        ? parseYouTubeStreamExpiry(targetUrl)
        : undefined;
    const effectiveExpiry = rememberedExp ?? urlSignedExp ?? ep.streamExpiresAt;
    const expired =
      typeof effectiveExpiry === "number" && effectiveExpiry < Date.now();
    const qualityChanged =
      options.mode === "video" &&
      Boolean(options.quality) &&
      (ep.platform === "bilibili" || ep.platform === "youtube") &&
      resolvedQualityByEpisode.has(ep.id) &&
      resolvedQualityByEpisode.get(ep.id) !== options.quality;

    // Companion YouTube video linked to a podcast/xiaoyuzhou episode:
    // keep the canonical YouTube watch URL in DB (for IFrame embed) and resolve
    // a fresh direct video stream URL on demand when proxying video bytes.
    if (
      options.mode === "video" &&
      ep.platform !== "youtube" &&
      targetUrl &&
      /(?:youtube\.com\/watch|youtu\.be\/)/i.test(targetUrl)
    ) {
      const resolved = await resolveYouTubeStreamAndSubtitles(targetUrl, {
        fetchSubtitles: false,
        quality: options.quality,
        fetchImpl: doFetch,
        needHls: false,
      });
      rememberStreamHeaders(resolved.videoUrl, resolved.videoHeaders);
      rememberStreamHeaders(resolved.audioUrl, resolved.audioHeaders);
      targetUrl =
        options.mode === "video"
          ? resolved.videoUrl
          : resolved.audioUrl ?? resolved.videoUrl ?? ep.audioUrl;
    } else if (
      !targetUrl ||
      expired ||
      qualityChanged ||
      (requireDirectVideo && isHlsManifestUrl(targetUrl))
    ) {
      const fresh = await refreshEpisodeStreamUrls(ep, doFetch, options.quality, false, options.mode);
      targetUrl = requireDirectVideo
        ? fresh.videoUrl
        : options.mode === "video"
          ? fresh.videoUrl ?? fresh.audioUrl
          : fresh.audioUrl ?? fresh.videoUrl;
    } else if (options.quality && !resolvedQualityByEpisode.has(ep.id)) {
      resolvedQualityByEpisode.set(ep.id, options.quality);
    }

    if (!targetUrl || (requireDirectVideo && isHlsManifestUrl(targetUrl))) {
      if (requireDirectVideo) updateEpisodeFields(ep.id, { videoUrl: null });
      return Response.json(
        { error: "未能获取该单集的有效媒体流地址，请检查代理或登录状态" },
        { status: 502 }
      );
    }

    const isInvalidVideoResponse = (res: Response, url: string) => {
      if (ep.platform !== "youtube") return false;
      if (requireDirectVideo) {
        return (
          isHlsManifestUrl(res.url || url) ||
          !isAllowedMediaMime(res.headers.get("content-type"), "video")
        );
      }
      return (
        isHlsManifestUrl(res.url || url) ||
        !isAllowedMediaMime(res.headers.get("content-type"), "audio")
      );
    };

    let upstream = await doFetch(targetUrl, {
      headers: upstreamHeadersForPlatform(ep.platform, options.rangeHeader, targetUrl),
      redirect: "follow",
    });

    if (
      (upstream.status === 403 || upstream.status === 410 || isInvalidVideoResponse(upstream, targetUrl)) &&
      (ep.platform === "youtube" || ep.platform === "bilibili")
    ) {
      try {
        await upstream.body?.cancel();
      } catch {
        // Ignore cancel error.
      }
      if (requireDirectVideo) {
        updateEpisodeFields(ep.id, { videoUrl: null });
      }
      const preferAndroid =
        ep.platform === "youtube" && (upstream.status === 403 || upstream.status === 410);
      const fresh = await refreshEpisodeStreamUrls(
        ep,
        doFetch,
        options.quality,
        true,
        options.mode,
        preferAndroid
      );
      const retryUrl = requireDirectVideo
        ? fresh.videoUrl
        : options.mode === "video"
          ? fresh.videoUrl ?? fresh.audioUrl
          : fresh.audioUrl ?? fresh.videoUrl;
      if (retryUrl && (!requireDirectVideo || !isHlsManifestUrl(retryUrl))) {
        targetUrl = retryUrl;
        upstream = await doFetch(retryUrl, {
          headers: upstreamHeadersForPlatform(ep.platform, options.rangeHeader, retryUrl),
          redirect: "follow",
        });
      } else if (requireDirectVideo) {
        updateEpisodeFields(ep.id, { videoUrl: null });
        return Response.json(
          { error: "当前视频暂无可用的直连 MP4 流" },
          { status: 502 }
        );
      }
    }

    if (isInvalidVideoResponse(upstream, targetUrl)) {
      if (requireDirectVideo) {
        updateEpisodeFields(ep.id, { videoUrl: null });
      } else if (ep.platform === "youtube") {
        updateEpisodeFields(ep.id, { audioUrl: null });
      }
      return Response.json(
        { error: "上游仅返回纯音频或非媒体响应，无法用于当前播放模式" },
        { status: 502 }
      );
    }

    if (!upstream.ok && upstream.status !== 206) {
      if (requireDirectVideo) {
        updateEpisodeFields(ep.id, { videoUrl: null });
      }
      return Response.json(
        { error: `上游媒体流返回 ${upstream.status}` },
        { status: 502 }
      );
    }

    const responseHeaders = new Headers();
    const passThrough = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
    ];
    for (const key of passThrough) {
      const val = upstream.headers.get(key);
      if (val) responseHeaders.set(key, val);
    }
    if (!responseHeaders.has("accept-ranges")) {
      responseHeaders.set("accept-ranges", "bytes");
    }
    if (!responseHeaders.has("content-type")) {
      responseHeaders.set(
        "content-type",
        options.mode === "video" ? "video/mp4" : "audio/mpeg"
      );
    }
    responseHeaders.set("Cache-Control", "no-store");

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "代理媒体流失败，请稍后重试";
    return Response.json({ error: message }, { status: 502 });
  }
}

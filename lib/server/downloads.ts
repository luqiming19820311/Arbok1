import fs from "node:fs";
import path from "node:path";
import type { Episode, OfflineDownloadJob } from "@/components/arbok/types";
import { resolveBilibiliStream } from "./adapters/bilibili";
import { isHlsManifestUrl, resolveYouTubeStreamAndSubtitles } from "./adapters/youtube";
import { getEpisodeById, updateEpisodeFields } from "./db";
import { getSecret } from "./keychain";
import { proxyFetch } from "./proxy";
import { getOfflineDir } from "./storage";
import { bumpEpisodeVideoVersion, isAllowedMediaMime } from "./stream-headers";
import {
  getRememberedStreamHeaders,
  isDemoPlaceholderEpisode,
  rememberStreamHeaders,
} from "./stream";

const MAX_CONCURRENT_DOWNLOADS = 2;
const DOWNLOAD_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface ActiveTask {
  controller: AbortController;
  reason: "none" | "pause" | "cancel";
}

const jobs = new Map<string, OfflineDownloadJob>();
const queueOrder: string[] = [];
const activeTasks = new Map<string, ActiveTask>();

function sanitizeFileId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
}

function guessExtension(
  url: string,
  contentType: string | null,
  mediaType: "audio" | "video"
): string {
  const lowerCt = (contentType ?? "").toLowerCase();
  if (lowerCt.includes("video/mp4")) return ".mp4";
  if (lowerCt.includes("video/webm")) return ".webm";
  if (lowerCt.includes("audio/mp4") || lowerCt.includes("audio/x-m4a")) return ".m4a";
  if (lowerCt.includes("audio/wav")) return ".wav";
  if (lowerCt.includes("audio/mpeg")) return ".mp3";

  try {
    const pathname = new URL(url).pathname.toLowerCase();
    for (const ext of [".mp4", ".m4a", ".mp3", ".wav", ".webm", ".mov"]) {
      if (pathname.endsWith(ext)) return ext;
    }
  } catch {
    // Fall back to mediaType default.
  }
  return mediaType === "video" ? ".mp4" : ".mp3";
}

function buildHeaders(
  platform: Episode["platform"],
  resumeOffset: number,
  extraHeaders?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": extraHeaders?.["User-Agent"] || DOWNLOAD_UA,
  };
  if (resumeOffset > 0) {
    headers.Range = `bytes=${resumeOffset}-`;
  }
  if (platform === "bilibili") {
    headers.Referer = "https://www.bilibili.com/";
    headers.Origin = "https://www.bilibili.com";
    const cookie = getSecret("auth:bilibili");
    if (cookie) {
      headers.Cookie = cookie.includes("SESSDATA=")
        ? cookie
        : `SESSDATA=${cookie}`;
    }
  } else if (platform === "xiaoyuzhou") {
    headers.Referer = "https://www.xiaoyuzhoufm.com/";
  }
  return headers;
}

interface ResolvedDownloadTarget {
  url: string;
  refreshed: boolean;
  headers?: Record<string, string>;
  pendingDbPatch?: {
    audioUrl?: string | null;
    videoUrl?: string | null;
    streamExpiresAt?: number;
  };
}

async function resolveDownloadUrl(
  ep: Episode,
  doFetch: typeof fetch,
  forceRefresh = false,
  preferAndroidFallback = false
): Promise<ResolvedDownloadTarget> {
  const expired =
    typeof ep.streamExpiresAt === "number" && ep.streamExpiresAt < Date.now();
  const requireDirectVideo = ep.platform === "youtube" && ep.mediaType === "video";
  let url = requireDirectVideo
    ? ep.videoUrl
    : ep.mediaType === "video"
      ? ep.videoUrl ?? ep.audioUrl
      : ep.audioUrl ?? ep.videoUrl;
  let refreshed = false;
  let headers: Record<string, string> | undefined = getRememberedStreamHeaders(url);
  let pendingDbPatch: ResolvedDownloadTarget["pendingDbPatch"];

  if (forceRefresh || !url || expired || isHlsManifestUrl(url)) {
    if (ep.platform === "youtube") {
      const resolved = await resolveYouTubeStreamAndSubtitles(ep.pageUrl, {
        fetchSubtitles: false,
        fetchImpl: doFetch,
        needHls: false,
        preferAndroidFallback,
      });
      refreshed = true;
      rememberStreamHeaders(resolved.videoUrl, resolved.videoHeaders);
      rememberStreamHeaders(resolved.audioUrl, resolved.audioHeaders);
      url = requireDirectVideo
        ? resolved.videoUrl
        : ep.mediaType === "video"
          ? resolved.videoUrl ?? resolved.audioUrl
          : resolved.audioUrl ?? resolved.videoUrl;
      headers =
        url && url === resolved.videoUrl
          ? resolved.videoHeaders
          : url && url === resolved.audioUrl
            ? resolved.audioHeaders
            : undefined;
      pendingDbPatch = {
        audioUrl: resolved.audioUrl ?? undefined,
        videoUrl: resolved.videoUrl ?? (requireDirectVideo ? null : undefined),
        streamExpiresAt: resolved.streamExpiresAt,
      };
    } else if (ep.platform === "bilibili") {
      const resolved = await resolveBilibiliStream(ep.pageUrl, {
        fetchSubtitles: false,
        fetchImpl: doFetch,
      });
      refreshed = true;
      url =
        ep.mediaType === "video"
          ? resolved.videoUrl ?? resolved.audioUrl
          : resolved.audioUrl ?? resolved.videoUrl;
      pendingDbPatch = {
        audioUrl: resolved.audioUrl,
        videoUrl: resolved.videoUrl,
        streamExpiresAt: resolved.streamExpiresAt,
      };
    }
  }

  if (!url || isHlsManifestUrl(url)) {
    if (requireDirectVideo && (forceRefresh || expired || isHlsManifestUrl(ep.videoUrl))) {
      updateEpisodeFields(ep.id, { videoUrl: null });
    }
    throw new Error("未找到可下载的有效媒体流地址，请先检查代理或登录状态");
  }
  return { url, refreshed, headers, pendingDbPatch };
}

interface PartMeta {
  mediaType: Episode["mediaType"];
  contentType: string;
  totalBytes: number;
  sourceUrl?: string;
  finalUrl?: string;
  etag?: string;
}

/** RFC 9110 OWS is strictly ASCII SP (0x20) and HTAB (0x09); never strip NBSP (0xA0) via JS .trim(). */
function stripHttpOws(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/^[ \t]+|[ \t]+$/g, "");
  return cleaned || undefined;
}

/** Strict RFC 9110 §8.8.3 strong ETag check: quoted `etagc` without `W/` prefix. */
function isStrongEtag(etag?: string): boolean {
  if (!etag) return false;
  return /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag);
}

function hasTransformContentEncoding(res: Response): boolean {
  const raw = (res.headers.get("content-encoding") ?? "").trim().toLowerCase();
  return Boolean(raw && raw !== "identity");
}

function getPartPath(episodeId: string): string {
  return path.join(getOfflineDir(), `${sanitizeFileId(episodeId)}.part`);
}

function getPartMetaPath(episodeId: string): string {
  return `${getPartPath(episodeId)}.meta`;
}

function readPartMeta(episodeId: string): PartMeta | null {
  const metaPath = getPartMetaPath(episodeId);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<PartMeta>;
    if (
      (parsed.mediaType === "video" || parsed.mediaType === "audio") &&
      typeof parsed.contentType === "string" &&
      typeof parsed.totalBytes === "number"
    ) {
      return {
        mediaType: parsed.mediaType,
        contentType: parsed.contentType,
        totalBytes: parsed.totalBytes,
        sourceUrl: typeof parsed.sourceUrl === "string" ? parsed.sourceUrl : undefined,
        finalUrl: typeof parsed.finalUrl === "string" ? parsed.finalUrl : undefined,
        etag: typeof parsed.etag === "string" ? parsed.etag : undefined,
      };
    }
  } catch {
    // Ignore corrupt metadata so unverified .part is discarded cleanly.
  }
  return null;
}

function removePartFiles(episodeId: string): void {
  for (const filePath of [getPartPath(episodeId), getPartMetaPath(episodeId)]) {
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

function normalizeMime(raw: string | null): string {
  return (raw ?? "").split(";")[0].trim().toLowerCase();
}

function parseContentRange(raw: string | null): { start: number; end: number; total: number } | null {
  const match = raw?.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  const total = match[3] === "*" ? 0 : Number.parseInt(match[3], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start, end, total: Number.isFinite(total) ? total : 0 };
}

function isInsideDir(targetPath: string, parentDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedParent = path.resolve(parentDir);
  return (
    resolvedTarget === resolvedParent ||
    resolvedTarget.startsWith(`${resolvedParent}${path.sep}`)
  );
}

async function executeDownload(
  episodeId: string,
  fetchImpl?: typeof fetch
): Promise<void> {
  const ep = getEpisodeById(episodeId);
  const job = jobs.get(episodeId);
  if (!ep || !job) return;

  const controller = new AbortController();
  const task: ActiveTask = { controller, reason: "none" };
  activeTasks.set(episodeId, task);

  job.status = "downloading";
  job.error = undefined;
  job.updatedAt = Date.now();
  updateEpisodeFields(episodeId, { downloadStatus: "downloading" });

  const doFetch = fetchImpl ?? proxyFetch;

  try {
    if (ep.localFilePath && fs.existsSync(ep.localFilePath)) {
      const stat = fs.statSync(ep.localFilePath);
      job.status = "completed";
      job.progress = 100;
      job.downloadedBytes = stat.size;
      job.totalBytes = stat.size;
      job.filePath = ep.localFilePath;
      job.updatedAt = Date.now();
      updateEpisodeFields(episodeId, {
        isOffline: true,
        localFilePath: ep.localFilePath,
      });
      return;
    }

    if (isDemoPlaceholderEpisode(ep)) {
      throw new Error(
        "内置演示占位数据不包含真实媒体流，请导入真实播客、YouTube、B站或本地文件进行离线下载"
      );
    }

    const offlineDir = getOfflineDir();
    fs.mkdirSync(offlineDir, { recursive: true });
    const partPath = getPartPath(episodeId);
    let existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    let partMeta = existingBytes > 0 ? readPartMeta(episodeId) : null;
    if (existingBytes > 0 && (!partMeta || partMeta.mediaType !== ep.mediaType)) {
      removePartFiles(episodeId);
      existingBytes = 0;
      partMeta = null;
    }

    const fetchStream = async (
      url: string,
      startByte: number,
      extraHeaders?: Record<string, string>
    ) => {
      let res = await doFetch(url, {
        headers: buildHeaders(ep.platform, startByte, extraHeaders),
        redirect: "follow",
        signal: controller.signal,
      });
      if (res.status === 416 && startByte > 0) {
        removePartFiles(episodeId);
        existingBytes = 0;
        partMeta = null;
        res = await doFetch(url, {
          headers: buildHeaders(ep.platform, 0, extraHeaders),
          redirect: "follow",
          signal: controller.signal,
        });
      }
      return res;
    };

    const detectInvalidStream = (res: Response, url: string) => {
      const rawCt = res.headers.get("content-type");
      const mime = normalizeMime(rawCt);
      if (mime.includes("mpegurl") || isHlsManifestUrl(res.url || url)) {
        return "hls" as const;
      }
      if (ep.platform === "youtube" && ep.mediaType === "video" && mime.startsWith("audio/")) {
        return "audio" as const;
      }
      const expected = ep.platform === "youtube" && ep.mediaType === "video" ? "video" : "any";
      if (!isAllowedMediaMime(rawCt, expected)) {
        return "non-media" as const;
      }
      return null;
    };

    const invalidStreamMessage = (reason: "hls" | "audio" | "non-media") => {
      if (reason === "hls") return "上游返回了 HLS 播放列表而非媒体文件，暂无法离线保存";
      if (reason === "audio") return "上游仅返回了纯音频流，暂无法离线保存视频";
      return "上游返回了网页或非媒体内容，暂无法离线保存";
    };

    let target = await resolveDownloadUrl(ep, doFetch, false, false);
    let response = await fetchStream(target.url, existingBytes, target.headers);

    const needsYoutubeRetry =
      ep.platform === "youtube" &&
      ((!target.refreshed &&
        (detectInvalidStream(response, target.url) !== null ||
          response.status === 403 ||
          response.status === 410)) ||
        (target.refreshed && (response.status === 403 || response.status === 410)));

    if (needsYoutubeRetry) {
      const preferAndroid = response.status === 403 || response.status === 410;
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancel failure.
      }
      if (ep.platform === "youtube" && ep.mediaType === "video") {
        updateEpisodeFields(ep.id, { videoUrl: null });
      }
      target = await resolveDownloadUrl(ep, doFetch, true, preferAndroid);
      response = await fetchStream(target.url, existingBytes, target.headers);
    }

    if (!response.ok && response.status !== 206) {
      if (ep.platform === "youtube" && ep.mediaType === "video") {
        updateEpisodeFields(ep.id, { videoUrl: null });
      }
      throw new Error(`上游媒体服务器返回 ${response.status}`);
    }

    const invalidReason = detectInvalidStream(response, target.url);
    if (invalidReason) {
      if (ep.platform === "youtube" && ep.mediaType === "video") {
        updateEpisodeFields(ep.id, { videoUrl: null });
      }
      throw new Error(invalidStreamMessage(invalidReason));
    }

    // Persist refreshed URLs only after the upstream response passed status and MIME validation.
    if (target.pendingDbPatch) {
      if (target.pendingDbPatch.videoUrl !== undefined) {
        bumpEpisodeVideoVersion(ep.id);
      }
      updateEpisodeFields(ep.id, target.pendingDbPatch);
    }

    const targetUrl = target.url;
    let resumed = response.status === 206 && existingBytes > 0;
    if (resumed && partMeta) {
      const respMime = normalizeMime(response.headers.get("content-type"));
      const parsedRange = parseContentRange(response.headers.get("content-range"));
      const respRangeTotal = parsedRange?.total ?? 0;
      const respEtag = stripHttpOws(response.headers.get("etag"));
      const respFinalUrl = response.url || targetUrl;
      const encoded = hasTransformContentEncoding(response);
      // Both the request URL AND the post-redirect final URL must match.
      const sameResource = Boolean(
        partMeta.sourceUrl &&
          partMeta.sourceUrl === targetUrl &&
          partMeta.finalUrl &&
          partMeta.finalUrl === respFinalUrl
      );
      // RFC 9110 §8.8.3 / §15.3.7.3: only splice bytes when an identical valid strong ETag matches
      // on the exact same resource with identity transfer encoding.
      const strongEtagMatch = Boolean(
        isStrongEtag(partMeta.etag) && partMeta.etag === respEtag
      );
      const rangeMismatch =
        !parsedRange ||
        parsedRange.start !== existingBytes ||
        parsedRange.total <= 0 ||
        parsedRange.end !== parsedRange.total - 1;
      const mimeMismatch = Boolean(partMeta.contentType && respMime && partMeta.contentType !== respMime);
      const sizeMismatch = Boolean(partMeta.totalBytes > 0 && partMeta.totalBytes !== respRangeTotal);
      if (encoded || !sameResource || !strongEtagMatch || rangeMismatch || mimeMismatch || sizeMismatch) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancel failure.
        }
        removePartFiles(episodeId);
        existingBytes = 0;
        partMeta = null;
        resumed = false;
        response = await fetchStream(targetUrl, 0, target.headers);
        if (!response.ok && response.status !== 206) {
          if (ep.platform === "youtube" && ep.mediaType === "video") {
            updateEpisodeFields(ep.id, { videoUrl: null });
          }
          throw new Error(`上游媒体服务器返回 ${response.status}`);
        }
        const retryInvalid = detectInvalidStream(response, targetUrl);
        if (retryInvalid) {
          if (ep.platform === "youtube" && ep.mediaType === "video") {
            updateEpisodeFields(ep.id, { videoUrl: null });
          }
          throw new Error(invalidStreamMessage(retryInvalid));
        }
      }
    }
    if (!resumed && existingBytes > 0) {
      removePartFiles(episodeId);
      existingBytes = 0;
    }

    const encodedResponse = hasTransformContentEncoding(response);
    const rawContentLength = encodedResponse
      ? 0
      : Number(response.headers.get("content-length") || 0);
    const contentLength =
      Number.isFinite(rawContentLength) && rawContentLength > 0
        ? rawContentLength
        : 0;
    const parsedFinalRange = parseContentRange(response.headers.get("content-range"));
    if (response.status === 206) {
      if (
        encodedResponse ||
        !parsedFinalRange ||
        parsedFinalRange.start !== existingBytes ||
        parsedFinalRange.total <= 0 ||
        parsedFinalRange.end !== parsedFinalRange.total - 1
      ) {
        if (resumed) removePartFiles(episodeId);
        throw new Error("上游返回了不完整的分段范围响应，无法完成离线下载");
      }
    }
    const expectedChunkBytes =
      response.status === 206 && parsedFinalRange
        ? parsedFinalRange.end - parsedFinalRange.start + 1
        : contentLength > 0
          ? contentLength
          : 0;
    const rangeTotal = parsedFinalRange?.total ?? 0;
    const totalBytes =
      rangeTotal > 0
        ? rangeTotal
        : resumed && partMeta && partMeta.totalBytes > 0
          ? partMeta.totalBytes
          : contentLength > 0
            ? existingBytes + contentLength
            : 0;
    job.totalBytes = totalBytes;
    job.downloadedBytes = existingBytes;

    if (!resumed) {
      const respEtag = stripHttpOws(response.headers.get("etag"));
      fs.writeFileSync(
        getPartMetaPath(episodeId),
        JSON.stringify({
          mediaType: ep.mediaType,
          contentType: normalizeMime(response.headers.get("content-type")),
          totalBytes,
          sourceUrl: targetUrl,
          finalUrl: response.url || targetUrl,
          etag: encodedResponse ? undefined : respEtag,
        } satisfies PartMeta)
      );
    }

    const ext = guessExtension(
      targetUrl,
      response.headers.get("content-type"),
      ep.mediaType
    );
    const finalPath = path.join(
      /*turbopackIgnore: true*/ offlineDir,
      `${sanitizeFileId(episodeId)}${ext}`
    );

    const outStream = fs.createWriteStream(partPath, {
      flags: resumed ? "a" : "w",
    });
    let chunkBytesReceived = 0;

    try {
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            await new Promise<void>((resolve, reject) => {
              outStream.write(Buffer.from(value), (err) =>
                err ? reject(err) : resolve()
              );
            });
            chunkBytesReceived += value.byteLength;
            job.downloadedBytes += value.byteLength;
            if (job.totalBytes > 0) {
              job.progress = Math.min(
                99,
                Math.round((job.downloadedBytes / job.totalBytes) * 100)
              );
            }
            job.updatedAt = Date.now();
          }
        }
      } else {
        const buf = Buffer.from(await response.arrayBuffer());
        await new Promise<void>((resolve, reject) => {
          outStream.write(buf, (err) => (err ? reject(err) : resolve()));
        });
        chunkBytesReceived += buf.byteLength;
        job.downloadedBytes += buf.byteLength;
      }
    } finally {
      await new Promise<void>((resolve) => outStream.end(() => resolve()));
    }

    if (controller.signal.aborted) {
      throw new Error("ABORTED");
    }

    const writtenSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
    if (writtenSize === 0) {
      removePartFiles(episodeId);
      throw new Error("下载内容为空，请重试");
    }
    if (expectedChunkBytes > 0 && chunkBytesReceived !== expectedChunkBytes) {
      if (chunkBytesReceived > expectedChunkBytes) {
        removePartFiles(episodeId);
      }
      throw new Error(`媒体分片接收大小异常（${chunkBytesReceived}/${expectedChunkBytes} 字节），请重试`);
    }
    if (totalBytes > 0 && writtenSize !== totalBytes) {
      if (writtenSize > totalBytes) {
        removePartFiles(episodeId);
      }
      throw new Error(`媒体流下载大小异常（${writtenSize}/${totalBytes} 字节），请重试`);
    }

    fs.renameSync(partPath, finalPath);
    const metaPath = getPartMetaPath(episodeId);
    if (fs.existsSync(metaPath)) {
      try {
        fs.unlinkSync(metaPath);
      } catch {
        // Ignore metadata cleanup failure.
      }
    }
    const finalSize = fs.statSync(/*turbopackIgnore: true*/ finalPath).size;
    job.status = "completed";
    job.progress = 100;
    job.downloadedBytes = finalSize;
    job.totalBytes = finalSize;
    job.filePath = finalPath;
    job.updatedAt = Date.now();
    updateEpisodeFields(episodeId, {
      isOffline: true,
      localFilePath: finalPath,
    });
  } catch (err) {
    if (task.reason === "pause") {
      job.status = "paused";
      job.error = undefined;
      job.updatedAt = Date.now();
      updateEpisodeFields(episodeId, { downloadStatus: "paused" });
    } else if (task.reason === "cancel") {
      removePartFiles(episodeId);
      job.status = "cancelled";
      job.progress = 0;
      job.downloadedBytes = 0;
      job.error = undefined;
      job.updatedAt = Date.now();
      updateEpisodeFields(episodeId, { downloadStatus: "none" });
    } else {
      job.status = "failed";
      job.error = err instanceof Error ? err.message : "离线下载失败";
      job.updatedAt = Date.now();
      updateEpisodeFields(episodeId, { downloadStatus: "failed" });
    }
  } finally {
    activeTasks.delete(episodeId);
    pumpQueue(fetchImpl);
  }
}

function pumpQueue(fetchImpl?: typeof fetch): void {
  while (
    activeTasks.size < MAX_CONCURRENT_DOWNLOADS &&
    queueOrder.length > 0
  ) {
    const nextId = queueOrder.shift()!;
    const job = jobs.get(nextId);
    if (!job || job.status !== "queued") continue;
    void executeDownload(nextId, fetchImpl);
  }
}

export function listOfflineDownloadJobs(): OfflineDownloadJob[] {
  return Array.from(jobs.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getOfflineDownloadJob(
  episodeId: string
): OfflineDownloadJob | null {
  return jobs.get(episodeId) ?? null;
}

export function enqueueOfflineDownload(
  episodeId: string,
  options?: { fetchImpl?: typeof fetch; immediate?: boolean }
): OfflineDownloadJob {
  const ep = getEpisodeById(episodeId);
  if (!ep) {
    throw new Error("未找到该单集");
  }

  const existing = jobs.get(episodeId);
  if (
    existing &&
    (existing.status === "downloading" || existing.status === "queued")
  ) {
    return existing;
  }

  const partPath = getPartPath(episodeId);
  const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

  const job: OfflineDownloadJob = {
    episodeId,
    title: ep.title,
    platform: ep.platform,
    status: "queued",
    progress:
      existing && existing.totalBytes > 0 && existingBytes > 0
        ? Math.min(99, Math.round((existingBytes / existing.totalBytes) * 100))
        : 0,
    downloadedBytes: existingBytes,
    totalBytes: existing?.totalBytes ?? 0,
    updatedAt: Date.now(),
  };

  jobs.set(episodeId, job);
  if (!queueOrder.includes(episodeId)) {
    queueOrder.push(episodeId);
  }
  updateEpisodeFields(episodeId, { downloadStatus: "queued" });

  if (options?.immediate !== false) {
    pumpQueue(options?.fetchImpl);
  }
  return jobs.get(episodeId) ?? job;
}

export function pauseOfflineDownload(episodeId: string): OfflineDownloadJob | null {
  const job = jobs.get(episodeId);
  if (!job) return null;

  const idx = queueOrder.indexOf(episodeId);
  if (idx !== -1) {
    queueOrder.splice(idx, 1);
    job.status = "paused";
    job.updatedAt = Date.now();
    updateEpisodeFields(episodeId, { downloadStatus: "paused" });
    return job;
  }

  const active = activeTasks.get(episodeId);
  if (active) {
    active.reason = "pause";
    active.controller.abort();
    job.status = "paused";
    job.updatedAt = Date.now();
  }
  return job;
}

export function cancelOfflineDownload(episodeId: string): OfflineDownloadJob | null {
  const job = jobs.get(episodeId);
  if (!job) return null;

  const idx = queueOrder.indexOf(episodeId);
  if (idx !== -1) {
    queueOrder.splice(idx, 1);
  }

  const active = activeTasks.get(episodeId);
  if (active) {
    active.reason = "cancel";
    active.controller.abort();
  }

  removePartFiles(episodeId);
  job.status = "cancelled";
  job.progress = 0;
  job.downloadedBytes = 0;
  job.error = undefined;
  job.updatedAt = Date.now();
  updateEpisodeFields(episodeId, { downloadStatus: "none" });

  return job;
}

export function removeOfflineDownload(episodeId: string): void {
  cancelOfflineDownload(episodeId);
  jobs.delete(episodeId);

  const ep = getEpisodeById(episodeId);
  if (!ep) return;

  if (ep.platform === "local") {
    return;
  }

  const offlineDir = getOfflineDir();
  if (
    ep.localFilePath &&
    isInsideDir(ep.localFilePath, offlineDir) &&
    fs.existsSync(ep.localFilePath)
  ) {
    try {
      fs.unlinkSync(ep.localFilePath);
    } catch {
      // Ignore concurrent removal.
    }
  }

  removePartFiles(episodeId);

  updateEpisodeFields(episodeId, {
    isOffline: false,
    localFilePath: null,
  });
}

export function resetDownloadQueueForTests(): void {
  for (const active of activeTasks.values()) {
    active.reason = "cancel";
    active.controller.abort();
  }
  activeTasks.clear();
  queueOrder.length = 0;
  jobs.clear();
}

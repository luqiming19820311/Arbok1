import { getEpisodeById, updateEpisodeFields } from "./db";
import { proxyFetch } from "./proxy";
import { isHlsManifestUrl, parseYouTubeHardExpiry, resolveYouTubeStreamAndSubtitles } from "./adapters/youtube";
import { getEpisodeVideoVersion, rememberStreamHeaders } from "./stream-headers";

const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const HLS_HARD_EXPIRY_GRACE_MS = 20 * 60 * 1000;

interface PriorHlsEpoch {
  epoch: number;
  hardExpiresAt: number;
  headers?: Record<string, string>;
  allowedUrls: Set<string>;
}

interface CachedHlsManifest {
  url: string;
  /** Proactive refresh threshold for new master manifest requests (typically expire - 20m). */
  expiresAt: number;
  /** Upstream signature expiry until which already-minted segments remain valid. */
  hardExpiresAt: number;
  headers?: Record<string, string>;
  epoch: number;
  allowedUrls: Set<string>;
  /** Previously active epochs still within their upstream hard expiry so concurrent players keep streaming. */
  previousEntries: PriorHlsEpoch[];
}

let nextHlsEpoch = 1;
const hlsManifestByEpisode = new Map<string, CachedHlsManifest>();
const inFlightHlsResolve = new Map<string, Promise<CachedHlsManifest | null>>();

function registerAllowedHlsUrl(episodeId: string, expectedEpoch: number, url: string) {
  const entry = hlsManifestByEpisode.get(episodeId);
  if (!entry) return;
  const now = Date.now();
  const target =
    entry.epoch === expectedEpoch
      ? entry
      : entry.previousEntries.find((p) => p.epoch === expectedEpoch);
  if (!target || target.hardExpiresAt <= now) return;
  if (target.allowedUrls.size >= 20_000) return;
  target.allowedUrls.add(url);
}

export function clearEpisodeHlsCache(episodeId: string, expectedEpoch?: number) {
  if (expectedEpoch === undefined) {
    hlsManifestByEpisode.delete(episodeId);
    return;
  }
  const entry = hlsManifestByEpisode.get(episodeId);
  if (!entry) return;
  if (entry.epoch === expectedEpoch) {
    const now = Date.now();
    const remainingPriors = entry.previousEntries.filter((p) => p.hardExpiresAt > now);
    if (remainingPriors.length === 0) {
      hlsManifestByEpisode.delete(episodeId);
    } else {
      entry.expiresAt = 0;
      entry.hardExpiresAt = 0;
      entry.allowedUrls.clear();
      entry.previousEntries = remainingPriors;
    }
    return;
  }
  entry.previousEntries = entry.previousEntries.filter((p) => p.epoch !== expectedEpoch);
}

export function getEpisodeHlsEpoch(episodeId: string): number {
  return hlsManifestByEpisode.get(episodeId)?.epoch ?? 0;
}

export function cacheEpisodeHlsManifest(
  episodeId: string,
  url?: string,
  expiresAt?: number,
  headers?: Record<string, string>,
  options?: { expectedEpoch?: number; hardExpiresAt?: number; preserveFresh?: boolean }
): CachedHlsManifest | null {
  if (!url || !isAllowedYouTubeHlsUrl(url)) return null;
  const now = Date.now();
  const existing = hlsManifestByEpisode.get(episodeId);
  if (
    existing &&
    existing.expiresAt > now &&
    (options?.preserveFresh ||
      (options?.expectedEpoch !== undefined && existing.epoch !== options.expectedEpoch))
  ) {
    return existing;
  }
  if (hlsManifestByEpisode.size >= 120 && !existing) {
    const oldest = hlsManifestByEpisode.keys().next().value;
    if (oldest) clearEpisodeHlsCache(oldest);
  }
  const refreshAt = expiresAt ?? now + 3 * 3600 * 1000;
  const parsedHard = parseYouTubeHardExpiry(url);
  const hardExpiresAt =
    options?.hardExpiresAt !== undefined
      ? options.hardExpiresAt
      : parsedHard !== null
        ? parsedHard
        : refreshAt > now
          ? refreshAt + HLS_HARD_EXPIRY_GRACE_MS
          : refreshAt;
  const effectiveRefreshAt = Math.min(refreshAt, hardExpiresAt);

  const previousEntries: PriorHlsEpoch[] = [];
  if (existing) {
    if (existing.hardExpiresAt > now && existing.allowedUrls.size > 0) {
      previousEntries.push({
        epoch: existing.epoch,
        hardExpiresAt: existing.hardExpiresAt,
        headers: existing.headers,
        allowedUrls: existing.allowedUrls,
      });
    }
    for (const prior of existing.previousEntries) {
      if (prior.hardExpiresAt > now && prior.allowedUrls.size > 0 && previousEntries.length < 2) {
        previousEntries.push(prior);
      }
    }
  }

  const entry: CachedHlsManifest = {
    url,
    expiresAt: effectiveRefreshAt,
    hardExpiresAt,
    headers,
    epoch: nextHlsEpoch++,
    allowedUrls: new Set<string>(),
    previousEntries,
  };
  hlsManifestByEpisode.set(episodeId, entry);
  return entry;
}

export function isAllowedYouTubeHlsUrl(raw: string): boolean {
  const parsed = URL.parse(raw);
  if (!parsed || parsed.protocol !== "https:") return false;
  if (parsed.port || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host.endsWith(".googlevideo.com")
  );
}

function readM3u8Attr(line: string, key: string): string | null {
  const re = new RegExp(`(?:^|[:,\\s])${key}=(?:"([^"]+)"|([^,\\s]+))`);
  const m = line.match(re);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** Keep only original-language audio renditions when YouTube includes AI-dubbed tracks (SubCast pattern). */
export function filterOriginalAudioOnly(playlist: string): string {
  const lines = playlist.split(/\r?\n/);
  const audioLines = lines.filter(
    (l) => l.startsWith("#EXT-X-MEDIA:") && readM3u8Attr(l, "TYPE") === "AUDIO"
  );
  const langs = new Set(
    audioLines.map((l) => readM3u8Attr(l, "LANGUAGE")).filter((v): v is string => Boolean(v))
  );
  if (langs.size < 2) return playlist;

  const isOrig = (l: string) => {
    const name = (readM3u8Attr(l, "NAME") ?? "").toLowerCase();
    const tags = readM3u8Attr(l, "YT-EXT-XTAGS") ?? "";
    return name.includes("original") || tags.includes("acont=original");
  };
  const chosenLine =
    audioLines.find(isOrig) ??
    audioLines.find((l) => readM3u8Attr(l, "DEFAULT") === "YES");
  const keepLang = chosenLine ? readM3u8Attr(chosenLine, "LANGUAGE") : null;
  if (!keepLang) return playlist;

  const keepGroups = new Set(
    audioLines
      .filter((l) => readM3u8Attr(l, "LANGUAGE") === keepLang)
      .map((l) => readM3u8Attr(l, "GROUP-ID"))
      .filter((v): v is string => Boolean(v))
  );
  let hasDefault = audioLines.some(
    (l) =>
      readM3u8Attr(l, "LANGUAGE") === keepLang &&
      readM3u8Attr(l, "DEFAULT") === "YES"
  );

  const out: string[] = [];
  let skipNextUri = false;
  for (const line of lines) {
    if (skipNextUri) {
      if (!line.startsWith("#") && line.trim()) skipNextUri = false;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA:") && readM3u8Attr(line, "TYPE") === "AUDIO") {
      const lang = readM3u8Attr(line, "LANGUAGE");
      if (lang && lang !== keepLang) continue;
      if (!hasDefault) {
        hasDefault = true;
        if (line.includes("DEFAULT=NO")) {
          out.push(line.replace("DEFAULT=NO", "DEFAULT=YES"));
          continue;
        }
        if (!readM3u8Attr(line, "DEFAULT")) {
          out.push(`${line},DEFAULT=YES`);
          continue;
        }
      }
    }
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const group = readM3u8Attr(line, "AUDIO");
      if (group && keepGroups.size > 0 && !keepGroups.has(group)) {
        skipNextUri = true;
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

export function rewriteHlsPlaylist(
  playlist: string,
  baseUrl: string,
  proxyPath: string,
  onAllowUrl?: (resolvedUrl: string) => void
): string {
  const wrap = (raw: string) => {
    const resolved = URL.parse(raw.trim(), baseUrl)?.href;
    if (!resolved || !isAllowedYouTubeHlsUrl(resolved)) return raw;
    onAllowUrl?.(resolved);
    return `${proxyPath}?u=${encodeURIComponent(resolved)}`;
  };
  return playlist
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${wrap(uri)}"`);
      }
      return wrap(line);
    })
    .join("\n");
}

async function fetchValidatedHlsUpstream(
  initialUrl: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  deadlineMs?: number | null
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= 3; hop += 1) {
    if (!isAllowedYouTubeHlsUrl(currentUrl)) {
      throw new Error("不支持的上游 HLS 重定向地址");
    }
    let signal: AbortSignal | undefined;
    if (deadlineMs !== undefined && deadlineMs !== null) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 2500) {
        throw new Error("上游 HLS 清单请求超时");
      }
      signal = AbortSignal.timeout(remaining);
    }
    const response = await fetchImpl(currentUrl, {
      headers,
      redirect: "manual",
      ...(signal ? { signal } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return { response, finalUrl: currentUrl };
      const nextUrl = URL.parse(location, currentUrl)?.href;
      if (!nextUrl || !isAllowedYouTubeHlsUrl(nextUrl)) {
        throw new Error("不支持的上游 HLS 重定向地址");
      }
      currentUrl = nextUrl;
      continue;
    }
    return { response, finalUrl: response.url || currentUrl };
  }
  throw new Error("上游 HLS 重定向次数过多");
}

async function readTextWithDeadline(
  response: Response,
  deadlineMs?: number | null
): Promise<string> {
  if (deadlineMs === undefined || deadlineMs === null) {
    return response.text();
  }
  const remaining = deadlineMs - Date.now();
  if (remaining <= 100) {
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel failure.
    }
    throw new Error("上游 HLS 清单读取超时");
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      response.text(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void response.body?.cancel().catch(() => {});
          reject(new Error("上游 HLS 清单读取超时"));
        }, remaining);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function resolveEpisodeHls(
  episodeId: string,
  fetchImpl: typeof fetch,
  deadlineMs: number
): Promise<CachedHlsManifest | null> {
  const cached = hlsManifestByEpisode.get(episodeId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  const existing = inFlightHlsResolve.get(episodeId);
  if (existing) return existing;

  const task = (async () => {
    const ep = getEpisodeById(episodeId);
    if (!ep || ep.platform !== "youtube") return null;
    const epochBefore = getEpisodeHlsEpoch(episodeId);
    const videoVerBefore = getEpisodeVideoVersion(episodeId);
    const remainingBudget = Math.max(0, deadlineMs - Date.now());
    if (remainingBudget <= 1000) {
      throw new Error("HLS 流解析超时");
    }
    const resolved = await resolveYouTubeStreamAndSubtitles(ep.pageUrl, {
      fetchSubtitles: false,
      fetchImpl,
      needDirectVideo: false,
      attemptTimeoutMs: 18_000,
      deadlineMs,
    });
    const currentHlsEpoch = getEpisodeHlsEpoch(episodeId);
    const hlsSuperseded =
      currentHlsEpoch !== epochBefore &&
      (hlsManifestByEpisode.get(episodeId)?.expiresAt ?? 0) > Date.now();
    const videoUnchanged = getEpisodeVideoVersion(episodeId) === videoVerBefore;
    const latestEp = getEpisodeById(episodeId) ?? ep;
    if (!hlsSuperseded && (resolved.videoUrl || resolved.audioUrl)) {
      rememberStreamHeaders(resolved.videoUrl, resolved.videoHeaders);
      rememberStreamHeaders(resolved.audioUrl, resolved.audioHeaders);
      const canWriteVideo =
        Boolean(resolved.videoUrl) && videoUnchanged && !latestEp.videoUrl;
      updateEpisodeFields(ep.id, {
        ...(resolved.audioUrl && !latestEp.audioUrl ? { audioUrl: resolved.audioUrl } : {}),
        ...(canWriteVideo
          ? { videoUrl: resolved.videoUrl, streamExpiresAt: resolved.streamExpiresAt }
          : isHlsManifestUrl(latestEp.videoUrl)
            ? { videoUrl: null }
            : {}),
        durationSec: resolved.durationSec || latestEp.durationSec,
      });
    } else if (isHlsManifestUrl(latestEp.videoUrl)) {
      updateEpisodeFields(ep.id, { videoUrl: null });
    }
    if (!resolved.hlsManifestUrl || !isAllowedYouTubeHlsUrl(resolved.hlsManifestUrl)) {
      const latest = hlsManifestByEpisode.get(episodeId);
      return latest && latest.expiresAt > Date.now() ? latest : null;
    }
    return cacheEpisodeHlsManifest(
      episodeId,
      resolved.hlsManifestUrl,
      resolved.streamExpiresAt,
      resolved.hlsHeaders,
      { expectedEpoch: epochBefore }
    );
  })();

  inFlightHlsResolve.set(episodeId, task);
  try {
    return await task;
  } finally {
    if (inFlightHlsResolve.get(episodeId) === task) {
      inFlightHlsResolve.delete(episodeId);
    }
  }
}

export async function proxyEpisodeHls(
  episodeId: string,
  targetUrl: string | null,
  rangeHeader: string | null,
  fetchImpl: typeof fetch = proxyFetch
): Promise<Response> {
  const proxyPath = `/api/episodes/${encodeURIComponent(episodeId)}/hls`;
  // Single end-to-end 45s budget for master manifest requests (strictly within hls.js's 55s manifestLoadPolicy).
  const masterDeadlineMs = !targetUrl ? Date.now() + 45_000 : null;
  let upstreamUrl = targetUrl;
  let activeEntry: CachedHlsManifest | null = hlsManifestByEpisode.get(episodeId) ?? null;
  let matchedEpoch: number | null = null;
  let matchedHeaders: Record<string, string> | undefined;

  if (!upstreamUrl) {
    try {
      const resolvePromise = resolveEpisodeHls(episodeId, fetchImpl, masterDeadlineMs!);
      // Prevent unhandledRejection if the request times out before the shared background resolve settles.
      resolvePromise.catch(() => {});
      const remaining = masterDeadlineMs! - Date.now();
      if (remaining <= 100) {
        throw new Error("HLS 流解析超时");
      }
      let resolveTimer: ReturnType<typeof setTimeout> | null = null;
      const entry = await Promise.race([
        resolvePromise,
        new Promise<never>((_resolve, reject) => {
          resolveTimer = setTimeout(() => reject(new Error("HLS 流解析超时")), remaining);
        }),
      ]).finally(() => {
        if (resolveTimer !== null) clearTimeout(resolveTimer);
      });
      if (!entry) {
        return Response.json({ error: "当前视频暂无可用的 HLS 高清流" }, { status: 404 });
      }
      activeEntry = entry;
      upstreamUrl = entry.url;
      matchedEpoch = entry.epoch;
      matchedHeaders = entry.headers;
    } catch (error) {
      const message = error instanceof Error ? error.message : "HLS 流解析失败";
      return Response.json({ error: message }, { status: 502 });
    }
  } else {
    if (!isAllowedYouTubeHlsUrl(upstreamUrl)) {
      return Response.json({ error: "不支持的上游 HLS 地址" }, { status: 400 });
    }
    const now = Date.now();
    if (activeEntry) {
      activeEntry.previousEntries = activeEntry.previousEntries.filter(
        (p) => p.hardExpiresAt > now
      );
      if (activeEntry.hardExpiresAt > now && activeEntry.allowedUrls.has(upstreamUrl)) {
        matchedEpoch = activeEntry.epoch;
        matchedHeaders = activeEntry.headers;
      } else {
        const prior = activeEntry.previousEntries.find((p) =>
          p.allowedUrls.has(upstreamUrl!)
        );
        if (prior) {
          matchedEpoch = prior.epoch;
          matchedHeaders = prior.headers;
        } else if (activeEntry.hardExpiresAt <= now && activeEntry.previousEntries.length === 0) {
          clearEpisodeHlsCache(episodeId, activeEntry.epoch);
        }
      }
    }
    if (matchedEpoch === null) {
      return Response.json({ error: "未授权的 HLS 分片地址" }, { status: 403 });
    }
  }

  const requestEpoch = matchedEpoch;
  const headers = matchedHeaders;
  const reqHeaders: Record<string, string> = {
    "User-Agent": headers?.["User-Agent"] || DEFAULT_UA,
  };
  if (rangeHeader) reqHeaders.Range = rangeHeader;

  try {
    const { response: upstream, finalUrl } = await fetchValidatedHlsUpstream(
      upstreamUrl,
      reqHeaders,
      fetchImpl,
      masterDeadlineMs
    );
    if (!upstream.ok && upstream.status !== 206) {
      if (upstream.status === 403 || upstream.status === 410) {
        clearEpisodeHlsCache(episodeId, requestEpoch);
      }
      return Response.json(
        { error: `上游 HLS 响应 ${upstream.status}` },
        { status: 502 }
      );
    }

    const contentType = (upstream.headers.get("content-type") ?? "").toLowerCase();
    const isManifest =
      !targetUrl ||
      contentType.includes("mpegurl") ||
      finalUrl.includes(".m3u8") ||
      finalUrl.includes("/manifest/hls");

    if (isManifest) {
      const raw = await readTextWithDeadline(upstream, masterDeadlineMs);
      const filtered = raw.includes("#EXT-X-MEDIA:")
        ? filterOriginalAudioOnly(raw)
        : raw;
      const rewritten = rewriteHlsPlaylist(filtered, finalUrl, proxyPath, (u) =>
        registerAllowedHlsUrl(episodeId, requestEpoch, u)
      );
      return new Response(rewritten, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    const outHeaders = new Headers();
    for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const val = upstream.headers.get(key);
      if (val) outHeaders.set(key, val);
    }
    outHeaders.set("Cache-Control", "no-store");
    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "代理 HLS 流失败";
    return Response.json({ error: message }, { status: 502 });
  }
}

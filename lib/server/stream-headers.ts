const resolvedHeadersByUrl = new Map<string, Record<string, string>>();
const resolvedExpiryByUrl = new Map<string, number>();
const videoVersionByEpisode = new Map<string, number>();

export function getEpisodeVideoVersion(episodeId: string): number {
  return videoVersionByEpisode.get(episodeId) ?? 0;
}

export function bumpEpisodeVideoVersion(episodeId: string): number {
  const next = (videoVersionByEpisode.get(episodeId) ?? 0) + 1;
  if (videoVersionByEpisode.size >= 500 && !videoVersionByEpisode.has(episodeId)) {
    const oldest = videoVersionByEpisode.keys().next().value;
    if (oldest) videoVersionByEpisode.delete(oldest);
  }
  videoVersionByEpisode.set(episodeId, next);
  return next;
}

export function rememberStreamHeaders(
  url?: string,
  headers?: Record<string, string>
): void {
  if (!url || !headers) return;
  if (resolvedHeadersByUrl.size >= 200) {
    const oldest = resolvedHeadersByUrl.keys().next().value;
    if (oldest) resolvedHeadersByUrl.delete(oldest);
  }
  resolvedHeadersByUrl.set(url, headers);
}

export function getRememberedStreamHeaders(
  url?: string
): Record<string, string> | undefined {
  if (!url) return undefined;
  return resolvedHeadersByUrl.get(url);
}

export function rememberStreamExpiry(url?: string, expiresAt?: number): void {
  if (!url || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return;
  if (resolvedExpiryByUrl.size >= 200) {
    const oldest = resolvedExpiryByUrl.keys().next().value;
    if (oldest) resolvedExpiryByUrl.delete(oldest);
  }
  resolvedExpiryByUrl.set(url, expiresAt);
}

export function getRememberedStreamExpiry(url?: string): number | undefined {
  if (!url) return undefined;
  return resolvedExpiryByUrl.get(url);
}

/**
 * Strict allowlist for binary media stream Content-Types.
 * Blocks HTML, JSON / problem+json, XML, images, HLS playlists, PDFs, etc.
 */
export function isAllowedMediaMime(
  rawContentType: string | null | undefined,
  expected: "video" | "audio" | "any"
): boolean {
  const mime = (rawContentType ?? "").split(";")[0].trim().toLowerCase();
  if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") {
    return true;
  }
  if (mime.includes("mpegurl")) return false;
  if (expected === "video") {
    return mime.startsWith("video/") || mime === "application/mp4";
  }
  if (expected === "audio") {
    return (
      mime.startsWith("audio/") ||
      mime.startsWith("video/") ||
      mime === "application/mp4" ||
      mime === "application/ogg"
    );
  }
  return (
    mime.startsWith("video/") ||
    mime.startsWith("audio/") ||
    mime === "application/mp4" ||
    mime === "application/ogg"
  );
}

import type { Episode } from "@/components/arbok/types";
import { proxyFetch } from "../proxy";
import {
  extractVideosFromYtInitialData,
  parseYouTubeAtomFeed,
} from "./youtube-fast";

const YT_WEB_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface CandidateVideo {
  id: string;
  title: string;
  publishedAt?: number;
  durationSec?: number;
}

const BUILTIN_CHANNELS_BY_KEY: Record<string, string> = {
  // Verified 16:9 video podcast channels (referenced from SubCast curated_video & verified live)
  crossing: "UCqoy3g7ZH24j2mLOq_nbKrQ",
  十字路口crossing: "UCqoy3g7ZH24j2mLOq_nbKrQ",
  罗永浩的十字路口: "UC33VP_gIBzCVcEvaGKBocZA",
  乱翻书: "UC0nqbhVSVHP9KVkHHBn58sw",
  "42章经": "UCirUGhuiz6m85eKO8n3Picw",
  "42zhangjing": "UCirUGhuiz6m85eKO8n3Picw",
  张小珺: "UC3Sv1JuKpbOx3csUO8FAo5g",
  张小珺jùn商业访谈录: "UC3Sv1JuKpbOx3csUO8FAo5g",
  张小珺商业访谈录: "UC3Sv1JuKpbOx3csUO8FAo5g",
  知行小酒馆: "UC3ezayOvLhJRk5L0QRg_bfQ",
  面基: "UCroOLbclmz0FOit7d2Xe0PQ",
  nexttoken: "UC_9pr_usdNG29RauPFwIFQw",
  allin: "UCESLZhusAkFfsNsApnjF_Cg",
  allinpodcast: "UCESLZhusAkFfsNsApnjF_Cg",
  allinwithchamathjasonsacksfriedberg: "UCESLZhusAkFfsNsApnjF_Cg",
  nopriors: "UCSI7h9hydQ40K5MJHnCrQvw",
  unsupervisedlearning: "UCUl-s_Vp-Kkk_XVyDylNwLA",
  无监督学习: "UCUl-s_Vp-Kkk_XVyDylNwLA",
  cognitiverevolution: "UCjNRVMBVI30Sak_p6HRWhIA",
  thecognitiverevolution: "UCjNRVMBVI30Sak_p6HRWhIA",
  // Known audio-only shows (avoid false YouTube matches)
  ai炼金术: "none",
  aialchemy: "none",
  三五环: "none",
  晚点聊latetalk: "none",
  晚点聊: "none",
};

const BUILTIN_CHANNELS_BY_XYZ_PID: Record<string, string> = {
  "60502e253c92d4f62c2a9577": "UCqoy3g7ZH24j2mLOq_nbKrQ", // 十字路口Crossing
  "68981df29e7bcd326eb91d88": "UC33VP_gIBzCVcEvaGKBocZA", // 罗永浩的十字路口
  "61358d971c5d56efe5bcb5d2": "UC0nqbhVSVHP9KVkHHBn58sw", // 乱翻书
  "648b0b641c48983391a63f98": "UCirUGhuiz6m85eKO8n3Picw", // 42章经
  "5e91543a418a84a04666d32f": "UCESLZhusAkFfsNsApnjF_Cg", // All-In
};

const CACHE_TTL_MS = 30 * 60 * 1000;
const discoveredChannelCache = new Map<
  string,
  { channelId: string | null; at: number }
>();
const channelVideosCache = new Map<
  string,
  { videos: CandidateVideo[]; at: number }
>();
const widescreenCache = new Map<string, boolean>();

export function clearPodcastVideoCaches(): void {
  discoveredChannelCache.clear();
  channelVideosCache.clear();
  widescreenCache.clear();
}

export function normalizeShowKey(raw: string): string {
  return raw
    .split(" · ")[0]
    .replace(/中文精读|精读|文稿/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function resolveBuiltinYouTubeChannel(
  showName: string,
  sourceUrl?: string
): string | null | undefined {
  if (sourceUrl) {
    const pidMatch = sourceUrl.match(/xiaoyuzhoufm\.com\/podcast\/([a-f0-9]+)/i);
    if (pidMatch && BUILTIN_CHANNELS_BY_XYZ_PID[pidMatch[1]]) {
      return BUILTIN_CHANNELS_BY_XYZ_PID[pidMatch[1]];
    }
  }
  const key = normalizeShowKey(showName);
  if (!key) return undefined;
  if (key in BUILTIN_CHANNELS_BY_KEY) {
    const val = BUILTIN_CHANNELS_BY_KEY[key];
    return val === "none" ? null : val;
  }
  for (const [k, val] of Object.entries(BUILTIN_CHANNELS_BY_KEY)) {
    if (k.length >= 4 && key.startsWith(k)) {
      return val === "none" ? null : val;
    }
  }
  return undefined;
}

export function normalizeTitleText(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function extractEpisodeNumber(title: string): number | null {
  const m = title.match(
    /(?:^\s*(\d{1,4})\s*[.、．:：]\s|(?:\bEP\.?\s*|#\s*|第\s*)0*(\d{1,4})\b)/i
  );
  if (!m) return null;
  const parsed = Number.parseInt(m[1] ?? m[2] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function titleBigrams(s: string): Set<string> {
  const chars = Array.from(normalizeTitleText(s));
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i++) {
    out.add(chars[i] + chars[i + 1]);
  }
  return out;
}

function titleSimilarity(a: string, b: string): number {
  const x = titleBigrams(a);
  const y = titleBigrams(b);
  if (x.size === 0 || y.size === 0) return 0;
  let inter = 0;
  for (const bg of x) {
    if (y.has(bg)) inter += 1;
  }
  return inter / Math.min(x.size, y.size);
}

const ASCII_STOP = new Set([
  "with", "from", "this", "that", "about", "into", "more", "what", "when", "your",
  "their", "have", "will", "just", "interview", "podcast", "episode", "hour", "hours",
  "part", "full", "official", "video", "audio", "live", "talk", "chat", "show",
  "channel", "story", "world", "model", "models", "china", "tech", "founder",
  "startup", "company", "future", "people", "human", "life", "work", "time", "year",
  "years", "first", "second", "third", "inside", "behind", "journey", "agent", "agents",
  "open", "source",
]);

function extractDistinctiveAsciiTokens(s: string): Set<string> {
  const tokens = s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  const out = new Set<string>();
  for (const tok of tokens) {
    if (/^\d+$/.test(tok) || ASCII_STOP.has(tok)) continue;
    out.add(tok);
  }
  return out;
}

export function bestMatchVideoForEpisode(
  title: string,
  publishedAt: number | undefined,
  videos: CandidateVideo[],
  usedIds: Set<string>
): CandidateVideo | null {
  const n = normalizeTitleText(title);
  if (Array.from(n).length < 6) return null;
  const num = extractEpisodeNumber(title);
  let best: { score: number; video: CandidateVideo } | null = null;

  for (const v of videos) {
    if (usedIds.has(v.id)) continue;
    const nv = normalizeTitleText(v.title);
    const dayDiff =
      typeof publishedAt === "number" && typeof v.publishedAt === "number"
        ? Math.abs(publishedAt - v.publishedAt) / 86_400_000
        : null;
    if (dayDiff !== null && dayDiff > 60) continue;

    const sim = titleSimilarity(title, v.title);
    const sameNum = num !== null && num === extractEpisodeNumber(v.title);
    const nLen = Array.from(n).length;
    const nvLen = Array.from(nv).length;
    const contained =
      nv === n || (nLen >= 8 && nv.includes(n)) || (nvLen >= 12 && n.includes(nv));

    let score = -1;
    if (contained) score = 3 + sim;
    else if (sameNum && ((dayDiff !== null && dayDiff <= 10) || sim >= 0.35)) score = 2 + sim;
    else if (sim >= 0.8 || (sim >= 0.6 && dayDiff !== null && dayDiff <= 7)) score = 1 + sim;
    else continue;

    if (!best || score > best.score) best = { score, video: v };
  }
  return best?.video ?? null;
}

export function resolveRealWidescreenMatches(
  episodes: Array<{ title: string; durationSec?: number }>,
  videos: CandidateVideo[],
  matched: Array<{ epIdx: number; vidIdx: number }>,
  wideMap: Map<string, boolean>
): Array<{ epIdx: number; vidIdx: number }> {
  const matchedVidSet = new Set(matched.map((m) => m.vidIdx));
  const assigned = new Set<string>();
  const out: Array<{ epIdx: number; vidIdx: number }> = [];
  const pendingStatic: Array<{ epIdx: number; vidIdx: number }> = [];

  for (const item of matched) {
    const v = videos[item.vidIdx];
    if (wideMap.get(v.id) !== false) {
      assigned.add(v.id);
      out.push(item);
    } else {
      pendingStatic.push(item);
    }
  }

  for (const { epIdx, vidIdx } of pendingStatic) {
    const ep = episodes[epIdx];
    const v = videos[vidIdx];
    const dRef = (v.durationSec && v.durationSec >= 300 ? v.durationSec : undefined) ??
      (ep.durationSec && ep.durationSec >= 300 ? ep.durationSec : undefined);
    const refTokens = new Set([
      ...extractDistinctiveAsciiTokens(v.title),
      ...extractDistinctiveAsciiTokens(ep.title),
    ]);

    let best: { score: number; idx: number } | null = null;
    for (const off of [-1, 1, -2, 2]) {
      const j = vidIdx + off;
      if (j < 0 || j >= videos.length) continue;
      const cand = videos[j];
      if (assigned.has(cand.id) || matchedVidSet.has(j)) continue;
      if (wideMap.get(cand.id) !== true) continue;

      const dCand = cand.durationSec && cand.durationSec >= 300 ? cand.durationSec : undefined;
      const durPair =
        dRef && dCand ? { diff: Math.abs(dRef - dCand), ratio: Math.abs(dRef - dCand) / Math.max(dRef, dCand) } : null;
      const durClose = Boolean(durPair && (durPair.diff <= 180 || durPair.ratio <= 0.05));

      if (durPair && dCand) {
        const other = j > vidIdx ? j + 1 : j - 1;
        if (other >= 0 && other < videos.length && other !== vidIdx && wideMap.get(videos[other].id) === false) {
          const od = videos[other].durationSec;
          if (od && od >= 300 && Math.abs(od - dCand) + 30 < durPair.diff) continue;
        }
      }

      let shared = 0;
      for (const tok of extractDistinctiveAsciiTokens(cand.title)) {
        if (refTokens.has(tok)) shared += 1;
      }
      const immediate = Math.abs(off) === 1;
      let score = -1;
      if (durClose) {
        score = 2 - (durPair?.ratio ?? 0) + (immediate ? 0.3 : 0) + shared * 0.1;
      } else if (immediate && (shared >= 2 || (shared >= 1 && (!durPair || durPair.ratio <= 0.35)))) {
        score = 1.4 + shared * 0.2;
      } else {
        continue;
      }
      if (!best || score > best.score) best = { score, idx: j };
    }
    if (best) {
      assigned.add(videos[best.idx].id);
      out.push({ epIdx, vidIdx: best.idx });
    }
  }
  return out;
}

function preferChineseLocale(showName: string, episodes: Array<{ title: string }>): boolean {
  const sample = `${showName} ${episodes.slice(0, 5).map((e) => e.title).join(" ")}`;
  return /[\u4e00-\u9fff]/.test(sample);
}

async function fetchTextSafe(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 7000,
  acceptLanguage = "zh-CN,zh;q=0.9,en;q=0.8"
): Promise<string | null> {
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": YT_WEB_UA, "Accept-Language": acceptLanguage },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function probeWidescreenBatch(
  ids: string[],
  fetchImpl: typeof fetch
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    if (widescreenCache.has(id)) result.set(id, widescreenCache.get(id)!);
    else missing.push(id);
  }
  await Promise.all(
    missing.slice(0, 24).map(async (id) => {
      const text = await fetchTextSafe(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`,
        fetchImpl,
        5000
      );
      if (!text) return;
      try {
        const data = JSON.parse(text) as { width?: number; height?: number };
        if (data.width && data.height) {
          const isWide = data.width * 2 >= data.height * 3;
          widescreenCache.set(id, isWide);
          result.set(id, isWide);
        }
      } catch {
        // Ignore invalid oEmbed response.
      }
    })
  );
  return result;
}

async function fetchFeedVideos(channelId: string, fetchImpl: typeof fetch): Promise<CandidateVideo[]> {
  const xml = await fetchTextSafe(
    `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    fetchImpl,
    7000
  );
  if (!xml) return [];
  return parseYouTubeAtomFeed(xml).entries.map((e) => ({
    id: e.videoId,
    title: e.title,
    publishedAt: e.publishedAt,
    durationSec: e.durationSec,
  }));
}

async function fetchChannelVideos(
  channelId: string,
  fetchImpl: typeof fetch,
  preferZh: boolean
): Promise<CandidateVideo[]> {
  const cacheKey = `${channelId}:${preferZh ? "zh" : "en"}`;
  const cached = channelVideosCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.videos;

  const hl = preferZh ? "zh-CN" : "en";
  const acceptLang = preferZh ? "zh-CN,zh;q=0.9" : "en-US,en;q=0.9";
  const longFormList = `UULF${channelId.slice(2)}`;
  const uploadsList = `UU${channelId.slice(2)}`;
  const [feed, longFormHtml, uploadsHtml] = await Promise.all([
    fetchFeedVideos(channelId, fetchImpl),
    fetchTextSafe(
      `https://www.youtube.com/playlist?list=${longFormList}&hl=${hl}`,
      fetchImpl,
      7500,
      acceptLang
    ),
    fetchTextSafe(
      `https://www.youtube.com/playlist?list=${uploadsList}&hl=${hl}`,
      fetchImpl,
      7500,
      acceptLang
    ),
  ]);
  const out = [...feed];
  const byId = new Map(out.map((v) => [v.id, v]));
  const mergeHtml = (html: string | null) => {
    if (!html) return;
    for (const entry of extractVideosFromYtInitialData(html)) {
      const existing = byId.get(entry.videoId);
      if (existing) {
        if (!existing.durationSec && entry.durationSec) existing.durationSec = entry.durationSec;
      } else {
        const v: CandidateVideo = {
          id: entry.videoId,
          title: entry.title,
          publishedAt: entry.publishedAt,
          durationSec: entry.durationSec,
        };
        byId.set(v.id, v);
        out.push(v);
      }
    }
  };
  mergeHtml(longFormHtml);
  mergeHtml(uploadsHtml);
  if (out.length > 0) channelVideosCache.set(cacheKey, { videos: out, at: Date.now() });
  return out;
}

async function discoverYouTubeChannel(
  showName: string,
  episodes: Episode[],
  fetchImpl: typeof fetch,
  preferZh: boolean
): Promise<string | null> {
  const query = showName.split(" · ")[0].replace(/中文精读|精读|文稿/g, "").trim();
  if (!query) return null;
  const hl = preferZh ? "zh-CN" : "en";
  const acceptLang = preferZh ? "zh-CN,zh;q=0.9" : "en-US,en;q=0.9";
  const channelIds: string[] = [];
  const seen = new Set<string>();
  const re = /"channelRenderer"\s*:\s*\{\s*"channelId"\s*:\s*"(UC[0-9A-Za-z_-]{22})"/g;

  for (let attempt = 0; attempt < 2 && channelIds.length === 0; attempt++) {
    const html = await fetchTextSafe(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAg%253D%253D&hl=${hl}`,
      fetchImpl,
      7000,
      acceptLang
    );
    if (!html) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null && channelIds.length < 3) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        channelIds.push(m[1]);
      }
    }
  }
  if (channelIds.length === 0) return null;

  const recent = [...episodes].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).slice(0, 30);
  const feeds = await Promise.all(channelIds.map((ch) => fetchFeedVideos(ch, fetchImpl)));
  let best: { score: number; channelId: string; samples: string[] } | null = null;
  const emptyUsed = new Set<string>();

  for (let i = 0; i < channelIds.length; i++) {
    const vids = feeds[i];
    let score = 0;
    for (const ep of recent) {
      if (bestMatchVideoForEpisode(ep.title, ep.publishedAt, vids, emptyUsed)) score += 1;
    }
    if (score > (best?.score ?? 0)) {
      best = { score, channelId: channelIds[i], samples: vids.slice(0, 6).map((v) => v.id) };
    }
  }

  const need = recent.length >= 4 ? 2 : 1;
  if (!best || best.score < need) return null;
  const wide = await probeWidescreenBatch(best.samples, fetchImpl);
  if (best.samples.length > 0 && best.samples.every((id) => wide.get(id) === false)) return null;
  return best.channelId;
}

export async function enrichPodcastEpisodesWithYouTubeVideos(
  showName: string,
  episodes: Episode[],
  options?: { sourceUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<number> {
  const targets = episodes.filter((e) => !e.videoUrl);
  if (!showName.trim() || targets.length === 0) return 0;

  const fetchImpl = options?.fetchImpl ?? proxyFetch;
  const builtin = resolveBuiltinYouTubeChannel(showName, options?.sourceUrl);
  if (builtin === null) return 0;
  const preferZh = preferChineseLocale(showName, episodes);

  const run = async (): Promise<number> => {
    let channelId = builtin;
    if (!channelId) {
      const cacheKey = normalizeShowKey(showName);
      const cached = discoveredChannelCache.get(cacheKey);
      if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        channelId = cached.channelId ?? undefined;
      } else {
        const discovered = await discoverYouTubeChannel(showName, episodes, fetchImpl, preferZh);
        discoveredChannelCache.set(cacheKey, { channelId: discovered, at: Date.now() });
        channelId = discovered ?? undefined;
      }
    }
    if (!channelId) return 0;

    const videos = await fetchChannelVideos(channelId, fetchImpl, preferZh);
    if (videos.length === 0) return 0;

    const used = new Set<string>();
    const matched: Array<{ epIdx: number; vidIdx: number }> = [];
    for (let i = 0; i < episodes.length; i++) {
      const ep = episodes[i];
      if (ep.videoUrl) continue;
      const hit = bestMatchVideoForEpisode(ep.title, ep.publishedAt, videos, used);
      if (!hit) continue;
      const vidIdx = videos.findIndex((v) => v.id === hit.id);
      if (vidIdx >= 0) {
        used.add(hit.id);
        matched.push({ epIdx: i, vidIdx });
      }
    }
    if (matched.length === 0) return 0;

    const probeIds: string[] = [];
    for (const { vidIdx } of matched) {
      for (let j = Math.max(0, vidIdx - 2); j <= Math.min(videos.length - 1, vidIdx + 2); j++) {
        probeIds.push(videos[j].id);
      }
    }
    const wide = await probeWidescreenBatch(probeIds, fetchImpl);
    const resolved = resolveRealWidescreenMatches(episodes, videos, matched, wide);

    for (const { epIdx, vidIdx } of resolved) {
      const v = videos[vidIdx];
      const ep = episodes[epIdx];
      ep.videoUrl = `https://www.youtube.com/watch?v=${v.id}`;
      ep.mediaType = "video";
      if (!ep.coverUrl) ep.coverUrl = `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
      if ((!ep.durationSec || ep.durationSec <= 0) && v.durationSec) {
        ep.durationSec = Math.round(v.durationSec);
      }
    }
    return resolved.length;
  };

  try {
    return await Promise.race([
      run(),
      new Promise<number>((resolve) => setTimeout(() => resolve(0), options?.timeoutMs ?? 12000)),
    ]);
  } catch {
    return 0;
  }
}

import crypto from "node:crypto";
import path from "node:path";
import QRCode from "qrcode";
import type {
  Episode,
  Subscription,
  TranscriptSegment,
} from "@/components/arbok/types";
import { runIsolatedSubprocess } from "../asr";
import { resolveBinary } from "../env";
import { getSecret, setSecret } from "../keychain";
import { proxyFetch } from "../proxy";
import { detectLanguageFromText, formatRelativeDate } from "./podcast";

const BILI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const WBI_MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];

let cachedWbiKeys: {
  imgKey: string;
  subKey: string;
  isLogin: boolean;
  fetchedAt: number;
  cookieFingerprint: string;
} | null = null;

export function getBiliHeaders(includeCookie = true): Record<string, string> {
  const cookie = includeCookie ? getSecret("auth:bilibili") : null;
  const headers: Record<string, string> = {
    "User-Agent": BILI_UA,
    Referer: "https://www.bilibili.com/",
    Origin: "https://www.bilibili.com",
  };
  if (cookie) {
    headers.Cookie = cookie.includes("SESSDATA=") ? cookie : `SESSDATA=${cookie}`;
  }
  return headers;
}

function getWbiMixinKey(orig: string): string {
  return WBI_MIXIN_KEY_ENC_TAB.map((idx) => orig[idx] ?? "")
    .join("")
    .slice(0, 32);
}

export function encodeBiliWbiQuery(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string,
  wts = Math.floor(Date.now() / 1000)
): string {
  const mixinKey = getWbiMixinKey(imgKey + subKey);
  const allParams: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    allParams[k] = String(v).replace(/[!'()*]/g, "");
  }
  allParams.wts = String(wts);

  const query = Object.keys(allParams)
    .sort()
    .map(
      (k) => `${encodeURIComponent(k)}=${encodeURIComponent(allParams[k])}`
    )
    .join("&");
  const wRid = crypto
    .createHash("md5")
    .update(query + mixinKey)
    .digest("hex");
  return `${query}&w_rid=${wRid}`;
}

async function fetchBiliWbiKeys(
  fetchImpl: typeof fetch
): Promise<{ imgKey: string; subKey: string; isLogin: boolean } | null> {
  const cookie = getSecret("auth:bilibili") ?? "";
  const fp = crypto.createHash("sha1").update(cookie).digest("hex");
  if (
    cachedWbiKeys &&
    cachedWbiKeys.cookieFingerprint === fp &&
    Date.now() - cachedWbiKeys.fetchedAt < 20 * 60 * 1000
  ) {
    return {
      imgKey: cachedWbiKeys.imgKey,
      subKey: cachedWbiKeys.subKey,
      isLogin: cachedWbiKeys.isLogin,
    };
  }

  try {
    const res = await fetchImpl("https://api.bilibili.com/x/web-interface/nav", {
      headers: getBiliHeaders(),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        isLogin?: boolean;
        wbi_img?: { img_url?: string; sub_url?: string };
      };
    };
    const imgUrl = json.data?.wbi_img?.img_url ?? "";
    const subUrl = json.data?.wbi_img?.sub_url ?? "";
    const imgKey = imgUrl.split("/").pop()?.split(".")[0] ?? "";
    const subKey = subUrl.split("/").pop()?.split(".")[0] ?? "";
    if (!imgKey || !subKey) return null;

    cachedWbiKeys = {
      imgKey,
      subKey,
      isLogin: Boolean(json.data?.isLogin),
      fetchedAt: Date.now(),
      cookieFingerprint: fp,
    };
    return { imgKey, subKey, isLogin: Boolean(json.data?.isLogin) };
  } catch {
    return null;
  }
}

export async function generateBilibiliQr(fetchImpl: typeof fetch = fetch): Promise<{
  qrcodeKey: string;
  url: string;
  qrSvg: string;
}> {
  const res = await fetchImpl(
    "https://passport.bilibili.com/x/passport-login/web/qrcode/generate",
    { headers: { "User-Agent": BILI_UA, Referer: "https://www.bilibili.com/" } }
  );
  if (!res.ok) {
    throw new Error(`获取 B站二维码失败 (${res.status})`);
  }
  const data = (await res.json()) as {
    code: number;
    message?: string;
    data?: { url: string; qrcode_key: string };
  };
  if (data.code !== 0 || !data.data?.url || !data.data?.qrcode_key) {
    throw new Error(data.message ?? "B站二维码接口返回异常");
  }
  const qrSvg = await QRCode.toString(data.data.url, {
    type: "svg",
    margin: 1,
    width: 148,
  });
  return {
    qrcodeKey: data.data.qrcode_key,
    url: data.data.url,
    qrSvg,
  };
}

export async function pollBilibiliQr(
  qrcodeKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<{
  status: "waiting" | "scanned" | "expired" | "confirmed";
  message: string;
}> {
  const res = await fetchImpl(
    `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
    { headers: { "User-Agent": BILI_UA, Referer: "https://www.bilibili.com/" } }
  );
  if (!res.ok) {
    throw new Error(`轮询 B站扫码状态失败 (${res.status})`);
  }
  const payload = (await res.json()) as {
    code: number;
    data?: { code: number; message?: string; url?: string };
  };
  const innerCode = payload.data?.code;
  if (innerCode === 86101) {
    return { status: "waiting", message: "等待使用哔哩哔哩 App 扫码…" };
  }
  if (innerCode === 86090) {
    return { status: "scanned", message: "已扫码，请在手机端点击确认登录" };
  }
  if (innerCode === 86038) {
    return { status: "expired", message: "二维码已过期，请重新获取" };
  }
  if (innerCode === 0) {
    const cookieMap = new Map<string, string>();
    const allowedCookieRe =
      /^(SESSDATA|bili_jct|DedeUserID|DedeUserID__ckMd5|sid|buvid3|buvid4)=/;
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const kv = raw.split(";")[0]?.trim();
      if (kv && allowedCookieRe.test(kv)) {
        const eqIdx = kv.indexOf("=");
        cookieMap.set(kv.slice(0, eqIdx), kv);
      }
    }
    if (payload.data?.url) {
      try {
        const parsed = new URL(payload.data.url);
        for (const key of [
          "SESSDATA",
          "bili_jct",
          "DedeUserID",
          "DedeUserID__ckMd5",
        ]) {
          const val = parsed.searchParams.get(key);
          if (val && !cookieMap.has(key)) {
            cookieMap.set(key, `${key}=${val}`);
          }
        }
      } catch {
        // Ignore malformed redirect URL.
      }
    }
    if (!cookieMap.has("buvid3")) {
      try {
        const spiRes = await fetchImpl(
          "https://api.bilibili.com/x/frontend/finger/spi",
          { headers: { "User-Agent": BILI_UA, Referer: "https://www.bilibili.com/" } }
        );
        if (spiRes.ok) {
          const spiJson = (await spiRes.json()) as {
            data?: { b_3?: string; b_4?: string };
          };
          if (spiJson.data?.b_3) {
            cookieMap.set("buvid3", `buvid3=${spiJson.data.b_3}`);
          }
          if (spiJson.data?.b_4) {
            cookieMap.set("buvid4", `buvid4=${spiJson.data.b_4}`);
          }
        }
      } catch {
        // Optional buvid enrichment.
      }
    }
    const cookieParts = [...cookieMap.values()];
    if (cookieParts.length > 0) {
      setSecret("auth:bilibili", cookieParts.join("; "));
      cachedWbiKeys = null;
    }
    return { status: "confirmed", message: "B站扫码登录成功，凭证已写入 macOS Keychain" };
  }

  return {
    status: "waiting",
    message: payload.data?.message ?? "等待扫码确认…",
  };
}

export async function resolveBiliShortUrl(
  url: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  if (!/b23\.tv/i.test(url)) return url;
  const res = await fetchImpl(url, {
    redirect: "follow",
    headers: { "User-Agent": BILI_UA },
  });
  return res.url || url;
}

export function extractBvid(url: string): string | null {
  const m = url.match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

export function extractBiliSpaceMid(url: string): string | null {
  const spaceMatch = url.match(/space\.bilibili\.com\/(\d+)/i);
  if (spaceMatch) return spaceMatch[1];
  const mobileMatch = url.match(/m\.bilibili\.com\/space\/(\d+)/i);
  if (mobileMatch) return mobileMatch[1];
  const rsshubMatch = url.match(/bilibili\/user\/video\/(\d+)/i);
  if (rsshubMatch) return rsshubMatch[1];
  return null;
}

function normalizeHttpsUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("http://")) return raw.replace("http://", "https://");
  return raw;
}

export function parseBccSubtitles(raw: string): TranscriptSegment[] {
  const data = JSON.parse(raw) as {
    body?: Array<{ from: number; to: number; content: string }>;
  };
  return (data.body ?? [])
    .filter((item) => Boolean(item.content?.trim()))
    .map((item, idx) => ({
      id: idx + 1,
      start: Number(item.from.toFixed(2)),
      end: Number(item.to.toFixed(2)),
      orig: item.content.trim(),
    }));
}

export interface BilibiliSubtitleFetchResult {
  segments: TranscriptSegment[];
  needLogin: boolean;
  notice?: string;
}

export async function fetchBilibiliOfficialSubtitlesDetailed(
  bvid: string,
  cid: number,
  fetchImpl: typeof fetch = fetch,
  aid?: number
): Promise<BilibiliSubtitleFetchResult> {
  const hasCookie = Boolean(getSecret("auth:bilibili"));
  const wbiKeys = await fetchBiliWbiKeys(fetchImpl);
  const candidateEndpoints: string[] = [];

  if (wbiKeys) {
    const wbiParams: Record<string, string | number> = { bvid, cid };
    if (aid) wbiParams.aid = aid;
    const signedQuery = encodeBiliWbiQuery(
      wbiParams,
      wbiKeys.imgKey,
      wbiKeys.subKey
    );
    candidateEndpoints.push(
      `https://api.bilibili.com/x/player/wbi/v2?${signedQuery}`
    );
  }
  candidateEndpoints.push(
    `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${cid}`
  );

  let sawNeedLogin = false;
  for (const endpoint of candidateEndpoints) {
    try {
      const res = await fetchImpl(endpoint, { headers: getBiliHeaders() });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        code?: number;
        data?: {
          need_login_subtitle?: boolean;
          login_mid?: number;
          subtitle?: {
            subtitles?: Array<{ lan?: string; subtitle_url?: string }>;
          };
        };
      };
      if (data.code && data.code !== 0) continue;
      if (data.data?.need_login_subtitle) {
        sawNeedLogin = true;
      }
      const list = data.data?.subtitle?.subtitles ?? [];
      if (list.length === 0) continue;

      const withUrl = list.filter((s) => Boolean(s.subtitle_url?.trim()));
      if (withUrl.length === 0) {
        sawNeedLogin = true;
        continue;
      }

      const preferred =
        withUrl.find((s) => /^zh(?:-|$)/i.test(s.lan ?? "")) ??
        withUrl.find((s) => s.lan?.startsWith("ai-zh")) ??
        withUrl.find((s) => /^(?:en|ai-en)/i.test(s.lan ?? "")) ??
        withUrl[0];
      if (!preferred?.subtitle_url) continue;

      const subUrl = preferred.subtitle_url.startsWith("//")
        ? `https:${preferred.subtitle_url}`
        : preferred.subtitle_url;
      const subRes = await fetchImpl(subUrl, {
        headers: getBiliHeaders(false),
      });
      if (!subRes.ok) continue;
      const segments = parseBccSubtitles(await subRes.text());
      if (segments.length > 0) {
        return { segments, needLogin: false };
      }
    } catch {
      continue;
    }
  }

  if (wbiKeys && hasCookie && !wbiKeys.isLogin) {
    return {
      segments: [],
      needLogin: true,
      notice:
        "B站登录态已过期，请在「偏好设置 → B站账号」重新扫码登录后再拉取官方 AI 字幕。",
    };
  }
  if (!hasCookie || sawNeedLogin) {
    return {
      segments: [],
      needLogin: true,
      notice: hasCookie
        ? "当前 B站登录态未能解锁该视频字幕（可能 Cookie 已失效，请重新扫码登录；或该视频无官方字幕，可直接使用 ASR 转写）。"
        : "B站官方 AI 字幕需要登录后获取，请先在「偏好设置 → B站账号」扫码登录。",
    };
  }
  return {
    segments: [],
    needLogin: false,
    notice: "该 B站视频未提供官方/AI 字幕，请点击「开始转写字幕」使用 ASR 语音转写。",
  };
}

export async function fetchBilibiliOfficialSubtitles(
  bvid: string,
  cid: number,
  fetchImpl: typeof fetch = fetch,
  aid?: number
): Promise<TranscriptSegment[]> {
  const res = await fetchBilibiliOfficialSubtitlesDetailed(
    bvid,
    cid,
    fetchImpl,
    aid
  );
  return res.segments;
}

function qualityToBiliQn(quality?: string): { qn: number; fourk: number } {
  switch (quality) {
    case "4K":
      return { qn: 120, fourk: 1 };
    case "2K":
      return { qn: 116, fourk: 0 };
    case "720P":
      return { qn: 64, fourk: 0 };
    case "480P":
      return { qn: 32, fourk: 0 };
    default:
      return { qn: 80, fourk: 0 };
  }
}

export async function resolveBilibiliStream(
  pageUrl: string,
  options?: { fetchSubtitles?: boolean; quality?: string; fetchImpl?: typeof fetch }
): Promise<{
  bvid: string;
  cid?: number;
  title?: string;
  description?: string;
  channel?: string;
  coverUrl?: string;
  durationSec: number;
  pubdate?: number;
  videoUrl?: string;
  audioUrl?: string;
  transcript: TranscriptSegment[];
  subtitleNotice?: string;
  needLogin?: boolean;
  streamExpiresAt: number;
}> {
  const doFetch = options?.fetchImpl ?? fetch;
  const expandedUrl = await resolveBiliShortUrl(pageUrl, doFetch);
  const bvid = extractBvid(expandedUrl);
  if (!bvid) {
    throw new Error("未在链接中识别到 B站 BV 号");
  }

  let requestedPage = 1;
  try {
    const parsedUrl = new URL(expandedUrl);
    const pVal = Number(parsedUrl.searchParams.get("p") ?? "1");
    if (Number.isFinite(pVal) && pVal >= 1) requestedPage = Math.floor(pVal);
  } catch {
    requestedPage = 1;
  }

  const viewRes = await doFetch(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    { headers: getBiliHeaders() }
  );
  if (!viewRes.ok) {
    throw new Error(`获取 B站视频详情失败 (${viewRes.status})`);
  }
  const viewJson = (await viewRes.json()) as {
    code: number;
    message?: string;
    data?: {
      aid?: number;
      bvid: string;
      cid: number;
      title: string;
      desc?: string;
      pic: string;
      duration: number;
      pubdate: number;
      owner?: { name?: string };
      pages?: Array<{ page?: number; cid?: number; duration?: number }>;
    };
  };
  if (viewJson.code !== 0 || !viewJson.data) {
    throw new Error(viewJson.message ?? "B站视频不存在或不可访问");
  }
  const v = viewJson.data;
  const matchedPage =
    requestedPage > 1
      ? v.pages?.find((p) => p.page === requestedPage)
      : undefined;
  const effectiveCid = matchedPage?.cid ?? v.cid;
  const effectiveDuration = matchedPage?.duration || v.duration || 300;
  const coverUrl = v.pic?.startsWith("http://")
    ? v.pic.replace("http://", "https://")
    : v.pic;

  let videoUrl: string | undefined;
  let audioUrl: string | undefined;

  const { qn, fourk } = qualityToBiliQn(options?.quality);
  const mp4Res = await doFetch(
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(v.bvid)}&cid=${effectiveCid}&qn=${qn}&fnval=1&fourk=${fourk}&platform=html5&high_quality=1`,
    { headers: getBiliHeaders() }
  );
  if (mp4Res.ok) {
    const mp4Json = (await mp4Res.json()) as {
      code: number;
      data?: { durl?: Array<{ url?: string }> };
    };
    videoUrl = mp4Json.data?.durl?.[0]?.url;
  }

  const dashRes = await doFetch(
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(v.bvid)}&cid=${effectiveCid}&qn=80&fnval=16`,
    { headers: getBiliHeaders() }
  );
  if (dashRes.ok) {
    const dashJson = (await dashRes.json()) as {
      code: number;
      data?: {
        dash?: {
          audio?: Array<{ baseUrl?: string; base_url?: string; bandwidth?: number }>;
        };
      };
    };
    const audios = (dashJson.data?.dash?.audio ?? []).sort(
      (a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0)
    );
    audioUrl = audios[0]?.baseUrl ?? audios[0]?.base_url ?? videoUrl;
  }

  if (!videoUrl && !audioUrl) {
    const home = process.env.HOME ?? "";
    const ytdlp = resolveBinary([
      path.join(home, ".local", "bin", "yt-dlp"),
      "/opt/homebrew/bin/yt-dlp",
      "yt-dlp",
    ]);
    if (ytdlp) {
      const { stdout } = await runIsolatedSubprocess(ytdlp, [
        "--dump-single-json",
        "--no-warnings",
        expandedUrl,
      ]);
      const info = JSON.parse(stdout) as {
        url?: string;
        formats?: Array<{ url?: string; vcodec?: string; acodec?: string }>;
      };
      videoUrl =
        info.formats?.find((f) => f.vcodec !== "none" && f.acodec !== "none")?.url ??
        info.url;
      audioUrl =
        info.formats?.find((f) => f.vcodec === "none" && f.acodec !== "none")?.url ??
        videoUrl;
    }
  }

  const subRes =
    options?.fetchSubtitles !== false
      ? await fetchBilibiliOfficialSubtitlesDetailed(
          v.bvid,
          effectiveCid,
          doFetch,
          v.aid
        )
      : { segments: [], needLogin: false };

  return {
    bvid: v.bvid,
    cid: effectiveCid,
    title: v.title,
    description: v.desc?.trim() || undefined,
    channel: v.owner?.name ?? "B站 UP主",
    coverUrl,
    durationSec: effectiveDuration,
    pubdate: v.pubdate,
    videoUrl,
    audioUrl: audioUrl ?? videoUrl,
    transcript: subRes.segments,
    subtitleNotice: subRes.notice,
    needLogin: subRes.needLogin,
    streamExpiresAt: Date.now() + 90 * 60 * 1000,
  };
}

async function fetchBilibiliSpaceViaMediaList(
  mid: string,
  limit: number,
  doFetch: typeof fetch
): Promise<{
  channel: string;
  description?: string;
  avatarUrl?: string;
  items: Array<{
    bvid: string;
    title: string;
    intro?: string;
    coverUrl?: string;
    durationSec: number;
    pubtime?: number;
  }>;
} | null> {
  const spaceReferer = `https://space.bilibili.com/${mid}`;
  const headers = {
    ...getBiliHeaders(),
    Referer: spaceReferer,
  };

  try {
    const collected: Array<{
      id?: number;
      bv_id?: string;
      bvid?: string;
      title?: string;
      intro?: string;
      cover?: string;
      duration?: number;
      pubtime?: number;
      upper?: { name?: string; face?: string };
    }> = [];
    const seenBvids = new Set<string>();
    const targetCount = Math.max(1, Math.min(100, limit));
    const maxPages = Math.min(6, Math.ceil(targetCount / 20));
    let cursorOid: number | null = null;

    // Fire profile card enrichment in parallel with medialist paging (zero added latency!)
    const cardPromise = doFetch(
      `https://api.bilibili.com/x/web-interface/card?mid=${encodeURIComponent(mid)}`,
      { headers, signal: AbortSignal.timeout(8_000) }
    )
      .then(async (cardRes) => {
        if (!cardRes.ok) return null;
        const cardJson = (await cardRes.json()) as {
          code: number;
          data?: { card?: { name?: string; face?: string; sign?: string } };
        };
        return cardJson.code === 0 ? cardJson.data?.card ?? null : null;
      })
      .catch(() => null);

    for (let page = 0; page < maxPages && collected.length < targetCount; page++) {
      const pageSize = Math.min(20, targetCount - collected.length);
      const cursorQuery =
        cursorOid !== null ? `&oid=${encodeURIComponent(String(cursorOid))}&otype=2&with_current=false` : "";
      const res = await doFetch(
        `https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=${encodeURIComponent(mid)}&ps=${pageSize}${cursorQuery}`,
        { headers, signal: AbortSignal.timeout(10_000) }
      );
      if (!res.ok) {
        if (page === 0) return null;
        break;
      }
      const json = (await res.json()) as {
        code: number;
        data?: {
          has_more?: boolean;
          media_list?: Array<{
            id?: number;
            bv_id?: string;
            bvid?: string;
            title?: string;
            intro?: string;
            cover?: string;
            duration?: number;
            pubtime?: number;
            upper?: { name?: string; face?: string };
          }>;
        };
      };
      if (json.code !== 0 || !Array.isArray(json.data?.media_list)) {
        if (page === 0) return null;
        break;
      }

      const pageList = json.data.media_list;
      if (pageList.length === 0) break;

      let addedThisPage = 0;
      for (const item of pageList) {
        const key = item.bv_id || item.bvid || "";
        if (!key || seenBvids.has(key)) continue;
        seenBvids.add(key);
        collected.push(item);
        addedThisPage += 1;
      }

      const lastId = pageList[pageList.length - 1]?.id;
      if (!json.data.has_more || typeof lastId !== "number" || addedThisPage === 0) {
        break;
      }
      cursorOid = lastId;
    }

    const list = collected;
    let channel = list.find((m) => m.upper?.name)?.upper?.name ?? "";
    let avatarUrl = normalizeHttpsUrl(
      list.find((m) => m.upper?.face)?.upper?.face
    );
    let description: string | undefined;

    const card = await cardPromise;
    if (card) {
      channel = channel || card.name || "";
      avatarUrl = avatarUrl || normalizeHttpsUrl(card.face);
      description = card.sign?.trim() || undefined;
    }

    const items = list
      .map((item) => {
        const bvid = item.bv_id || item.bvid || "";
        return {
          bvid,
          title: (item.title ?? "").trim(),
          intro: item.intro?.trim() || undefined,
          coverUrl: normalizeHttpsUrl(item.cover),
          durationSec: Math.round(item.duration ?? 600),
          pubtime: item.pubtime,
        };
      })
      .filter((item) => Boolean(item.bvid && item.title));

    if (items.length === 0) return null;
    return {
      channel: channel || `B站 UP主 ${mid}`,
      description,
      avatarUrl,
      items,
    };
  } catch {
    return null;
  }
}

export async function parseBilibiliUrl(
  url: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<{ subscription?: Subscription; episodes: Episode[] }> {
  const doFetch = options?.fetchImpl ?? proxyFetch;
  const expanded = await resolveBiliShortUrl(url, doFetch);
  const spaceMid = extractBiliSpaceMid(expanded);

  if (spaceMid) {
    const mid = spaceMid;
    const canonicalSpaceUrl = `https://space.bilibili.com/${mid}`;
    const limit = options?.limit ?? 12;
    const subId = `sub-bili-${mid}`;

    const mediaListResult = await fetchBilibiliSpaceViaMediaList(
      mid,
      limit,
      doFetch
    );
    if (mediaListResult && mediaListResult.items.length > 0) {
      const channel = mediaListResult.channel;
      const subscription: Subscription = {
        id: subId,
        name: channel,
        platform: "bilibili",
        sourceUrl: canonicalSpaceUrl,
        externalId: mid,
        description: mediaListResult.description,
        coverUrl: mediaListResult.avatarUrl,
        gradient: "linear-gradient(135deg, #9d174d 0%, #db2777 55%, #4c1d95 100%)",
        shortLabel: channel.slice(0, 3),
      };

      const episodes: Episode[] = mediaListResult.items.map((item) => ({
        id: `ep-bili-${item.bvid}`,
        subId,
        externalId: item.bvid,
        platform: "bilibili",
        channel,
        title: item.title,
        description: item.intro,
        coverUrl: item.coverUrl,
        date: formatRelativeDate(item.pubtime),
        publishedAt: item.pubtime ? item.pubtime * 1000 : undefined,
        durationSec: item.durationSec > 0 ? item.durationSec : 600,
        positionSec: 0,
        mediaType: "video",
        language: detectLanguageFromText(item.title),
        hasOfficialSub: false,
        isBilingual: false,
        hasAiGuide: false,
        isOffline: false,
        gradient: "linear-gradient(135deg, #9d174d 0%, #db2777 55%, #4c1d95 100%)",
        coverKicker: "B站",
        coverLabel: channel.slice(0, 6),
        pageUrl: `https://www.bilibili.com/video/${item.bvid}`,
        transcript: [],
        guide: null,
        chat: [],
      }));

      return { subscription, episodes };
    }

    const home = process.env.HOME ?? "";
    const ytdlp = resolveBinary([
      path.join(home, ".local", "bin", "yt-dlp"),
      "/opt/homebrew/bin/yt-dlp",
      "yt-dlp",
    ]);
    if (!ytdlp) {
      throw new Error("解析 B站 UP 主主页失败，且本机未安装 yt-dlp 回退工具");
    }
    const ytdlpArgs = [
      "--flat-playlist",
      "--dump-single-json",
      "--no-warnings",
      "--playlist-end",
      String(limit),
    ];
    const biliCookie = getSecret("auth:bilibili");
    if (biliCookie) {
      const cookieVal = biliCookie.includes("SESSDATA=")
        ? biliCookie
        : `SESSDATA=${biliCookie}`;
      ytdlpArgs.push("--add-header", `Cookie:${cookieVal}`);
    }
    ytdlpArgs.push(canonicalSpaceUrl);

    const { stdout } = await runIsolatedSubprocess(ytdlp, ytdlpArgs);
    const info = JSON.parse(stdout) as {
      uploader?: string;
      title?: string;
      entries?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        thumbnail?: string;
        url?: string;
      }>;
    };
    const channel = info.uploader ?? info.title ?? `B站 UP主 ${mid}`;
    const subscription: Subscription = {
      id: subId,
      name: channel,
      platform: "bilibili",
      sourceUrl: canonicalSpaceUrl,
      externalId: mid,
      gradient: "linear-gradient(135deg, #9d174d 0%, #db2777 55%, #4c1d95 100%)",
      shortLabel: channel.slice(0, 3),
    };

    const episodes: Episode[] = (info.entries ?? [])
      .filter((e) => Boolean(e.id && e.title))
      .map((e) => ({
        id: `ep-bili-${e.id}`,
        subId,
        externalId: e.id,
        platform: "bilibili",
        channel,
        title: e.title!,
        coverUrl: normalizeHttpsUrl(e.thumbnail),
        date: "近期",
        durationSec: Math.round(e.duration ?? 600),
        positionSec: 0,
        mediaType: "video",
        language: detectLanguageFromText(e.title!),
        hasOfficialSub: false,
        isBilingual: false,
        hasAiGuide: false,
        isOffline: false,
        gradient: "linear-gradient(135deg, #9d174d 0%, #db2777 55%, #4c1d95 100%)",
        coverKicker: "B站",
        coverLabel: channel.slice(0, 6),
        pageUrl: e.url?.startsWith("http")
          ? e.url
          : `https://www.bilibili.com/video/${e.id}`,
        transcript: [],
        guide: null,
        chat: [],
      }));

    if (episodes.length === 0) {
      throw new Error("未从该 B站 UP 主主页解析到视频");
    }
    return { subscription, episodes };
  }

  const resolved = await resolveBilibiliStream(expanded, {
    fetchSubtitles: true,
    fetchImpl: doFetch,
  });

  const episode: Episode = {
    id: `ep-bili-${resolved.bvid || crypto.createHash("sha1").update(expanded).digest("hex").slice(0, 10)}`,
    subId: null,
    externalId: resolved.bvid,
    platform: "bilibili",
    channel: resolved.channel ?? "B站",
    title: resolved.title ?? "B站视频",
    description: resolved.description,
    coverUrl: resolved.coverUrl,
    date: formatRelativeDate(resolved.pubdate),
    durationSec: resolved.durationSec,
    positionSec: 0,
    mediaType: "video",
    language: detectLanguageFromText(resolved.title ?? "中文"),
    hasOfficialSub: resolved.transcript.length > 0,
    isBilingual: false,
    hasAiGuide: false,
    isOffline: false,
    gradient: "linear-gradient(135deg, #9d174d 0%, #db2777 55%, #4c1d95 100%)",
    coverKicker: "B站",
    coverLabel: (resolved.channel ?? "B站").slice(0, 6),
    pageUrl: `https://www.bilibili.com/video/${resolved.bvid}`,
    audioUrl: resolved.audioUrl,
    videoUrl: resolved.videoUrl,
    streamExpiresAt: resolved.streamExpiresAt,
    transcript: resolved.transcript,
    guide: null,
    chat: [],
  };

  return { episodes: [episode] };
}

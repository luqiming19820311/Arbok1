import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJson3Subtitles } from "./youtube-captions";
import { loadPublisherCaptions } from "./youtube-publisher";
import { withYoutubeSession } from "./youtube-session";
import { requestSubtitleBrowser } from "./youtube-auth";
import { parseSrtOrVtt, runIsolatedSubprocess } from "../asr";
import { buildJsRuntimeArgs, buildProxyArgs, fetchBestYouTubeSubtitle, findYtDlp, type YtDlpVideoInfo } from "./youtube-dlp";
import { extractYouTubeVideoIdFromUrl } from "./youtube-page";
import { lookupPlayer } from "./youtube-player";

export async function fetchYouTubeCaptions(
  url: string,
  options: {
    fetchSubtitles: boolean;
    manual?: boolean;
    show?: { title: string; channel: string };
    fetchImpl?: typeof fetch;
  }
) {
  const id = extractYouTubeVideoIdFromUrl(url);
  if (!id) throw new Error("无法识别 YouTube 视频链接。");
  const { meta, hasTracks, loginRequired } = await lookupPlayer(id, options);
  if (!options.fetchSubtitles || meta?.transcript.length) {
    return { transcript: meta?.transcript ?? [], description: meta?.description };
  }

  if (options.show) {
    const published = await loadPublisherCaptions(options.show, id, options.fetchImpl);
    if (published) return { ...published, description: meta?.description };
  }

  // The caption list is usable even when YouTube exposes no downloadable streams.
  const browser = options.manual ? await requestSubtitleBrowser(id, loginRequired) : undefined;
  let needsLogin = loginRequired;
  let info: YtDlpVideoInfo | null = null;
  const cwd = browser ? await fs.mkdtemp(path.join(os.tmpdir(), "arbok-captions-")) : undefined;
  try {
    const { stdout } = await withYoutubeSession(browser, authArgs => runIsolatedSubprocess(findYtDlp(), [
      "--ignore-config", "--dump-single-json", "--no-warnings", "--no-playlist", "--skip-download",
      "--ignore-no-formats-error", "--socket-timeout", "6", "--extractor-retries", "0",
      ...(browser ? [
        ...authArgs, "--no-simulate", "--write-subs", "--write-auto-subs",
        "--sub-format", "json3/vtt", "-o", "track.%(ext)s",
      ] : []),
      ...buildJsRuntimeArgs(),
      ...buildProxyArgs(), `https://www.youtube.com/watch?v=${id}`,
    ], { cwd, signal: AbortSignal.timeout(browser ? 60_000 : 15_000) }));
    // Some tracks require the same session for both discovery and download.
    if (cwd) {
      const file = (await fs.readdir(/*turbopackIgnore: true*/ cwd))
        .find(name => /^track\..+\.(json3|vtt)$/.test(name));
      if (file) {
        const raw = await fs.readFile(path.join(/*turbopackIgnore: true*/ cwd, file), "utf8");
        const transcript = file.endsWith(".json3")
          ? parseJson3Subtitles(raw)
          : parseSrtOrVtt(raw).map((seg, i) => ({ ...seg, id: i + 1 }));
        if (transcript.length) return { transcript, description: meta?.description };
      }
    }
    info = JSON.parse(stdout);
  } catch (error) {
    needsLogin ||= /sign in|login.required|youtube-cookies|cookies-from-browser/i.test(String(error));
  } finally {
    if (cwd) await fs.rm(/*turbopackIgnore: true*/ cwd, { recursive: true, force: true });
  }

  const description = meta?.description ?? info?.description?.trim();
  if (info) {
    const { segments } = await fetchBestYouTubeSubtitle(info, options.fetchImpl);
    if (segments.length) return { transcript: segments, description };
  }
  if (needsLogin) {
    return {
      transcript: [],
      description,
      needLogin: true,
      notice: browser
        ? "YouTube 登录验证未通过，请检查浏览器登录状态、访问权限或网络。"
        : "YouTube 要求登录验证。请在「偏好设置 → 账号鉴权」连接 YouTube 后重试。",
    };
  }
  if (hasTracks || Object.keys(info?.subtitles ?? {}).some(k => k !== "live_chat") ||
      Object.keys(info?.automatic_captions ?? {}).length) {
    throw new Error("YouTube 字幕下载失败，请稍后重试或检查代理设置。");
  }
  if (!meta && !info) throw new Error("无法连接 YouTube，请检查网络或代理设置。");
  return { transcript: [], description };
}

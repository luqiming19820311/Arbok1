import { requestSubtitleBrowser } from "./youtube-auth";
import { runIsolatedSubprocess } from "../asr";
import { buildProxyArgs, fetchBestYouTubeSubtitle, findYtDlp, type YtDlpVideoInfo } from "./youtube-dlp";
import { extractYouTubeVideoIdFromUrl } from "./youtube-page";
import { lookupPlayer } from "./youtube-player";

export async function fetchYouTubeCaptions(
  url: string,
  options: { fetchSubtitles: boolean; manual?: boolean; fetchImpl?: typeof fetch }
) {
  const id = extractYouTubeVideoIdFromUrl(url);
  if (!id) throw new Error("无法识别 YouTube 视频链接。");
  const { meta, hasTracks, loginRequired } = await lookupPlayer(id, options);
  if (!options.fetchSubtitles || meta?.transcript.length) {
    return { transcript: meta?.transcript ?? [], description: meta?.description };
  }

  // The caption list is usable even when YouTube exposes no downloadable streams.
  const browser = options.manual ? await requestSubtitleBrowser(id) : undefined;
  let needsLogin = loginRequired;
  let info: YtDlpVideoInfo | null = null;
  try {
    const { stdout } = await runIsolatedSubprocess(findYtDlp(), [
      "--ignore-config", "--dump-single-json", "--no-warnings", "--no-playlist", "--skip-download",
      "--ignore-no-formats-error", "--socket-timeout", "6", "--extractor-retries", "0",
      ...(browser ? ["--cookies-from-browser", browser] : []),
      ...buildProxyArgs(), `https://www.youtube.com/watch?v=${id}`,
    ], { signal: AbortSignal.timeout(browser ? 45_000 : 15_000) });
    info = JSON.parse(stdout);
  } catch (error) {
    needsLogin ||= /sign in|login.required|youtube-cookies|cookies-from-browser/i.test(String(error));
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
        : "YouTube 要求登录验证。可切换代理节点，或在顶部 YouTube 菜单选择登录方式后重新拉取字幕。",
    };
  }
  if (hasTracks || Object.keys(info?.subtitles ?? {}).some(k => k !== "live_chat") ||
      Object.keys(info?.automatic_captions ?? {}).length) {
    throw new Error("YouTube 字幕下载失败，请稍后重试或检查代理设置。");
  }
  if (!meta && !info) throw new Error("无法连接 YouTube，请检查网络或代理设置。");
  return { transcript: [], description };
}

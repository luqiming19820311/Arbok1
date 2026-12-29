import { runIsolatedSubprocess } from "../asr";
import { withYoutubeSession } from "./youtube-session";
import { requestSubtitleBrowser } from "./youtube-auth";
import { buildJsRuntimeArgs, buildProxyArgs, findYtDlp } from "./youtube-dlp";

export async function downloadYouTubeAudio(
  videoId: string,
  episodeId: string,
  output: string,
  signal: AbortSignal
) {
  const binary = findYtDlp();
  const jsArgs = typeof buildJsRuntimeArgs === "function" ? buildJsRuntimeArgs() : [];
  const download = (authArgs: string[] = []) => runIsolatedSubprocess(binary, [
    "--ignore-config", "--no-playlist", "--no-warnings", "--socket-timeout", "15",
    "--extractor-retries", "1", "-f", "bestaudio/best", "-o", output,
    ...jsArgs,
    ...buildProxyArgs(),
    ...authArgs,
    `https://www.youtube.com/watch?v=${videoId}`,
  ], { episodeId, signal });

  signal.throwIfAborted();
  try {
    await download();
    return;
  } catch (error) {
    signal.throwIfAborted();
    if (!/sign in|login.required|youtube-cookies|cookies-from-browser|not a bot/i.test(String(error))) {
      throw new Error("YouTube 音频下载失败，请检查网络、代理或指定本机音频文件。");
    }
  }

  const browser = await requestSubtitleBrowser(videoId, true, true);
  signal.throwIfAborted();
  if (!browser) {
    throw new Error("YouTube 要求登录验证，请在「偏好设置 → 账号鉴权」连接 YouTube，或指定本机音频文件。");
  }
  try {
    await withYoutubeSession(browser, download);
  } catch {
    signal.throwIfAborted();
    throw new Error("YouTube 音频下载失败，请检查浏览器登录状态、钥匙串权限或代理设置。");
  }
}

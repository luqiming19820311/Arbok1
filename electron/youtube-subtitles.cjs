async function handleSubtitleRequest(child, dialog, message, account) {
  if (message?.type !== "youtube-subtitle-auth" || !/^[\w-]{11}$/.test(message.videoId)) return;
  const reply = (browser) => {
    if (child.pid) child.postMessage({ type: "youtube-subtitle-reply", id: message.id, browser });
  };
  let connected;
  try { connected = await account?.browser({ nativeOnly: Boolean(message.nativeOnly) }); } catch { /* Allow one-off login below. */ }
  if (connected) return reply(connected);
  if (!message.prompt || message.nativeOnly) return reply();

  const operation = message.audio ? "下载转写音频" : "拉取官方字幕";
  const browsers = ["chrome", "edge", "firefox", "safari"];
  try {
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: `YouTube 要求验证，允许本次使用哪个浏览器${operation}？`,
      detail: `https://www.youtube.com/watch?v=${message.videoId}\n仅本次有效。yt-dlp 会在本机读取所选浏览器的 Cookie 库，可能触发钥匙串授权。也可在「偏好设置 → 账号鉴权」连接 YouTube。`,
      buttons: ["取消", "Chrome", "Edge", "Firefox", "Safari"],
      defaultId: 0, cancelId: 0,
    });
    reply(browsers[response - 1]);
  } catch {
    reply();
  }
}

module.exports = { handleSubtitleRequest };

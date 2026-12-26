// The renderer cannot select a browser. A menu action arms a single native prompt.
let expiresAt = 0;

function youtubeMenu(dialog) {
  return {
    label: "YouTube",
    submenu: [
      {
        label: "下次拉取字幕时选择登录方式",
        click() {
          dialog.showMessageBoxSync({
            message: "请在两分钟内点击「拉取官方字幕」",
            detail: "如果匿名请求未取到字幕，Arbok 会先询问你是否允许使用浏览器登录状态。仅本次有效。",
            buttons: ["好"],
          });
          expiresAt = Date.now() + 120_000;
        },
      },
    ],
  };
}

function handleSubtitleRequest(child, dialog, message) {
  if (message?.type !== "youtube-subtitle-auth" || !/^[\w-]{11}$/.test(message.videoId)) return;
  const reply = (browser) => child.postMessage({ type: "youtube-subtitle-reply", id: message.id, browser });
  if (Date.now() >= expiresAt) return reply();
  expiresAt = 0;
  const browsers = ["chrome", "edge", "firefox", "safari"];
  const choice = dialog.showMessageBoxSync({
    type: "question",
    title: "YouTube 字幕",
    message: "允许 yt-dlp 使用哪个浏览器的登录状态？",
    detail: `仅用于本次拉取 https://www.youtube.com/watch?v=${message.videoId} 的官方字幕。yt-dlp 会在本机读取所选浏览器的 Cookie 库，可能触发钥匙串授权。请只选择已登录 YouTube 的个人浏览器。Arbok 不保存 Cookie。`,
    buttons: ["取消", "Chrome", "Edge", "Firefox", "Safari"],
    defaultId: 0,
    cancelId: 0,
  });
  reply(browsers[choice - 1]);
}

module.exports = { youtubeMenu, handleSubtitleRequest };

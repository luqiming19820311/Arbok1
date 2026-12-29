/* eslint-disable @typescript-eslint/no-require-imports */
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const runFile = promisify(execFile);
async function run(file, args, options) {
  const { stdout } = await runFile(file, args, options);
  return { stdout: String(stdout) };
}

const browsers = [
  ["chrome", "Google Chrome"],
  ["edge", "Microsoft Edge"],
  ["firefox", "Firefox"],
  ["safari", "Safari"],
];

function createYoutubeAccount({ dialog, binary, proxy, native, execute = run }) {
  let selected;
  let verified = false;
  let revision = 0;

  function status(error) {
    return {
      state: verified ? "connected" : selected ? "pending" : "off",
      browser: selected?.[1],
      error,
    };
  }

  async function action(command) {
    if (native && (command === "native" || (command === "status" && !selected))) {
      const token = ++revision;
      try {
        const ok = command === "native" ? await native.login() : await native.verify();
        if (token === revision && ok) return { state: "connected", browser: "Arbok", error: undefined };
      } catch {
        return status("未能验证 YouTube 登录，请检查网络或使用浏览器登录。");
      }
    }
    if (command === "disconnect") {
      if (native) await native.disconnect();
      revision++;
      selected = undefined;
      verified = false;
    }
    if (command === "login") {
      const token = ++revision;
      const { response } = await dialog.showMessageBox({
        type: "question",
        message: "选择用于登录 YouTube 的浏览器",
        detail: "请使用个人浏览器的默认资料。点击「验证登录」后，yt-dlp 会在本机读取该浏览器的 Cookie 库，检查能否访问「稍后观看」。授权仅用于本次运行期间手动拉取字幕和转写音频，可能触发钥匙串提示。Arbok 不保存 Cookie 或列表内容。",
        buttons: ["取消", ...browsers.map(([, label]) => label)],
        cancelId: 0, defaultId: 0,
      });
      const choice = browsers[response - 1];
      if (!choice || token !== revision) return status();
      try {
        await execute("/usr/bin/open", ["-a", choice[1], "https://www.youtube.com/signin"]);
        if (token === revision) {
          selected = choice;
          verified = false;
        }
      } catch {
        return status("无法打开所选浏览器，请确认已安装，或换一个浏览器。");
      }
    }
    if (command === "verify" && selected) {
      const token = ++revision;
      verified = false;
      try {
        // A public subscriptions page may succeed anonymously. WL is account-only.
        const { stdout } = await execute(binary(), [
          "--ignore-config", "--no-warnings", "--flat-playlist", "--skip-download",
          "--playlist-end", "1", "--print", "playlist:%(id)s", "--proxy", proxy() || "",
          "--cookies-from-browser", selected[0], "https://www.youtube.com/playlist?list=WL",
        ], { timeout: 45_000, maxBuffer: 64 * 1024 });
        if (token !== revision) return status();
        verified = stdout.trim() === "WL";
      } catch {
        if (token !== revision) return status();
      }
      if (!verified) return status("验证未通过。请确认默认浏览器资料已登录 YouTube，并检查钥匙串权限及代理。");
    }
    return status();
  }

  async function browser({ nativeOnly = false } = {}) {
    if (selected) return !nativeOnly && verified ? selected[0] : undefined;
    return native?.authorization();
  }

  return { action, browser };
}

module.exports = { createYoutubeAccount };

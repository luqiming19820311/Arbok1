const HEADER_HEIGHT = 64;
const FOOTER_HEIGHT = 58;
const ACTION_ORIGIN = "https://arbok-login.invalid";

function buildShellHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: #141416; color: #f4f4f5;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    user-select: none;
  }
  .header {
    height: ${HEADER_HEIGHT}px; padding: 12px 18px;
    display: flex; align-items: center; justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.08); background: #18181b;
  }
  .title { font-size: 15px; font-weight: 600; line-height: 1.3; color: #fafafa; }
  .subtitle { font-size: 12px; color: #a1a1aa; margin-top: 2px; }
  .close-btn {
    width: 28px; height: 28px; border-radius: 7px; border: none;
    background: transparent; color: #a1a1aa; font-size: 18px; line-height: 1;
    cursor: pointer; display: grid; place-items: center;
  }
  .close-btn:hover { background: rgba(255,255,255,0.08); color: #fff; }
  .footer {
    position: fixed; left: 0; right: 0; bottom: 0; height: ${FOOTER_HEIGHT}px;
    padding: 0 16px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    border-top: 1px solid rgba(255,255,255,0.08); background: #18181b;
  }
  .footer-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
  .footer-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .status {
    font-size: 12px; color: #a1a1aa;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .btn {
    height: 32px; padding: 0 12px; border-radius: 8px; font-size: 12.5px; font-weight: 500;
    cursor: pointer; border: 1px solid rgba(255,255,255,0.12);
    background: #232327; color: #e4e4e7; display: inline-flex; align-items: center; gap: 5px;
    transition: background 120ms ease;
  }
  .btn:hover:not(:disabled) { background: #2e2e34; }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn-primary {
    background: #f4f4f5; color: #111113; border-color: transparent; font-weight: 600;
  }
  .btn-primary:hover:not(:disabled) { background: #ffffff; }
</style>
</head>
<body>
  <header class="header">
    <div>
      <div class="title">登录 YouTube</div>
      <div class="subtitle">登录态仅存本机，用于导入订阅并在触发验证时自动复用。</div>
    </div>
    <button class="close-btn" type="button" aria-label="关闭" onclick="act('cancel')">×</button>
  </header>
  <footer class="footer">
    <div class="footer-left">
      <button class="btn" type="button" onclick="act('refresh')">↻ 刷新</button>
      <span id="status" class="status">登录完成后会自动检测并关闭窗口</span>
    </div>
    <div class="footer-right">
      <button class="btn" type="button" onclick="act('cancel')">取消</button>
      <button id="checkBtn" class="btn btn-primary" type="button" onclick="act('check')">我已登录，立即检测</button>
    </div>
  </footer>
  <script>
    function act(name) { window.location.href = "${ACTION_ORIGIN}/" + name; }
    window.__setLoginStatus = function(text, checking) {
      var el = document.getElementById("status");
      var btn = document.getElementById("checkBtn");
      if (el && typeof text === "string") el.textContent = text;
      if (btn) {
        btn.disabled = Boolean(checking);
        btn.textContent = checking ? "检测中…" : "我已登录，立即检测";
      }
    };
  </script>
</body>
</html>`;
}

function openLoginModal({
  BrowserWindow,
  WebContentsView,
  parent,
  session,
  startUrl,
  allowOrigin,
  onManualCheck,
}) {
  if (!WebContentsView) {
    const win = new BrowserWindow({
      title: "登录 YouTube",
      width: 560,
      height: 700,
      parent: parent?.(),
      modal: true,
      webPreferences: { session, sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    const web = win.webContents;
    web.setWindowOpenHandler(() => ({ action: "deny" }));
    for (const event of ["will-navigate", "will-redirect"]) {
      web.on(event, (e, url) => { if (!allowOrigin(url)) e.preventDefault(); });
    }
    return {
      win,
      web,
      setStatus: () => {},
      start: () => win.loadURL(startUrl),
    };
  }

  const win = new BrowserWindow({
    title: "登录 YouTube",
    width: 560,
    height: 700,
    minWidth: 460,
    minHeight: 560,
    parent: parent?.(),
    modal: true,
    backgroundColor: "#141416",
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
  });

  const view = new WebContentsView({
    webPreferences: { session, sandbox: true, nodeIntegration: false, contextIsolation: true },
  });
  win.contentView.addChildView(view);

  const layout = () => {
    if (win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    view.setBounds({
      x: 0,
      y: HEADER_HEIGHT,
      width: Math.max(0, width),
      height: Math.max(0, height - HEADER_HEIGHT - FOOTER_HEIGHT),
    });
  };
  layout();
  win.on("resize", layout);

  const web = view.webContents;
  web.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect"]) {
    web.on(event, (e, url) => { if (!allowOrigin(url)) e.preventDefault(); });
  }

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ACTION_ORIGIN + "/")) {
      if (!url.startsWith("data:text/html")) e.preventDefault();
      return;
    }
    e.preventDefault();
    const action = url.slice(ACTION_ORIGIN.length + 1);
    if (action === "cancel") {
      if (!win.isDestroyed()) win.close();
    } else if (action === "refresh") {
      if (!web.isDestroyed()) web.reload();
    } else if (action === "check") {
      void onManualCheck?.();
    }
  });

  const setStatus = (text, checking = false) => {
    if (win.isDestroyed()) return;
    const script = `window.__setLoginStatus && window.__setLoginStatus(${JSON.stringify(String(text))}, ${Boolean(checking)});`;
    win.webContents.executeJavaScript(script).catch(() => {});
  };

  win.once("closed", () => {
    if (!web.isDestroyed() && typeof web.close === "function") web.close();
  });

  void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(buildShellHtml()));

  return {
    win,
    web,
    setStatus,
    start: () => web.loadURL(startUrl),
  };
}

module.exports = { openLoginModal };

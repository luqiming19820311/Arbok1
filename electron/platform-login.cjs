/* eslint-disable @typescript-eslint/no-require-imports */
const { promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { openLoginModal } = require("./youtube-login-window.cjs");

const YOUTUBE_ORIGINS = ["https://www.youtube.com", "https://youtube.com", "https://m.youtube.com"];

function loginOrigin(raw) {
  const url = URL.parse(raw);
  return !!url && [...YOUTUBE_ORIGINS, "https://accounts.google.com",
    "https://consent.youtube.com", "https://accounts.youtube.com", "https://consent.google.com"].includes(url.origin);
}

function isYoutubePage(raw) {
  const url = URL.parse(raw);
  return !!url && YOUTUBE_ORIGINS.includes(url.origin);
}

function extractInitialData(html) {
  const match = /(?:var\s+ytInitialData|window\["ytInitialData"\])\s*=\s*/i.exec(html);
  if (!match) return null;
  const start = html.indexOf("{", match.index + match[0].length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}

function youtubeJar(cookies) {
  const lines = ["# Netscape HTTP Cookie File"];
  for (const cookie of cookies) {
    if (!/(^|\.)youtube\.com$/i.test(cookie.domain)) continue;
    const rawDomain = cookie.domain.replace(/^\./, "");
    const hostOnly = cookie.name.startsWith("__Host-") || /^(?:www|m)\./i.test(rawDomain) || !cookie.domain.startsWith(".");
    const outDomain = hostOnly ? rawDomain : "." + rawDomain;
    const prefix = cookie.httpOnly ? "#HttpOnly_" : "";
    const fields = [prefix + outDomain, hostOnly ? "FALSE" : "TRUE", cookie.path || "/",
      cookie.secure ? "TRUE" : "FALSE", Math.max(0, Math.floor(cookie.expirationDate || 0)), cookie.name, cookie.value];
    if (!fields.some(value => /[\t\r\n]/.test(String(value)))) lines.push(fields.join("\t"));
  }
  return lines.join("\n") + "\n";
}

function youtubeChannels(html) {
  if (!/"LOGGED_IN"\s*:\s*true/.test(html)) throw new Error("Login required");
  const initialData = extractInitialData(html);
  if (!initialData) throw new Error("Channel list unavailable");
  const channels = new Map();
  const visit = (item) => {
    if (!item || typeof item !== "object" || channels.size >= 200) return;
    const channel = item.channelRenderer || item.gridChannelRenderer;
    if (channel) {
      const id = channel.channelId;
      const name = channel.title?.simpleText || channel.title?.runs?.map(run => run.text).join("");
      if (/^UC[\w-]{22}$/.test(id) && name?.trim()) {
        channels.set(id, { name: name.trim(), url: "https://www.youtube.com/channel/" + id, id });
      }
      return;
    }
    Object.values(item).forEach(visit);
  };
  visit(initialData.contents);
  return [...channels.values()];
}

async function biliChannels(get) {
  const { data } = await get("/x/web-interface/nav");
  if (!data?.isLogin || !/^\d+$/.test(data.mid)) throw new Error("Login required");
  const channels = new Map();
  for (let page = 1; page <= 4; page++) {
    const result = await get(`/x/relation/followings?vmid=${data.mid}&pn=${page}&ps=50&order=desc`);
    if (result.code !== 0 || !Array.isArray(result.data?.list)) throw new Error("Follows unavailable");
    for (const item of result.data.list) {
      const id = String(item.mid);
      const name = item.uname?.trim();
      if (/^\d+$/.test(id) && name) channels.set(id, { id, name, url: "https://space.bilibili.com/" + id });
    }
    if (result.data.list.length < 50 || channels.size >= result.data.total) break;
  }
  return [...channels.values()];
}

async function readBiliFollows(net) {
  if (process.platform !== "darwin" || process.env.ARBOK_KEYCHAIN_MODE === "memory") throw new Error("No keychain");
  const { stdout } = await execute("/usr/bin/security", [
    "find-generic-password", "-s", "com.arbok.credentials", "-a", "auth:bilibili", "-w",
  ]);
  const value = stdout.trim();
  if (!value) throw new Error("Login required");
  return biliChannels(async path => {
    const res = await net.fetch("https://api.bilibili.com" + path, {
      headers: { Cookie: value.includes("SESSDATA=") ? value : "SESSDATA=" + value, Referer: "https://www.bilibili.com/" },
      redirect: "error", signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error("Request failed");
    return res.json();
  });
}

function createNativeLogin({ session, BrowserWindow, WebContentsView = undefined, parent, proxy }) {
  let popup;
  let active = false;
  let generation = 0;
  let disconnecting = 0;
  let cachedYoutubeCookies = [];
  let cookieQueue = Promise.resolve();
  const partition = () => session.fromPartition("persist:arbok-youtube");
  async function configure() {
    const route = proxy();
    await partition().setProxy(route ? { mode: "fixed_servers", proxyRules: route } : { mode: "direct" });
  }
  async function page() {
    await configure();
    const res = await partition().fetch("https://www.youtube.com/feed/channels", {
      cache: "no-store", signal: AbortSignal.timeout(12000),
    });
    if (res.status === 401 || res.status === 403) return "";
    if (!res.ok || (res.url && new URL(res.url).origin !== "https://www.youtube.com")) {
      throw new Error("Login unavailable");
    }
    return res.text();
  }
  async function cookies() {
    return partition().cookies.get({ url: "https://www.youtube.com/" });
  }
  function hasLogin(values) {
    const now = Date.now() / 1000;
    return values.some(c =>
      /^(?:SID|__Secure-[13]PSID)$/.test(c.name) &&
      (!c.expirationDate || c.expirationDate > now)
    );
  }
  function isAuthDomain(domain) {
    return typeof domain === "string" && /(^|\.)(?:youtube|google)\.com$/i.test(domain);
  }
  function cookieMatchesUrl(cookie, targetUrl) {
    const now = Date.now() / 1000;
    if (!cookie?.name || !cookie?.domain) return false;
    if (typeof cookie.expirationDate === "number" && cookie.expirationDate > 0 && cookie.expirationDate <= now) return false;
    if (cookie.secure && targetUrl.protocol !== "https:") return false;
    if (/[\r\n;]/.test(String(cookie.name)) || /[\r\n;]/.test(String(cookie.value))) return false;
    const rawDomain = cookie.domain.replace(/^\./, "").toLowerCase();
    const host = targetUrl.hostname.toLowerCase();
    const hostOnly = Boolean(cookie.hostOnly) || cookie.name.startsWith("__Host-") || !cookie.domain.startsWith(".");
    const domainOk = hostOnly ? host === rawDomain : (host === rawDomain || host.endsWith("." + rawDomain));
    if (!domainOk) return false;
    const cPath = cookie.path || "/";
    if (cPath === "/") return true;
    const reqPath = targetUrl.pathname || "/";
    return reqPath === cPath || reqPath.startsWith(cPath.endsWith("/") ? cPath : cPath + "/");
  }
  function cookieHeaderForUrl(rawUrl) {
    const parsed = URL.parse(rawUrl);
    if (!parsed || parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (host !== "youtube.com" && !host.endsWith(".youtube.com")) return "";
    const pairs = [];
    for (const c of cachedYoutubeCookies) {
      if (cookieMatchesUrl(c, parsed)) pairs.push(`${c.name}=${c.value}`);
    }
    return pairs.join("; ");
  }
  function enqueueCookieOp(fn) {
    const next = cookieQueue.then(fn, fn);
    cookieQueue = next.catch(() => {});
    return next;
  }
  function refreshCookieSnapshot(expectedGen = generation) {
    return enqueueCookieOp(async () => {
      if (disconnecting > 0 || expectedGen !== generation) return;
      const all = await partition().cookies.get({});
      if (disconnecting > 0 || expectedGen !== generation) return;
      cachedYoutubeCookies = all.filter(c => /(^|\.)youtube\.com$/i.test(c.domain || ""));
    });
  }
  function clearLegacyDefaultCookies() {
    return enqueueCookieOp(async () => {
      cachedYoutubeCookies = [];
      const target = session.defaultSession?.cookies;
      if (!target || typeof target.get !== "function" || typeof target.remove !== "function") return;
      const all = await target.get({});
      for (const c of all) {
        if (!isAuthDomain(c.domain) || !c.name) continue;
        const rawHost = c.domain.replace(/^\./, "");
        const url = `${c.secure === false ? "http" : "https"}://${rawHost}${c.path || "/"}`;
        try { await target.remove(url, c.name); } catch { /* ignore */ }
      }
    });
  }
  async function verify() {
    if (disconnecting > 0) return false;
    const token = generation;
    active = false;
    const saved = await cookies();
    if (disconnecting > 0 || !hasLogin(saved) || token !== generation) return false;
    const signedIn = /"LOGGED_IN"\s*:\s*true/.test(await page());
    if (disconnecting > 0 || token !== generation) return false;
    active = signedIn;
    if (active) await refreshCookieSnapshot(token).catch(() => {});
    return active && disconnecting === 0 && token === generation;
  }
  async function login() {
    if (popup) throw new Error("Login already open");
    await configure();
    const ses = partition();
    active = false;
    ses.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    const startUrl = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";
    let triggerCheck = async () => {};
    const modal = openLoginModal({
      BrowserWindow,
      WebContentsView,
      parent,
      session: ses,
      startUrl,
      allowOrigin: loginOrigin,
      onManualCheck: () => triggerCheck(true),
    });
    const { win, web, setStatus, start } = modal;
    popup = win;
    return new Promise((resolve, reject) => {
      let checking = false;
      let manualQueued = false;
      let failed = false;
      const check = async (manual = false) => {
        if (popup !== win || win.isDestroyed()) return;
        if (checking) {
          if (manual) {
            manualQueued = true;
            setStatus("正在检查 YouTube 登录状态…", true);
          }
          return;
        }
        if (!manual && !isYoutubePage(web.getURL())) return;
        checking = true;
        if (manual) setStatus("正在检查 YouTube 登录状态…", true);
        try {
          const ok = await verify();
          if (ok && popup === win && !win.isDestroyed()) {
            failed = false;
            manualQueued = false;
            win.close();
            parent()?.focus?.();
            return;
          }
          if (manual) {
            setStatus("暂未检测到 YouTube 登录态，请先完成 Google 登录并进入 youtube.com", false);
          }
        } catch {
          failed = true;
          if (manual) setStatus("检测失败，请检查代理或网络后点击重试", false);
        } finally {
          checking = false;
          if (manualQueued && popup === win && !win.isDestroyed()) {
            manualQueued = false;
            void check(true);
          }
        }
      };
      triggerCheck = check;
      const timer = setInterval(() => { void check(false); }, 1500);
      web.on("did-navigate", () => { void check(false); });
      web.on("did-navigate-in-page", () => { void check(false); });
      web.on("did-finish-load", () => { void check(false); });
      win.once("closed", () => {
        generation++;
        popup = undefined;
        clearInterval(timer);
        if (!active && failed) reject(new Error("Login failed"));
        else resolve(active);
      });
      start()
        .catch(err => {
          if (popup === win && err.code !== "ERR_ABORTED") { failed = true; win.close(); }
        });
    });
  }
  return {
    login, verify,
    syncCookies: () => refreshCookieSnapshot(generation),
    cookieHeaderForUrl,
    async disconnect() {
      disconnecting++;
      generation++;
      active = false;
      cachedYoutubeCookies = [];
      popup?.close();
      try {
        await partition().clearStorageData();
        await partition().clearCache();
        await clearLegacyDefaultCookies().catch(() => {});
      } finally {
        disconnecting--;
      }
    },
    async channels() {
      if (disconnecting > 0 || !active) throw new Error("Login required");
      const token = generation;
      const html = await page();
      if (disconnecting > 0 || !active || token !== generation) throw new Error("Login required");
      return youtubeChannels(html);
    },
    async authorization() {
      if (disconnecting > 0) return;
      const token = generation;
      if (!active && !(await verify())) return;
      if (disconnecting > 0 || token !== generation) return;
      const values = await cookies();
      if (disconnecting > 0 || token !== generation) return;
      if (!hasLogin(values)) active = false;
      if (active) return { jar: youtubeJar(values) };
    },
  };
}

module.exports = { createNativeLogin, loginOrigin, youtubeJar, youtubeChannels, biliChannels, readBiliFollows };

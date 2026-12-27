/* eslint-disable @typescript-eslint/no-require-imports */
const { promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);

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
    const fields = [cookie.domain, cookie.domain.startsWith(".") ? "TRUE" : "FALSE", cookie.path,
      cookie.secure ? "TRUE" : "FALSE", Math.floor(cookie.expirationDate || 0), cookie.name, cookie.value];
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

function createNativeLogin({ session, BrowserWindow, parent, proxy }) {
  let popup;
  let active = false;
  let generation = 0;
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
    return values.some(c => /^(?:SID|__Secure-[13]PSID)$/.test(c.name));
  }
  async function verify() {
    const token = generation;
    active = false;
    const saved = await cookies();
    if (!hasLogin(saved) || token !== generation) return false;
    const signedIn = /"LOGGED_IN"\s*:\s*true/.test(await page());
    if (token !== generation) return false;
    active = signedIn;
    return active;
  }
  async function login() {
    if (popup) throw new Error("Login already open");
    await configure();
    const ses = partition();
    active = false;
    ses.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    const win = new BrowserWindow({
      title: "登录 YouTube", width: 540, height: 740, parent: parent(), modal: true,
      webPreferences: { session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    popup = win;
    const web = win.webContents;
    web.setWindowOpenHandler(() => ({ action: "deny" }));
    for (const event of ["will-navigate", "will-redirect"]) {
      web.on(event, (e, url) => { if (!loginOrigin(url)) e.preventDefault(); });
    }
    return new Promise((resolve, reject) => {
      let checking = false;
      let failed = false;
      const check = async () => {
        if (checking || popup !== win || win.isDestroyed() || !isYoutubePage(web.getURL())) return;
        checking = true;
        try {
          if (await verify() && popup === win && !win.isDestroyed()) {
            failed = false;
            win.close();
            parent()?.focus?.();
          }
        } catch { failed = true; }
        finally { checking = false; }
      };
      const timer = setInterval(check, 1500);
      web.on("did-navigate", check);
      web.on("did-navigate-in-page", check);
      web.on("did-finish-load", check);
      win.once("closed", () => {
        generation++;
        popup = undefined;
        clearInterval(timer);
        if (!active && failed) reject(new Error("Login failed"));
        else resolve(active);
      });
      win.loadURL("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F")
        .catch(err => {
          if (popup === win && err.code !== "ERR_ABORTED") { failed = true; win.close(); }
        });
    });
  }
  return {
    login, verify,
    async disconnect() {
      generation++;
      active = false;
      popup?.close();
      await partition().clearStorageData();
      await partition().clearCache();
    },
    async channels() {
      if (!active) throw new Error("Login required");
      return youtubeChannels(await page());
    },
    async authorization() {
      if (!active && !(await verify())) return;
      const values = await cookies();
      if (!hasLogin(values)) active = false;
      if (active) return { jar: youtubeJar(values) };
    },
  };
}

module.exports = { createNativeLogin, loginOrigin, youtubeJar, youtubeChannels, biliChannels, readBiliFollows };

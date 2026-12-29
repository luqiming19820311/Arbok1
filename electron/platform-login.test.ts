// @vitest-environment node
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { youtubeChannels, biliChannels, loginOrigin, youtubeJar } from "./platform-login.cjs";

test("only trusted sign-in origins are allowed", () => {
  expect(loginOrigin("https://accounts.google.com/ServiceLogin")).toBe(true);
  expect(loginOrigin("https://www.youtube.com/")).toBe(true);
  expect(loginOrigin("https://m.youtube.com/")).toBe(true);
  expect(loginOrigin("https://accounts.google.com.example.org/")).toBe(false);
  expect(loginOrigin("http://www.youtube.com/")).toBe(false);
});

test("a signed-out page never provides subscriptions and duplicate channels are removed", () => {
  const id = "UC" + "a".repeat(22);
  const gridId = "UC" + "b".repeat(22);
  const channel = { channelRenderer: { channelId: id, title: { runs: [{ text: "Example" }] } } };
  const gridChannel = { gridChannelRenderer: { channelId: gridId, title: { simpleText: "Grid Example" } } };
  const html = 'var ytInitialData = ' + JSON.stringify({ contents: [channel, channel, gridChannel] }) + '; var extra = 1;</script>';
  expect(() => youtubeChannels(html)).toThrow();
  expect(youtubeChannels('"LOGGED_IN":true;' + html)).toEqual([
    { name: "Example", url: "https://www.youtube.com/channel/" + id, id },
    { name: "Grid Example", url: "https://www.youtube.com/channel/" + gridId, id: gridId },
  ]);
});

test("only YouTube cookies from the dedicated session can reach the download worker", () => {
  const jar = youtubeJar([
    { name: "session", domain: ".youtube.com", path: "/", value: "fixture", secure: true },
    { name: "LOGIN_INFO", domain: ".youtube.com", path: "/", value: "fixture", secure: true, httpOnly: true },
    { name: "session", domain: ".google.com", path: "/", value: "fixture", secure: true },
    { name: "session", domain: "otheryoutube.com", path: "/", value: "fixture", secure: true },
  ]);
  expect(jar).toContain(".youtube.com\tTRUE");
  expect(jar).toContain("#HttpOnly_.youtube.com\tTRUE");
  expect(jar).not.toContain("google.com");
  expect(jar).not.toContain("otheryoutube");
});

test("Bilibili checks login before requesting the user's own follows", async () => {
  const get = vi.fn().mockResolvedValueOnce({ data: { isLogin: false } });
  await expect(biliChannels(get)).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValueOnce({ data: { isLogin: true, mid: 123 } })
    .mockResolvedValueOnce({ code: 0, data: { total: 1, list: [{ uname: "Demo", mid: 456 }] } });
  expect(await biliChannels(get)).toEqual([{ id: "456", name: "Demo", url: "https://space.bilibili.com/456" }]);
});

test("verified sessions restore after restart, expire and clear on disconnect", async () => {
  const { createNativeLogin } = await import("./platform-login.cjs");
  const cookies = { get: vi.fn().mockResolvedValue([{ domain: ".youtube.com", name: "SID", path: "/", value: "fixture" }]) };
  const ses = {
    cookies, setProxy: vi.fn(), clearCache: vi.fn(), clearStorageData: vi.fn(),
    fetch: vi.fn(async () => ({
      ok: true, url: "https://www.youtube.com/feed/channels", text: async () => '"LOGGED_IN":true',
    })),
  };
  const service = createNativeLogin({ session: { fromPartition: () => ses }, proxy: () => "", BrowserWindow: null, parent: () => null });
  expect(await service.verify()).toBe(true);
  expect((await service.authorization())?.jar).toContain(".youtube.com");
  cookies.get.mockResolvedValue([{ domain: ".youtube.com", name: "PREF", path: "/", value: "fixture" }]);
  expect(await service.verify()).toBe(false);
  expect(await service.authorization()).toBeUndefined();
  await service.disconnect();
  expect(ses.clearStorageData).toHaveBeenCalled();
  expect(ses.clearCache).toHaveBeenCalled();
});

test("native login detects completion and closes popup when Electron session.fetch returns empty res.url", async () => {
  const { createNativeLogin } = await import("./platform-login.cjs");
  const id = "UC" + "c".repeat(22);
  const channelHtml = '"LOGGED_IN":true; var ytInitialData = ' + JSON.stringify({
    contents: [{ channelRenderer: { channelId: id, title: { simpleText: "Signed Channel" } } }],
  }) + ";</script>";

  const cookies = { get: vi.fn().mockResolvedValue([{ domain: ".youtube.com", name: "__Secure-1PSID", path: "/", value: "fixture" }]) };
  const ses = {
    cookies,
    setProxy: vi.fn(),
    clearCache: vi.fn(),
    clearStorageData: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    fetch: vi.fn(async () => ({
      ok: true,
      status: 200,
      url: "",
      text: async () => channelHtml,
    })),
  };

  let popupClosed = false;
  let currentUrl = "https://accounts.google.com/ServiceLogin";

  class FakeBrowserWindow extends EventEmitter {
    webContents: EventEmitter & { getURL: () => string; setWindowOpenHandler: ReturnType<typeof vi.fn> };
    closed = false;
    loadURL = vi.fn(async () => {
      currentUrl = "https://www.youtube.com/";
      this.webContents.emit("did-navigate");
    });
    constructor() {
      super();
      const web = Object.assign(new EventEmitter(), {
        getURL: () => currentUrl,
        setWindowOpenHandler: vi.fn(),
      });
      this.webContents = web;
    }
    isDestroyed() {
      return this.closed;
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      popupClosed = true;
      this.emit("closed");
    }
  }

  const parentFocus = vi.fn();
  const service = createNativeLogin({
    session: { fromPartition: () => ses },
    proxy: () => "",
    BrowserWindow: FakeBrowserWindow,
    parent: () => ({ focus: parentFocus }),
  });

  await expect(service.login()).resolves.toBe(true);
  expect(popupClosed).toBe(true);
  expect(parentFocus).toHaveBeenCalledTimes(1);
  await expect(service.channels()).resolves.toEqual([
    { name: "Signed Channel", url: "https://www.youtube.com/channel/" + id, id },
  ]);

  ses.fetch.mockResolvedValueOnce({
    ok: false,
    status: 401,
    url: "",
    text: async () => "",
  });
  await expect(service.verify()).resolves.toBe(false);

  ses.fetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    url: "https://accounts.google.com/ServiceLogin",
    text: async () => '"LOGGED_IN":true',
  });
  await expect(service.verify()).rejects.toThrow("Login unavailable");
});

test("in-app YouTube session scopes cookies per URL, does not write defaultSession, and prevents disconnect races", async () => {
  const { createNativeLogin } = await import("./platform-login.cjs");
  let releaseSnapshot!: () => void;
  const partitionCookies = [
    { domain: ".youtube.com", name: "__Secure-1PSID", path: "/", value: "yt1", secure: true, httpOnly: true, expirationDate: 1999999999 },
    { domain: "m.youtube.com", name: "MOBILE_ONLY", path: "/", value: "m1", secure: true, hostOnly: true, expirationDate: 1999999999 },
    { domain: "www.youtube.com", name: "EMBED_ONLY", path: "/embed", value: "e1", secure: true, hostOnly: true, expirationDate: 1999999999 },
    { domain: ".google.com", name: "NID", path: "/", value: "g1", secure: true, httpOnly: true, expirationDate: 1999999999 },
  ];
  const defaultStore = [
    { domain: "127.0.0.1", name: "local", path: "/", value: "keep" },
    { domain: ".youtube.com", name: "STALE_YT", path: "/", value: "old", secure: true },
  ];
  const defaultCookies = {
    get: vi.fn(async () => defaultStore),
    set: vi.fn<(cookie: Record<string, unknown>) => Promise<void>>(async () => {}),
    remove: vi.fn<(url: string, name: string) => Promise<void>>(async () => {}),
  };
  let delayNextSnapshot = false;
  const ses = {
    cookies: {
      get: vi.fn(async (filter?: Record<string, unknown>) => {
        if (delayNextSnapshot && (!filter || !filter.url)) {
          delayNextSnapshot = false;
          await new Promise<void>((r) => { releaseSnapshot = r; });
        }
        return partitionCookies;
      }),
    },
    setProxy: vi.fn(),
    clearCache: vi.fn(),
    clearStorageData: vi.fn(),
    fetch: vi.fn(async () => ({ ok: true, status: 200, url: "", text: async () => '"LOGGED_IN":true' })),
  };
  const service = createNativeLogin({
    session: { fromPartition: () => ses, defaultSession: { cookies: defaultCookies } },
    proxy: () => "",
    BrowserWindow: null,
    parent: () => null,
  });

  await expect(service.verify()).resolves.toBe(true);
  expect(defaultCookies.set).not.toHaveBeenCalled();

  const embedHeader = service.cookieHeaderForUrl("https://www.youtube.com/embed/vyxYLmHUIj0");
  expect(embedHeader).toContain("__Secure-1PSID=yt1");
  expect(embedHeader).toContain("EMBED_ONLY=e1");
  expect(embedHeader).not.toContain("MOBILE_ONLY");
  expect(embedHeader).not.toContain("NID");

  const apiHeader = service.cookieHeaderForUrl("https://www.youtube.com/youtubei/v1/player");
  expect(apiHeader).toContain("__Secure-1PSID=yt1");
  expect(apiHeader).not.toContain("EMBED_ONLY");
  expect(service.cookieHeaderForUrl("https://example.com/embed/vyxYLmHUIj0")).toBe("");

  // Start a slow sync and disconnect while it is in flight: disconnect must win.
  delayNextSnapshot = true;
  const inflightSync = service.syncCookies();
  await Promise.resolve();
  const disconnectPromise = service.disconnect();
  releaseSnapshot();
  await Promise.all([inflightSync, disconnectPromise]);

  expect(service.cookieHeaderForUrl("https://www.youtube.com/embed/vyxYLmHUIj0")).toBe("");
  expect(defaultCookies.remove).toHaveBeenCalledTimes(1);
  expect(defaultCookies.remove.mock.calls[0][1]).toBe("STALE_YT");
});

test("authorization returns undefined while disconnect is clearing storage or interrupts an in-flight call", async () => {
  const { createNativeLogin } = await import("./platform-login.cjs");
  let releaseClear!: () => void;
  let releaseMidFlightCookies!: () => void;
  let delayNextCookieRead = false;
  const partitionCookies = [{ domain: ".youtube.com", name: "__Secure-1PSID", path: "/", value: "yt1", secure: true }];
  const ses = {
    cookies: {
      get: vi.fn(async () => {
        if (delayNextCookieRead) {
          delayNextCookieRead = false;
          await new Promise<void>((r) => { releaseMidFlightCookies = r; });
        }
        return partitionCookies;
      }),
    },
    setProxy: vi.fn(),
    clearCache: vi.fn(),
    clearStorageData: vi.fn(async () => {
      await new Promise<void>((r) => { releaseClear = r; });
    }),
    fetch: vi.fn(async () => ({ ok: true, status: 200, url: "", text: async () => '"LOGGED_IN":true' })),
  };
  const service = createNativeLogin({
    session: { fromPartition: () => ses },
    proxy: () => "",
    BrowserWindow: null,
    parent: () => null,
  });

  await expect(service.verify()).resolves.toBe(true);

  // Case 1: authorization() starts, then disconnect() runs while cookies() is awaiting.
  delayNextCookieRead = true;
  const midFlightAuth = service.authorization();
  await Promise.resolve();
  const firstDisconnect = service.disconnect();
  // Case 2: another authorization() starts while disconnect() is awaiting clearStorageData().
  const duringDisconnectAuth = service.authorization();
  releaseMidFlightCookies();
  releaseClear();

  await expect(midFlightAuth).resolves.toBeUndefined();
  await expect(duringDisconnectAuth).resolves.toBeUndefined();
  await firstDisconnect;
});

test("channels rejects when disconnect runs while subscription page fetch is in flight", async () => {
  const { createNativeLogin } = await import("./platform-login.cjs");
  let releaseChannelsFetch!: () => void;
  let delayNextFetch = false;
  const id = "UC" + "d".repeat(22);
  const channelHtml = '"LOGGED_IN":true; var ytInitialData = ' + JSON.stringify({
    contents: [{ channelRenderer: { channelId: id, title: { simpleText: "Stale Channel" } } }],
  }) + ";</script>";
  const ses = {
    cookies: { get: vi.fn(async () => [{ domain: ".youtube.com", name: "__Secure-1PSID", path: "/", value: "yt1", secure: true }]) },
    setProxy: vi.fn(),
    clearCache: vi.fn(),
    clearStorageData: vi.fn(),
    fetch: vi.fn(async () => {
      if (delayNextFetch) {
        delayNextFetch = false;
        await new Promise<void>((r) => { releaseChannelsFetch = r; });
      }
      return { ok: true, status: 200, url: "", text: async () => channelHtml };
    }),
  };
  const service = createNativeLogin({
    session: { fromPartition: () => ses },
    proxy: () => "",
    BrowserWindow: null,
    parent: () => null,
  });

  await expect(service.verify()).resolves.toBe(true);
  delayNextFetch = true;
  const inflightChannels = service.channels();
  await Promise.resolve();
  await service.disconnect();
  releaseChannelsFetch();
  await expect(inflightChannels).rejects.toThrow("Login required");
});

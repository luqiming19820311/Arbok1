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
  const jar = youtubeJar([".youtube.com", ".google.com", "otheryoutube.com"].map(domain => ({
    name: "session", domain, path: "/", value: "fixture", secure: true,
  })));
  expect(jar).toContain(".youtube.com\tTRUE");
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

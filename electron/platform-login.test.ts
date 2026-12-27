// @vitest-environment node
import { expect, test, vi } from "vitest";
import { youtubeChannels, biliChannels, loginOrigin, youtubeJar } from "./platform-login.cjs";

test("only trusted sign-in origins are allowed", () => {
  expect(loginOrigin("https://accounts.google.com/ServiceLogin")).toBe(true);
  expect(loginOrigin("https://www.youtube.com/")).toBe(true);
  expect(loginOrigin("https://accounts.google.com.example.org/")).toBe(false);
  expect(loginOrigin("http://www.youtube.com/")).toBe(false);
});

test("a signed-out page never provides subscriptions and duplicate channels are removed", () => {
  const id = "UC" + "a".repeat(22);
  const channel = { channelRenderer: { channelId: id, title: { runs: [{ text: "Example" }] } } };
  const html = 'var ytInitialData = ' + JSON.stringify({ contents: [channel, channel] }) + ';</script>';
  expect(() => youtubeChannels(html)).toThrow();
  expect(youtubeChannels('"LOGGED_IN":true;' + html)).toEqual([
    { name: "Example", url: "https://www.youtube.com/channel/" + id, id },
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

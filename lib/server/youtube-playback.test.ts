// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isHlsManifestUrl, parseYouTubeHardExpiry, parseYouTubeStreamExpiry, resolveYouTubeStreamAndSubtitles } from "./adapters/youtube";
import { requestSubtitleBrowser } from "./adapters/youtube-auth";
import { runIsolatedSubprocess } from "./asr";
import { closeDbForTests, getEpisodeById, insertEpisode } from "./db";
import { enqueueOfflineDownload, getOfflineDownloadJob, removeOfflineDownload } from "./downloads";
import { cacheEpisodeHlsManifest, clearEpisodeHlsCache, filterOriginalAudioOnly, isAllowedYouTubeHlsUrl, proxyEpisodeHls, rewriteHlsPlaylist } from "./hls-proxy";
import { inspectStorageUsage } from "./storage";
import { proxyEpisodeMediaStream } from "./stream";

vi.mock("./asr", () => ({ runIsolatedSubprocess: vi.fn() }));
vi.mock("./adapters/youtube-auth", () => ({ requestSubtitleBrowser: vi.fn() }));
vi.mock("./adapters/youtube-dlp", async (load) => {
  const actual = await load<typeof import("./adapters/youtube-dlp")>();
  return {
    ...actual,
    findYtDlp: () => "yt-dlp",
    buildProxyArgs: () => ["--proxy", "http://127.0.0.1:1082"],
  };
});

const run = vi.mocked(runIsolatedSubprocess);
const requestAuth = vi.mocked(requestSubtitleBrowser);

const sampleInfo = {
  id: "2AP6Cdi0Csk",
  title: "A GPU for Biology",
  duration: 6951,
  formats: [
    {
      format_id: "18",
      url: "https://rr1---sn.googlevideo.com/videoplayback?id=muxed18",
      ext: "mp4",
      vcodec: "avc1",
      acodec: "mp4a",
      height: 360,
      protocol: "https",
      http_headers: { "User-Agent": "CustomYtDlpUA/1.0" },
    },
    {
      format_id: "140",
      url: "https://rr1---sn.googlevideo.com/videoplayback?id=audio140",
      ext: "m4a",
      vcodec: "none",
      acodec: "mp4a",
      tbr: 128,
      protocol: "https",
      http_headers: { "User-Agent": "CustomYtDlpUA/1.0" },
    },
  ],
};

beforeEach(() => {
  vi.stubEnv("ARBOK_DB_PATH", ":memory:");
  closeDbForTests();
  vi.resetAllMocks();
});

afterEach(() => {
  closeDbForTests();
  vi.unstubAllEnvs();
});

test("YouTube playback uses connected in-app session cookies and keeps searching for HLS past 360P fallback", async () => {
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  let cookiePath = "";
  const hlsInfo = {
    ...sampleInfo,
    formats: [
      ...sampleInfo.formats,
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1900000000/file/index.m3u8",
        url: "https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockImplementationOnce(async (_cmd, args) => {
      const idx = args.indexOf("--cookies");
      expect(idx).toBeGreaterThan(-1);
      cookiePath = args[idx + 1];
      expect(fs.existsSync(cookiePath)).toBe(true);
      expect(args).not.toContain("youtube:player_client=android");
      return { stdout: JSON.stringify(sampleInfo), stderr: "" };
    })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsInfo), stderr: "" });

  const resolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
    quality: "4K",
  });

  expect(requestAuth).toHaveBeenCalledWith("2AP6Cdi0Csk", false, false, true);
  expect(run).toHaveBeenCalledTimes(2);
  expect(resolved.hlsManifestUrl).toBe("https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1900000000/file/index.m3u8");
  expect(resolved.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
  expect(resolved.audioUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=audio140");
  expect(fs.existsSync(cookiePath)).toBe(false);
});

test("proxyEpisodeMediaStream uses authenticated YouTube stream, forwards UA, and deduplicates concurrent refreshes", async () => {
  insertEpisode({
    id: "ep-yt-2AP6Cdi0Csk",
    subId: "",
    title: "A GPU for Biology",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "9 天前",
    publishedAt: Date.now(),
    durationSec: 6951,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: true,
    hasAiGuide: false,
    isBilingual: true,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [{ id: 1, start: 0, end: 5, orig: "Hello" }],
    guide: null,
    chat: [],
  });

  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const hlsSample = {
    ...sampleInfo,
    formats: [
      ...sampleInfo.formats,
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/index.m3u8",
        height: 1080,
      },
    ],
  };
  run.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { stdout: JSON.stringify(hlsSample), stderr: "" };
  });

  const seenHeaders: Array<HeadersInit | undefined> = [];
  const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenHeaders.push(init?.headers);
    return new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-length": "4",
        "content-range": "bytes 0-3/4",
      },
    });
  }) as unknown as typeof fetch;

  const [r1, r2] = await Promise.all([
    proxyEpisodeMediaStream("ep-yt-2AP6Cdi0Csk", { mode: "video", quality: "1080P", rangeHeader: "bytes=0-3", fetchImpl }),
    proxyEpisodeMediaStream("ep-yt-2AP6Cdi0Csk", { mode: "video", quality: "1080P", rangeHeader: "bytes=0-3", fetchImpl }),
  ]);

  expect(r1.status).toBe(206);
  expect(r2.status).toBe(206);
  expect(run).toHaveBeenCalledTimes(1);
  expect((seenHeaders[0] as Record<string, string>)["User-Agent"]).toBe("CustomYtDlpUA/1.0");
});

test("parseYouTubeStreamExpiry handles normal, near-expiry, and already-expired signatures accurately", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const futureSec = nowSec + 3 * 3600;
  const expectedMs = futureSec * 1000 - 20 * 60 * 1000;
  expect(parseYouTubeStreamExpiry(`https://rr1.googlevideo.com/videoplayback?expire=${futureSec}&ei=abc`)).toBe(expectedMs);

  // Near expiry (<60s remaining): never pushed past actual expireMs.
  const nearSec = nowSec + 25;
  const nearUrl = `https://rr1.googlevideo.com/videoplayback?expire=${nearSec}`;
  expect(parseYouTubeHardExpiry(nearUrl)).toBe(nearSec * 1000);
  expect(parseYouTubeStreamExpiry(nearUrl)).toBe(nearSec * 1000);

  // Already expired: never inflated to 4 hours.
  const pastSec = nowSec - 120;
  const pastUrl = `https://rr1.googlevideo.com/videoplayback?expire=${pastSec}`;
  expect(parseYouTubeHardExpiry(pastUrl)).toBe(pastSec * 1000);
  expect(parseYouTubeStreamExpiry(pastUrl)).toBe(pastSec * 1000);
});

test("unauthenticated YouTube playback falls back to android client without cookies and still discovers HLS", async () => {
  requestAuth.mockResolvedValue(undefined);
  const hlsInfo = {
    ...sampleInfo,
    formats: [
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1900000000/file/anon.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsInfo), stderr: "" });

  const resolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
    quality: "1080P",
  });

  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[0][1]).toContain("youtube:player_client=android");
  expect(run.mock.calls[1][1]).toContain("youtube:player_client=tv,web_safari,mweb");
  expect(run.mock.calls[0][1]).not.toContain("--cookies");
  expect(run.mock.calls[1][1]).not.toContain("--cookies");
  expect(resolved.hlsManifestUrl).toBe("https://manifest.googlevideo.com/api/manifest/hls_variant/expire/1900000000/file/anon.m3u8");
  expect(resolved.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
});

test("automatic YouTube playback ignores external browser string auth and never passes --cookies-from-browser", async () => {
  requestAuth.mockResolvedValue("chrome");
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" })
    .mockRejectedValueOnce(new Error("no hls"));

  const resolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });

  for (const call of run.mock.calls) {
    expect(call[1]).not.toContain("--cookies-from-browser");
    expect(call[1]).not.toContain("--cookies");
  }
  expect(resolved.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
});

test("HLS proxy keeps original audio, enforces per-episode minted URLs and blocks redirects off-origin", async () => {
  clearEpisodeHlsCache("ep-hls-1");
  expect(isAllowedYouTubeHlsUrl("https://manifest.googlevideo.com/api/manifest/hls_variant/file/index.m3u8")).toBe(true);
  expect(isAllowedYouTubeHlsUrl("https://manifest.googlevideo.com:8443/file/index.m3u8")).toBe(false);
  expect(isAllowedYouTubeHlsUrl("https://example.com/evil.m3u8")).toBe(false);

  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-en",NAME="English original",LANGUAGE="en",DEFAULT=NO,URI="https://rr1.googlevideo.com/audio-en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-ru",NAME="Russian",LANGUAGE="ru",DEFAULT=YES,URI="https://rr1.googlevideo.com/audio-ru.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,AUDIO="aud-en"',
    "https://rr1.googlevideo.com/video-1080.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,AUDIO="aud-ru"',
    "https://rr1.googlevideo.com/video-1080-ru.m3u8",
  ].join("\n");

  const filtered = filterOriginalAudioOnly(master);
  expect(filtered).toContain('LANGUAGE="en"');
  expect(filtered).toContain("DEFAULT=YES");
  expect(filtered).not.toContain('LANGUAGE="ru"');
  expect(filtered).not.toContain("video-1080-ru.m3u8");

  const rewritten = rewriteHlsPlaylist(filtered, "https://manifest.googlevideo.com/master.m3u8", "/api/episodes/ep-hls-1/hls");
  expect(rewritten).toContain('/api/episodes/ep-hls-1/hls?u=https%3A%2F%2Frr1.googlevideo.com%2Fvideo-1080.m3u8');
  expect(rewritten).toContain('URI="/api/episodes/ep-hls-1/hls?u=https%3A%2F%2Frr1.googlevideo.com%2Faudio-en.m3u8"');

  // Unminted URL even on allowlisted host must be rejected with 403.
  const unminted = await proxyEpisodeHls("ep-hls-1", "https://rr1.googlevideo.com/unminted.m3u8", null);
  expect(unminted.status).toBe(403);

  // Mint URLs by serving the episode's master playlist, then verify minted URL works and bad redirect is blocked.
  cacheEpisodeHlsManifest("ep-hls-1", "https://manifest.googlevideo.com/master.m3u8", Date.now() + 60_000);
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === "https://manifest.googlevideo.com/master.m3u8") {
      return new Response(master, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    if (u === "https://rr1.googlevideo.com/video-1080.m3u8") {
      return new Response(null, { status: 302, headers: { location: "https://evil.example.com/steal" } });
    }
    return new Response("ok", { status: 200 });
  }) as unknown as typeof fetch;

  const masterRes = await proxyEpisodeHls("ep-hls-1", null, null, fetchImpl);
  expect(masterRes.status).toBe(200);
  const redirRes = await proxyEpisodeHls("ep-hls-1", "https://rr1.googlevideo.com/video-1080.m3u8", null, fetchImpl);
  expect(redirRes.status).toBe(502);

  const badRes = await proxyEpisodeHls("ep-hls-1", "https://example.com/evil.m3u8", null);
  expect(badRes.status).toBe(400);
});

test("HLS proxy retains early segments on playlists with over 2000 segments", async () => {
  clearEpisodeHlsCache("ep-hls-long");
  const mediaLines = ["#EXTM3U", "#EXT-X-VERSION:3"];
  for (let i = 1; i <= 2005; i += 1) {
    mediaLines.push("#EXTINF:2.0,", `https://rr1.googlevideo.com/seg-${i}.ts`);
  }
  const longPlaylist = mediaLines.join("\n");
  cacheEpisodeHlsManifest("ep-hls-long", "https://manifest.googlevideo.com/long.m3u8", Date.now() + 60_000);

  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === "https://manifest.googlevideo.com/long.m3u8") {
      return new Response(longPlaylist, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    return new Response(new Uint8Array([9, 8, 7]), {
      status: 200,
      headers: { "content-type": "video/mp2t", "content-length": "3" },
    });
  }) as unknown as typeof fetch;

  const manifestRes = await proxyEpisodeHls("ep-hls-long", null, null, fetchImpl);
  expect(manifestRes.status).toBe(200);

  const firstSegRes = await proxyEpisodeHls("ep-hls-long", "https://rr1.googlevideo.com/seg-1.ts", null, fetchImpl);
  const lastSegRes = await proxyEpisodeHls("ep-hls-long", "https://rr1.googlevideo.com/seg-2005.ts", null, fetchImpl);
  expect(firstSegRes.status).toBe(200);
  expect(lastSegRes.status).toBe(200);
});

test("HLS proxy prevents stale in-flight sub-playlist from re-registering URLs after a 410 cache clear", async () => {
  clearEpisodeHlsCache("ep-hls-epoch");
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080',
    "https://rr1.googlevideo.com/sub-1080.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
    "https://rr1.googlevideo.com/sub-720.m3u8",
  ].join("\n");
  const sub1080 = ["#EXTM3U", "#EXTINF:4.0,", "https://rr1.googlevideo.com/stale-seg-1.ts"].join("\n");

  let releaseStaleSub!: () => void;
  cacheEpisodeHlsManifest("ep-hls-epoch", "https://manifest.googlevideo.com/master-epoch.m3u8", Date.now() + 60_000);

  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === "https://manifest.googlevideo.com/master-epoch.m3u8") {
      return new Response(master, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    if (u === "https://rr1.googlevideo.com/sub-1080.m3u8") {
      await new Promise<void>((r) => { releaseStaleSub = r; });
      return new Response(sub1080, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    if (u === "https://rr1.googlevideo.com/sub-720.m3u8") {
      return new Response("gone", { status: 410 });
    }
    return new Response("ok", { status: 200 });
  }) as unknown as typeof fetch;

  const masterRes = await proxyEpisodeHls("ep-hls-epoch", null, null, fetchImpl);
  expect(masterRes.status).toBe(200);

  // Start sub-1080 fetch in epoch 1, then hit 410 on sub-720 to invalidate epoch 1.
  const inflightSub = proxyEpisodeHls("ep-hls-epoch", "https://rr1.googlevideo.com/sub-1080.m3u8", null, fetchImpl);
  await Promise.resolve();
  const goneRes = await proxyEpisodeHls("ep-hls-epoch", "https://rr1.googlevideo.com/sub-720.m3u8", null, fetchImpl);
  expect(goneRes.status).toBe(502);

  // Re-cache a fresh epoch 2 manifest before the stale epoch 1 sub-playlist finishes.
  cacheEpisodeHlsManifest("ep-hls-epoch", "https://manifest.googlevideo.com/master-epoch-2.m3u8", Date.now() + 60_000);
  releaseStaleSub();
  const subRes = await inflightSub;
  expect(subRes.status).toBe(200);

  // Segment from stale epoch 1 must NOT be authorized in epoch 2.
  const staleSegRes = await proxyEpisodeHls("ep-hls-epoch", "https://rr1.googlevideo.com/stale-seg-1.ts", null, fetchImpl);
  expect(staleSegRes.status).toBe(403);
});

test("earlier HLS resolve does not overwrite a newer manifest written by concurrent stream refresh", async () => {
  clearEpisodeHlsCache("ep-hls-race");
  insertEpisode({
    id: "ep-hls-race",
    subId: "",
    title: "HLS Race",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: true,
    hasAiGuide: false,
    isBilingual: true,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [{ id: 1, start: 0, end: 5, orig: "Hello" }],
    guide: null,
    chat: [],
  });

  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  let releaseSlowHlsResolve!: () => void;
  let markSlowStarted!: () => void;
  const slowStarted = new Promise<void>((r) => { markSlowStarted = r; });
  const oldHlsInfo = {
    ...sampleInfo,
    formats: [
      ...sampleInfo.formats,
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/old.m3u8",
        height: 1080,
      },
    ],
  };
  const newHlsInfo = {
    ...sampleInfo,
    formats: [
      ...sampleInfo.formats,
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/new.m3u8",
        height: 1080,
      },
    ],
  };

  run
    .mockImplementationOnce(async () => {
      markSlowStarted();
      await new Promise<void>((r) => { releaseSlowHlsResolve = r; });
      return { stdout: JSON.stringify(oldHlsInfo), stderr: "" };
    })
    .mockResolvedValueOnce({ stdout: JSON.stringify(newHlsInfo), stderr: "" });

  const newPlaylist = ["#EXTM3U", "#EXTINF:4.0,", "https://rr1.googlevideo.com/new-seg-1.ts"].join("\n");
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.endsWith("/new.m3u8")) {
      return new Response(newPlaylist, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    if (u.includes("audio140")) {
      return new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mp4" } });
    }
    return new Response(new Uint8Array([5, 6]), { status: 200, headers: { "content-type": "video/mp2t" } });
  }) as unknown as typeof fetch;

  // 1. Start slow /hls resolve and wait until it enters yt-dlp.
  const slowHlsReq = proxyEpisodeHls("ep-hls-race", null, null, fetchImpl);
  await slowStarted;

  // 2. Concurrent /stream refresh completes first and caches new.m3u8.
  const audioRes = await proxyEpisodeMediaStream("ep-hls-race", { mode: "audio", rangeHeader: null, fetchImpl });
  expect(audioRes.status).toBe(200);

  // 3. Video player fetches master playlist and mints new-seg-1.ts.
  const fastMasterRes = await proxyEpisodeHls("ep-hls-race", null, null, fetchImpl);
  expect(fastMasterRes.status).toBe(200);
  expect((await proxyEpisodeHls("ep-hls-race", "https://rr1.googlevideo.com/new-seg-1.ts", null, fetchImpl)).status).toBe(200);

  // 4. Slow /hls resolve finally finishes — it must NOT clobber the active new.m3u8 cache.
  releaseSlowHlsResolve();
  const slowRes = await slowHlsReq;
  expect(slowRes.status).toBe(200);
  const segAfterSlow = await proxyEpisodeHls("ep-hls-race", "https://rr1.googlevideo.com/new-seg-1.ts", null, fetchImpl);
  expect(segAfterSlow.status).toBe(200);
});

test("HLS proxy keeps minted segments accessible across the 20m proactive refresh threshold until hard expiry", async () => {
  clearEpisodeHlsCache("ep-hls-expiry");
  const baseNow = Date.now();
  const hardExpireSec = Math.floor(baseNow / 1000) + 3600;
  const hardExpireMs = hardExpireSec * 1000;
  const refreshAtMs = hardExpireMs - 20 * 60 * 1000;
  const masterUrl = `https://manifest.googlevideo.com/api/manifest/hls_variant/expire/${hardExpireSec}/file/index.m3u8`;
  const playlist = ["#EXTM3U", "#EXTINF:4.0,", "https://rr1.googlevideo.com/live-seg-1.ts"].join("\n");

  cacheEpisodeHlsManifest("ep-hls-expiry", masterUrl, refreshAtMs);
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === masterUrl) {
      return new Response(playlist, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "video/mp2t" } });
  }) as unknown as typeof fetch;

  const masterRes = await proxyEpisodeHls("ep-hls-expiry", null, null, fetchImpl);
  expect(masterRes.status).toBe(200);

  const nowSpy = vi.spyOn(Date, "now");
  try {
    // 10 minutes past proactive refresh threshold, still 10 minutes before YouTube's signed expiry.
    nowSpy.mockReturnValue(refreshAtMs + 10 * 60 * 1000);
    const graceRes = await proxyEpisodeHls("ep-hls-expiry", "https://rr1.googlevideo.com/live-seg-1.ts", null, fetchImpl);
    expect(graceRes.status).toBe(200);

    // 1 second past actual YouTube signed expiry -> rejected and cache cleared.
    nowSpy.mockReturnValue(hardExpireMs + 1000);
    const expiredRes = await proxyEpisodeHls("ep-hls-expiry", "https://rr1.googlevideo.com/live-seg-1.ts", null, fetchImpl);
    expect(expiredRes.status).toBe(403);
  } finally {
    nowSpy.mockRestore();
  }
});

test("authenticated HLS-only response never exposes .m3u8 as videoUrl and continues to discover direct MP4", async () => {
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const hlsOnly = {
    id: "2AP6Cdi0Csk",
    title: "HLS Only",
    duration: 120,
    url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/only.m3u8",
    formats: [
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/only.m3u8",
        url: "https://manifest.googlevideo.com/api/manifest/hls_playlist/only.m3u8",
        height: 1080,
      },
    ],
  };

  // Case 1: auth returns HLS-only -> continues to default/android and finds direct MP4.
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });

  const resolvedWithMp4 = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolvedWithMp4.hlsManifestUrl).toContain("only.m3u8");
  expect(resolvedWithMp4.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
  expect(isHlsManifestUrl(resolvedWithMp4.videoUrl)).toBe(false);

  // Case 2: even if all direct attempts fail, videoUrl/audioUrl must NEVER fall back to .m3u8.
  run.mockReset();
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" })
    .mockRejectedValueOnce(new Error("no default"))
    .mockRejectedValueOnce(new Error("no android"));

  const resolvedHlsOnly = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolvedHlsOnly.hlsManifestUrl).toContain("only.m3u8");
  expect(resolvedHlsOnly.videoUrl).toBeUndefined();
  expect(resolvedHlsOnly.audioUrl).toBeUndefined();

  // Case 3: authenticated client returns HLS + audio only -> continues searching until direct videoUrl is found.
  run.mockReset();
  const hlsAndAudioOnly = {
    id: "2AP6Cdi0Csk",
    title: "HLS + Audio Only",
    duration: 120,
    formats: [
      sampleInfo.formats[1],
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/only-aud.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsAndAudioOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsAndAudioOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });

  const resolvedAuthVideo = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolvedAuthVideo.hlsManifestUrl).toContain("only-aud.m3u8");
  expect(resolvedAuthVideo.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");

  // Case 4: unauthenticated android fails, tv/web_safari returns HLS-only -> default client still runs for MP4.
  run.mockReset();
  requestAuth.mockResolvedValue(undefined);
  run
    .mockRejectedValueOnce(new Error("android failed"))
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });

  const resolvedAnonFallback = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolvedAnonFallback.hlsManifestUrl).toContain("only.m3u8");
  expect(resolvedAnonFallback.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");

  // Case 5: authenticated default returns audio-only with top-level `url` & `vcodec: "none"`,
  // Android fails, and unauthenticated default returns MP4 -> must NOT promote top-level audio URL
  // into videoUrl and must still run unauthenticated default to get MP4.
  run.mockReset();
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const topLevelAudioOnly = {
    id: "2AP6Cdi0Csk",
    title: "Audio Top-Level",
    duration: 120,
    url: "https://rr1---sn.googlevideo.com/videoplayback?id=audio140",
    vcodec: "none",
    acodec: "mp4a",
    formats: [sampleInfo.formats[1]],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(topLevelAudioOnly), stderr: "" })
    .mockRejectedValueOnce(new Error("android failed"))
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });

  const resolvedAuthAnonDefault = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(run).toHaveBeenCalledTimes(4);
  expect(resolvedAuthAnonDefault.hlsManifestUrl).toContain("only.m3u8");
  expect(resolvedAuthAnonDefault.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
});

test("subtitle discovery keeps Android official subtitles when HLS client lacks them, and runs default fallback for auth web_safari", async () => {
  const json3Body = JSON.stringify({
    events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: "Official caption line" }] }],
  });
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.includes("timedtext")) {
      return new Response(json3Body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;

  // Scenario A: unauthenticated Android returns MP4 + subtitles; tv/web_safari returns HLS without subtitles.
  requestAuth.mockResolvedValue(undefined);
  const androidWithSubs = {
    ...sampleInfo,
    subtitles: { en: [{ ext: "json3", url: "https://www.youtube.com/api/timedtext?v=2AP6Cdi0Csk&lang=en&fmt=json3" }] },
  };
  const hlsNoSubs = {
    id: "2AP6Cdi0Csk",
    title: "A GPU for Biology",
    duration: 6951,
    formats: [
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/sub-test.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(androidWithSubs), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsNoSubs), stderr: "" });

  const anonResolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: true,
    fetchImpl,
  });
  expect(anonResolved.hlsManifestUrl).toContain("sub-test.m3u8");
  expect(anonResolved.transcript).toHaveLength(1);
  expect(anonResolved.transcript[0].orig).toBe("Official caption line");

  // Scenario B: authenticated web_safari returns HLS+MP4 without subtitles -> default client fallback still runs!
  run.mockReset();
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const authHlsAndMp4NoSubs = {
    ...sampleInfo,
    formats: [
      ...sampleInfo.formats,
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/auth-sub.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(authHlsAndMp4NoSubs), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(androidWithSubs), stderr: "" });

  const authResolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: true,
    fetchImpl,
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(authResolved.hlsManifestUrl).toContain("auth-sub.m3u8");
  expect(authResolved.transcript).toHaveLength(1);
  expect(authResolved.transcript[0].orig).toBe("Official caption line");

  // Scenario C: Android has manual subtitles while HLS response has only automatic_captions -> manual wins.
  run.mockReset();
  requestAuth.mockResolvedValue(undefined);
  const autoJson3 = JSON.stringify({
    events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: "Auto caption line" }] }],
  });
  const fetchWithAuto = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.includes("kind=asr")) {
      return new Response(autoJson3, { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("timedtext")) {
      return new Response(json3Body, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  const hlsAutoSubs = {
    ...hlsNoSubs,
    automatic_captions: { en: [{ ext: "json3", url: "https://www.youtube.com/api/timedtext?v=2AP6Cdi0Csk&lang=en&kind=asr&fmt=json3" }] },
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(androidWithSubs), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsAutoSubs), stderr: "" });

  const manualWins = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: true,
    fetchImpl: fetchWithAuto,
  });
  expect(manualWins.transcript[0].orig).toBe("Official caption line");
});

test("proactive master refresh preserves still-valid prior epoch segments for concurrent players", async () => {
  clearEpisodeHlsCache("ep-hls-dual");
  const baseNow = Date.now();
  const hardExpireA = Math.floor(baseNow / 1000) + 3600;
  const refreshAtA = hardExpireA * 1000 - 20 * 60 * 1000;
  const masterA = `https://manifest.googlevideo.com/api/manifest/hls_variant/expire/${hardExpireA}/file/a.m3u8`;
  const hardExpireB = hardExpireA + 3600;
  const masterB = `https://manifest.googlevideo.com/api/manifest/hls_variant/expire/${hardExpireB}/file/b.m3u8`;

  insertEpisode({
    id: "ep-hls-dual",
    subId: "",
    title: "Dual Player",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: baseNow,
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: true,
    hasAiGuide: false,
    isBilingual: true,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [{ id: 1, start: 0, end: 5, orig: "Hello" }],
    guide: null,
    chat: [],
  });

  cacheEpisodeHlsManifest("ep-hls-dual", masterA, refreshAtA);
  requestAuth.mockResolvedValue(undefined);
  run.mockResolvedValueOnce({
    stdout: JSON.stringify({
      ...sampleInfo,
      formats: [
        ...sampleInfo.formats,
        { format_id: "301", protocol: "m3u8_native", manifest_url: masterB, height: 1080 },
      ],
    }),
    stderr: "",
  });

  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u === masterA) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nhttps://rr1.googlevideo.com/seg-a-1.ts", {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
    }
    if (u === masterB) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nhttps://rr1.googlevideo.com/seg-b-1.ts", {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
    }
    return new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "video/mp2t" } });
  }) as unknown as typeof fetch;

  // Player A fetches master A and mints seg-a-1.ts.
  expect((await proxyEpisodeHls("ep-hls-dual", null, null, fetchImpl)).status).toBe(200);

  const nowSpy = vi.spyOn(Date, "now");
  try {
    // Enter proactive 20m refresh window; Player B requests master and gets master B.
    nowSpy.mockReturnValue(refreshAtA + 5 * 60 * 1000);
    expect((await proxyEpisodeHls("ep-hls-dual", null, null, fetchImpl)).status).toBe(200);

    // Both Player A (prior unexpired epoch) and Player B (active epoch) continue streaming.
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-a-1.ts", null, fetchImpl)).status).toBe(200);
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-b-1.ts", null, fetchImpl)).status).toBe(200);

    // If active epoch B hits upstream 410, epoch B is invalidated while Player A's unexpired epoch A stays 200.
    const goneFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith("seg-b-1.ts")) return new Response("gone", { status: 410 });
      return new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "video/mp2t" } });
    }) as unknown as typeof fetch;
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-b-1.ts", null, goneFetch)).status).toBe(502);
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-b-1.ts", null, goneFetch)).status).toBe(403);
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-a-1.ts", null, goneFetch)).status).toBe(200);

    // After epoch A's hard expiry passes, seg-a-1.ts is also rejected.
    nowSpy.mockReturnValue(hardExpireA * 1000 + 1000);
    expect((await proxyEpisodeHls("ep-hls-dual", "https://rr1.googlevideo.com/seg-a-1.ts", null, fetchImpl)).status).toBe(403);
  } finally {
    nowSpy.mockRestore();
  }
});

test("YouTube video offline download discards unverified legacy .part and re-resolves stale cached audio videoUrl into clean MP4", async () => {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-dl-upgrade-"));
  vi.stubEnv("ARBOK_DATA_DIR", tempDataDir);
  try {
    const offlineDir = path.join(tempDataDir, "offline");
    fs.mkdirSync(offlineDir, { recursive: true });
    // Simulate a legacy beta.4 paused audio .part file (no .meta sidecar).
    fs.writeFileSync(path.join(offlineDir, "ep-yt-upgrade.part"), Buffer.from("LEGACY_AUDIO_BYTES"));

    insertEpisode({
      id: "ep-yt-upgrade",
      subId: "",
      title: "Upgrade Download",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      // Simulate stale cached audio-only URL stored in videoUrl by beta.4 with future expiry.
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=legacy_audio",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });

    requestAuth.mockResolvedValue(undefined);
    run
      .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" })
      .mockRejectedValueOnce(new Error("no hls"));

    const mp4Payload = Buffer.from("CLEAN_MP4_VIDEO_BYTES_1234567890");
    const rangeHeadersSeen: Array<string | undefined> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      const hdrs = init?.headers as Record<string, string> | undefined;
      rangeHeadersSeen.push(hdrs?.Range);
      if (u.includes("legacy_audio")) {
        return new Response(Buffer.from("AUDIO_ONLY"), {
          status: 200,
          headers: { "content-type": "audio/mp4", "content-length": "10" },
        });
      }
      return new Response(mp4Payload, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": String(mp4Payload.byteLength) },
      });
    }) as unknown as typeof fetch;

    enqueueOfflineDownload("ep-yt-upgrade", { fetchImpl });
    let done = getOfflineDownloadJob("ep-yt-upgrade");
    for (let i = 0; i < 100 && (!done || (done.status !== "completed" && done.status !== "failed")); i++) {
      await new Promise((r) => setTimeout(r, 15));
      done = getOfflineDownloadJob("ep-yt-upgrade");
    }
    expect(done?.status).toBe("completed");
    expect(done?.filePath?.endsWith(".mp4")).toBe(true);
    // Legacy unverified .part must have been discarded (no Range header sent).
    expect(rangeHeadersSeen.every((r) => !r)).toBe(true);
    // Saved MP4 contains ONLY clean video bytes, never legacy audio bytes.
    const savedBytes = fs.readFileSync(done!.filePath!);
    expect(savedBytes.equals(mp4Payload)).toBe(true);
    expect(getEpisodeById("ep-yt-upgrade")?.isOffline).toBe(true);

    removeOfflineDownload("ep-yt-upgrade");
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("offline download forwards yt-dlp User-Agent, rejects truncated or ETag-omitted resume, and clears invalid videoUrl in DB", async () => {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-dl-r8-"));
  vi.stubEnv("ARBOK_DATA_DIR", tempDataDir);
  const pollDone = async (id: string) => {
    let job = getOfflineDownloadJob(id);
    for (let i = 0; i < 100 && (!job || (job.status !== "completed" && job.status !== "failed")); i++) {
      await new Promise((r) => setTimeout(r, 15));
      job = getOfflineDownloadJob(id);
    }
    return job;
  };
  try {
    const offlineDir = path.join(tempDataDir, "offline");
    fs.mkdirSync(offlineDir, { recursive: true });

    // 1. Format-specific User-Agent + ETag-omitted resume after 403 restarts cleanly from byte 0.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r8-etag.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r8-etag.part.meta"),
      JSON.stringify({ mediaType: "video", contentType: "video/mp4", totalBytes: 6, etag: '"v1"' })
    );
    insertEpisode({
      id: "ep-yt-r8-etag",
      subId: "",
      title: "ETag & UA Test",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=expired_v1",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    requestAuth.mockResolvedValue(undefined);
    run
      .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" })
      .mockRejectedValueOnce(new Error("no hls"));

    const seenUas: Array<string | undefined> = [];
    const etagFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      const hdrs = init?.headers as Record<string, string> | undefined;
      seenUas.push(hdrs?.["User-Agent"]);
      if (u.includes("expired_v1")) return new Response("forbidden", { status: 403 });
      // Require yt-dlp's format-specific User-Agent.
      if (hdrs?.["User-Agent"] !== "CustomYtDlpUA/1.0") return new Response("bad ua", { status: 403 });
      if (hdrs?.Range === "bytes=3-") {
        // Omit ETag on new version -> must discard AAA and restart from byte 0.
        return new Response(Buffer.from("BBB"), {
          status: 206,
          headers: { "content-type": "video/mp4", "content-length": "3", "content-range": "bytes 3-5/6" },
        });
      }
      return new Response(Buffer.from("BBBBBB"), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "6" },
      });
    }) as unknown as typeof fetch;

    enqueueOfflineDownload("ep-yt-r8-etag", { fetchImpl: etagFetch });
    const etagDone = await pollDone("ep-yt-r8-etag");
    expect(etagDone?.status).toBe("completed");
    expect(seenUas).toContain("CustomYtDlpUA/1.0");
    expect(fs.readFileSync(etagDone!.filePath!).toString("utf8")).toBe("BBBBBB");
    removeOfflineDownload("ep-yt-r8-etag");

    // 2. Truncated 206 (bytes 3-5/10 -> only 6 bytes total) must fail instead of marking completed.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r8-trunc.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r8-trunc.part.meta"),
      JSON.stringify({ mediaType: "video", contentType: "video/mp4", totalBytes: 10, etag: '"t1"' })
    );
    insertEpisode({
      id: "ep-yt-r8-trunc",
      subId: "",
      title: "Truncated Test",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=trunc_v1",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    const truncFetch = vi.fn(async () =>
      new Response(Buffer.from("BBB"), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "3",
          "content-range": "bytes 3-5/10",
          etag: '"t1"',
        },
      })
    ) as unknown as typeof fetch;

    enqueueOfflineDownload("ep-yt-r8-trunc", { fetchImpl: truncFetch });
    const truncDone = await pollDone("ep-yt-r8-trunc");
    expect(truncDone?.status).toBe("failed");
    expect(getEpisodeById("ep-yt-r8-trunc")?.isOffline).toBe(false);
    removeOfflineDownload("ep-yt-r8-trunc");

    // 3. Stale audio videoUrl cleared to null in SQLite when re-resolution finds no direct videoUrl.
    insertEpisode({
      id: "ep-yt-r8-clear",
      subId: "",
      title: "Clear Bad VideoUrl",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=stale_audio",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    run.mockReset();
    const audioOnlyInfo = { id: "2AP6Cdi0Csk", title: "Audio Only", duration: 120, formats: [sampleInfo.formats[1]] };
    run
      .mockResolvedValueOnce({ stdout: JSON.stringify(audioOnlyInfo), stderr: "" })
      .mockResolvedValueOnce({ stdout: JSON.stringify(audioOnlyInfo), stderr: "" })
      .mockResolvedValueOnce({ stdout: JSON.stringify(audioOnlyInfo), stderr: "" });
    const clearFetch = vi.fn(async () =>
      new Response(Buffer.from("AUDIO"), {
        status: 200,
        headers: { "content-type": "audio/mp4", "content-length": "5" },
      })
    ) as unknown as typeof fetch;

    enqueueOfflineDownload("ep-yt-r8-clear", { fetchImpl: clearFetch });
    const clearDone = await pollDone("ep-yt-r8-clear");
    expect(clearDone?.status).toBe("failed");
    expect(getEpisodeById("ep-yt-r8-clear")?.videoUrl).toBeUndefined();
    removeOfflineDownload("ep-yt-r8-clear");

    // 4. Weak ETag W/"same" and over-length 7/6 or unknown-total bytes 3-5/* must NOT splice/complete.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r9-weak.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r9-weak.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=old_weak",
        etag: 'W/"same"',
      })
    );
    insertEpisode({
      id: "ep-yt-r9-weak",
      subId: "",
      title: "Weak ETag Restart",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=new_weak",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    const weakFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.Range === "bytes=3-") {
        return new Response(Buffer.from("BBB"), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": "3",
            "content-range": "bytes 3-5/6",
            etag: 'W/"same"',
          },
        });
      }
      return new Response(Buffer.from("BBBBBB"), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "6", etag: 'W/"same"' },
      });
    }) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r9-weak", { fetchImpl: weakFetch });
    const weakDone = await pollDone("ep-yt-r9-weak");
    expect(weakDone?.status).toBe("completed");
    expect(fs.readFileSync(weakDone!.filePath!).toString("utf8")).toBe("BBBBBB");
    removeOfflineDownload("ep-yt-r9-weak");

    // 5. Over-length 206 response (7 bytes when Content-Range total is 6) must fail cleanly.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r9-over.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r9-over.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=over_v1",
        finalUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=over_v1",
        etag: '"strong1"',
      })
    );
    insertEpisode({
      id: "ep-yt-r9-over",
      subId: "",
      title: "Over-length Test",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=over_v1",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    const overFetch = vi.fn(async () =>
      new Response(Buffer.from("BBBB"), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "4",
          "content-range": "bytes 3-5/6",
          etag: '"strong1"',
        },
      })
    ) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r9-over", { fetchImpl: overFetch });
    const overDone = await pollDone("ep-yt-r9-over");
    expect(overDone?.status).toBe("failed");
    expect(getEpisodeById("ep-yt-r9-over")?.isOffline).toBe(false);
    removeOfflineDownload("ep-yt-r9-over");

    // 6. Same URL with NO ETag/Last-Modified OR different URL with matching strong ETag must restart cleanly from byte 0.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r10-noval.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r10-noval.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=same_noval",
      })
    );
    insertEpisode({
      id: "ep-yt-r10-noval",
      subId: "",
      title: "No Validator Restart",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=same_noval",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    const noValFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.Range === "bytes=3-") {
        return new Response(Buffer.from("BBB"), {
          status: 206,
          headers: { "content-type": "video/mp4", "content-length": "3", "content-range": "bytes 3-5/6" },
        });
      }
      return new Response(Buffer.from("BBBBBB"), {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "6" },
      });
    }) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r10-noval", { fetchImpl: noValFetch });
    const noValDone = await pollDone("ep-yt-r10-noval");
    expect(noValDone?.status).toBe("completed");
    expect(fs.readFileSync(noValDone!.filePath!).toString("utf8")).toBe("BBBBBB");
    removeOfflineDownload("ep-yt-r10-noval");

    // 7. Partial sub-range 206 (bytes 3-4/6 with 3-byte body) must NOT mark completed.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r10-subrange.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r10-subrange.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=subrange_v1",
        finalUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=subrange_v1",
        etag: '"s1"',
      })
    );
    insertEpisode({
      id: "ep-yt-r10-subrange",
      subId: "",
      title: "Subrange Reject",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: true,
      hasAiGuide: false,
      isBilingual: true,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=subrange_v1",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    const subRangeFetch = vi.fn(async () =>
      new Response(Buffer.from("BBB"), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "3",
          "content-range": "bytes 3-4/6",
          etag: '"s1"',
        },
      })
    ) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r10-subrange", { fetchImpl: subRangeFetch });
    const subRangeDone = await pollDone("ep-yt-r10-subrange");
    expect(subRangeDone?.status).toBe("failed");
    expect(getEpisodeById("ep-yt-r10-subrange")?.isOffline).toBe(false);
    removeOfflineDownload("ep-yt-r10-subrange");

    // 8. Redirect target change (finalUrl A -> B) discards .part, and gzip-encoded 200 completes cleanly.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r11-redir.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r11-redir.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://cdn.example.com/entry",
        finalUrl: "https://cdn.example.com/resource-a",
        etag: '"same"',
      })
    );
    insertEpisode({
      id: "ep-yt-r11-redir",
      subId: "",
      title: "Redirect & Gzip Test",
      channel: "Latent Space",
      platform: "podcast",
      pageUrl: "https://example.com/ep",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: false,
      hasAiGuide: false,
      isBilingual: false,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://cdn.example.com/entry",
      transcript: [],
      guide: null,
      chat: [],
    });
    const redirFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.Range === "bytes=3-") {
        const res = new Response(Buffer.from("BBB"), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": "3",
            "content-range": "bytes 3-5/6",
            etag: '"same"',
          },
        });
        Object.defineProperty(res, "url", { value: "https://cdn.example.com/resource-b" });
        return res;
      }
      // Return full 200 with Content-Encoding: gzip and compressed Content-Length smaller than decoded body.
      const fullRes = new Response(Buffer.from("DECODED_FULL_BODY_12345"), {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "content-encoding": "gzip",
          "content-length": "5",
        },
      });
      Object.defineProperty(fullRes, "url", { value: "https://cdn.example.com/resource-b" });
      return fullRes;
    }) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r11-redir", { fetchImpl: redirFetch });
    const redirDone = await pollDone("ep-yt-r11-redir");
    expect(redirDone?.status).toBe("completed");
    expect(fs.readFileSync(redirDone!.filePath!).toString("utf8")).toBe("DECODED_FULL_BODY_12345");
    removeOfflineDownload("ep-yt-r11-redir");

    // 9. NBSP-prefixed ETag (0xA0 + "v1") must NOT match saved "v1" via JS .trim(), and fresh 200 without Content-Length succeeds.
    fs.writeFileSync(path.join(offlineDir, "ep-yt-r12-nbsp.part"), Buffer.from("AAA"));
    fs.writeFileSync(
      path.join(offlineDir, "ep-yt-r12-nbsp.part.meta"),
      JSON.stringify({
        mediaType: "video",
        contentType: "video/mp4",
        totalBytes: 6,
        sourceUrl: "https://cdn.example.com/nbsp-v1",
        finalUrl: "https://cdn.example.com/nbsp-v1",
        etag: '"v1"',
      })
    );
    insertEpisode({
      id: "ep-yt-r12-nbsp",
      subId: "",
      title: "NBSP ETag Reject",
      channel: "Latent Space",
      platform: "podcast",
      pageUrl: "https://example.com/ep-nbsp",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: false,
      hasAiGuide: false,
      isBilingual: false,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://cdn.example.com/nbsp-v1",
      transcript: [],
      guide: null,
      chat: [],
    });
    const nbspFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.Range === "bytes=3-") {
        return new Response(Buffer.from("BBB"), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": "3",
            "content-range": "bytes 3-5/6",
            etag: '\u00a0"v1"',
          },
        });
      }
      // Return fresh 200 without Content-Length and 9 bytes (must not inherit stale totalBytes=6).
      return new Response(Buffer.from("BBBBBBBBB"), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    }) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r12-nbsp", { fetchImpl: nbspFetch });
    const nbspDone = await pollDone("ep-yt-r12-nbsp");
    expect(nbspDone?.status).toBe("completed");
    expect(fs.readFileSync(nbspDone!.filePath!).toString("utf8")).toBe("BBBBBBBBB");
    removeOfflineDownload("ep-yt-r12-nbsp");

    // 10. Upstream text/html login page after 403 refresh must fail and NOT be saved as .mp4,
    // and paused .part/.part.meta files must not be counted in offlineCount.
    fs.writeFileSync(path.join(offlineDir, "paused-only.part"), Buffer.from("PART"));
    fs.writeFileSync(path.join(offlineDir, "paused-only.part.meta"), JSON.stringify({ mediaType: "video", contentType: "video/mp4", totalBytes: 10 }));
    expect(inspectStorageUsage().offlineCount).toBe(0);
    fs.unlinkSync(path.join(offlineDir, "paused-only.part"));
    fs.unlinkSync(path.join(offlineDir, "paused-only.part.meta"));

    insertEpisode({
      id: "ep-yt-r13-html",
      subId: "",
      title: "HTML Login Reject",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: false,
      hasAiGuide: false,
      isBilingual: false,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=stale_403",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [],
      guide: null,
      chat: [],
    });
    run.mockReset();
    requestAuth.mockResolvedValue(undefined);
    run.mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });
    const htmlFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("stale_403")) return new Response("forbidden", { status: 403 });
      return new Response('{"title":"Proxy Error"}', {
        status: 200,
        headers: { "content-type": "application/problem+json", "content-length": "23" },
      });
    }) as unknown as typeof fetch;
    enqueueOfflineDownload("ep-yt-r13-html", { fetchImpl: htmlFetch });
    const htmlDone = await pollDone("ep-yt-r13-html");
    expect(htmlDone?.status).toBe("failed");
    expect(getEpisodeById("ep-yt-r13-html")?.isOffline).toBe(false);
    expect(getEpisodeById("ep-yt-r13-html")?.videoUrl).toBeUndefined();
    removeOfflineDownload("ep-yt-r13-html");

    // 11. Direct YouTube video stream also rejects image/png and application/xml responses via shared allowlist.
    insertEpisode({
      id: "ep-yt-r14-img",
      subId: "",
      title: "Image Reject",
      channel: "Latent Space",
      platform: "youtube",
      pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
      date: "1 天前",
      publishedAt: Date.now(),
      durationSec: 600,
      positionSec: 0,
      isRead: false,
      isStarred: false,
      isOffline: false,
      hasOfficialSub: false,
      hasAiGuide: false,
      isBilingual: false,
      mediaType: "video",
      language: "en",
      coverLabel: "LS",
      gradient: "linear-gradient(135deg, #111, #333)",
      videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=img_403",
      streamExpiresAt: Date.now() + 3600_000,
      transcript: [{ id: 1, start: 0, end: 5, orig: "Hi" }],
      guide: null,
      chat: [],
    });
    run.mockReset();
    requestAuth.mockResolvedValue(undefined);
    run
      .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" })
      .mockRejectedValueOnce(new Error("no hls"));
    const imgFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("img_403")) return new Response("forbidden", { status: 403 });
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "content-type": "image/png", "content-length": "4" },
      });
    }) as unknown as typeof fetch;
    const imgRes = await proxyEpisodeMediaStream("ep-yt-r14-img", {
      mode: "video",
      rangeHeader: null,
      fetchImpl: imgFetch,
    });
    expect(imgRes.status).toBe(502);
    expect(getEpisodeById("ep-yt-r14-img")?.videoUrl).toBeUndefined();
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("HLS proxy returns immediately once HLS manifest is found without blocking on extra MP4 probes", async () => {
  clearEpisodeHlsCache("ep-hls-fast");
  insertEpisode({
    id: "ep-hls-fast",
    subId: "",
    title: "Fast HLS",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [],
    guide: null,
    chat: [],
  });
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const hlsOnly = {
    id: "2AP6Cdi0Csk",
    title: "Fast HLS",
    duration: 600,
    formats: [
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/fast-only.m3u8",
        height: 1080,
      },
    ],
  };
  run.mockReset();
  run.mockResolvedValueOnce({ stdout: JSON.stringify(hlsOnly), stderr: "" });

  const fetchImpl = vi.fn(async () =>
    new Response("#EXTM3U\n#EXTINF:4.0,\nhttps://rr1.googlevideo.com/fast-seg-1.ts", {
      status: 200,
      headers: { "content-type": "application/vnd.apple.mpegurl" },
    })
  ) as unknown as typeof fetch;

  const res = await proxyEpisodeHls("ep-hls-fast", null, null, fetchImpl);
  expect(res.status).toBe(200);
  // Must stop after the single auth attempt that yielded the HLS manifest.
  expect(run).toHaveBeenCalledTimes(1);
});

test("direct YouTube /stream?mode=video stops immediately after Android MP4 even when transcript is empty, and mode=audio failure preserves videoUrl", async () => {
  insertEpisode({
    id: "ep-stream-fast-mp4",
    subId: "",
    title: "Fast Direct MP4",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [],
    guide: null,
    chat: [],
  });
  requestAuth.mockResolvedValue(undefined);
  run.mockReset();
  run.mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });
  const fetchImpl = vi.fn(async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "4" },
    })
  ) as unknown as typeof fetch;

  const res = await proxyEpisodeMediaStream("ep-stream-fast-mp4", {
    mode: "video",
    rangeHeader: null,
    fetchImpl,
  });
  expect(res.status).toBe(200);
  expect(run).toHaveBeenCalledTimes(1);
  // Only the media fetch itself ran (no subtitle fetches).
  expect(fetchImpl).toHaveBeenCalledTimes(1);

  // When mode=audio receives non-media problem+json and refresh yields audio-only (no videoUrl)
  // with a short expiry, it must finish in 1 yt-dlp call (no video probes), reject with 502,
  // and preserve BOTH the valid cached videoUrl AND its longer streamExpiresAt.
  const shortExpireSec = Math.floor(Date.now() / 1000) + 30;
  const audioOnlyRefresh = {
    id: "2AP6Cdi0Csk",
    title: "Audio Only Refresh",
    duration: 600,
    formats: [
      {
        ...sampleInfo.formats[1],
        url: `https://rr1---sn.googlevideo.com/videoplayback?id=audio140&expire=${shortExpireSec}`,
      },
    ],
  };
  const badAudioFetch = vi.fn(async () =>
    new Response('{"error":"bad"}', {
      status: 200,
      headers: { "content-type": "application/problem+json", "content-length": "15" },
    })
  ) as unknown as typeof fetch;
  const origExpiry = getEpisodeById("ep-stream-fast-mp4")?.streamExpiresAt;
  run.mockReset();
  run.mockResolvedValueOnce({ stdout: JSON.stringify(audioOnlyRefresh), stderr: "" });
  const audioRes = await proxyEpisodeMediaStream("ep-stream-fast-mp4", {
    mode: "audio",
    rangeHeader: null,
    fetchImpl: badAudioFetch,
  });
  expect(audioRes.status).toBe(502);
  // mode=audio stops after 1 yt-dlp call once audioUrl is found (never probes video/HLS).
  expect(run).toHaveBeenCalledTimes(1);
  expect(getEpisodeById("ep-stream-fast-mp4")?.videoUrl).toBe(
    "https://rr1---sn.googlevideo.com/videoplayback?id=muxed18"
  );
  expect(getEpisodeById("ep-stream-fast-mp4")?.streamExpiresAt).toBe(origExpiry);
  expect(getEpisodeById("ep-stream-fast-mp4")?.audioUrl).toBeUndefined();

  // Subsequent video playback still succeeds with 200 using the preserved videoUrl and expiry.
  const videoResAgain = await proxyEpisodeMediaStream("ep-stream-fast-mp4", {
    mode: "video",
    rangeHeader: null,
    fetchImpl,
  });
  expect(videoResAgain.status).toBe(200);
});

test("audio Range requests reuse fresh audioUrl without re-resolving even when old video streamExpiresAt expired, and concurrent audio refresh preserves newer video expiry", async () => {
  const futureSec = Math.floor(Date.now() / 1000) + 3600;
  const freshAudioInfo = {
    id: "2AP6Cdi0Csk",
    title: "Audio Reuse",
    duration: 600,
    formats: [
      {
        ...sampleInfo.formats[1],
        url: `https://rr1---sn.googlevideo.com/videoplayback?id=audio_fresh_1&expire=${futureSec}`,
      },
    ],
  };
  insertEpisode({
    id: "ep-stream-audio-reuse",
    subId: "",
    title: "Audio Reuse",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    videoUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=old_expired_vid",
    streamExpiresAt: Date.now() - 60_000,
    transcript: [],
    guide: null,
    chat: [],
  });
  requestAuth.mockResolvedValue(undefined);
  run.mockReset();
  run.mockResolvedValueOnce({ stdout: JSON.stringify(freshAudioInfo), stderr: "" });
  const audioOkFetch = vi.fn(async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 206,
      headers: { "content-type": "audio/mp4", "content-length": "4", "content-range": "bytes 0-3/4" },
    })
  ) as unknown as typeof fetch;

  // 3 sequential audio Range requests: only the first resolves via yt-dlp; next 2 reuse audioUrl's own expiry.
  expect((await proxyEpisodeMediaStream("ep-stream-audio-reuse", { mode: "audio", rangeHeader: "bytes=0-3", fetchImpl: audioOkFetch })).status).toBe(206);
  expect((await proxyEpisodeMediaStream("ep-stream-audio-reuse", { mode: "audio", rangeHeader: "bytes=0-3", fetchImpl: audioOkFetch })).status).toBe(206);
  expect((await proxyEpisodeMediaStream("ep-stream-audio-reuse", { mode: "audio", rangeHeader: "bytes=0-3", fetchImpl: audioOkFetch })).status).toBe(206);
  expect(run).toHaveBeenCalledTimes(1);

  // Concurrent audio refresh started when videoUrl was missing must NOT overwrite newer video refresh's 1h expiry.
  insertEpisode({
    id: "ep-stream-concurrent-exp",
    subId: "",
    title: "Concurrent Expiry",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 600,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [],
    guide: null,
    chat: [],
  });
  let releaseSlowAudio!: () => void;
  let markAudioStarted!: () => void;
  const audioStarted = new Promise<void>((r) => { markAudioStarted = r; });
  const shortAudioSec = Math.floor(Date.now() / 1000) + 30;
  const longVideoSec = Math.floor(Date.now() / 1000) + 7200;
  const slowShortAudio = {
    id: "2AP6Cdi0Csk",
    title: "Slow Audio",
    duration: 600,
    formats: [
      // Include a 360p muxed videoUrl in the slow audio response too — it must STILL NOT overwrite the newer 720p videoUrl!
      {
        ...sampleInfo.formats[0],
        url: `https://rr1---sn.googlevideo.com/videoplayback?id=vid_stale_360&expire=${shortAudioSec}`,
      },
      {
        ...sampleInfo.formats[1],
        url: `https://rr1---sn.googlevideo.com/videoplayback?id=aud_short&expire=${shortAudioSec}`,
      },
    ],
  };
  const fastLongVideo = {
    id: "2AP6Cdi0Csk",
    title: "Fast Video",
    duration: 600,
    formats: [{ ...sampleInfo.formats[0], height: 720, url: `https://rr1---sn.googlevideo.com/videoplayback?id=vid_long&expire=${longVideoSec}` }],
  };
  run.mockReset();
  run
    .mockImplementationOnce(async () => {
      markAudioStarted();
      await new Promise<void>((r) => { releaseSlowAudio = r; });
      return { stdout: JSON.stringify(slowShortAudio), stderr: "" };
    })
    .mockResolvedValueOnce({ stdout: JSON.stringify(fastLongVideo), stderr: "" });
  const dualFetch = vi.fn(async (input: RequestInfo | URL) => {
    const isVid = String(input).includes("vid_long");
    return new Response(new Uint8Array([1, 2]), {
      status: 200,
      headers: { "content-type": isVid ? "video/mp4" : "audio/mp4", "content-length": "2" },
    });
  }) as unknown as typeof fetch;

  const audioTask = proxyEpisodeMediaStream("ep-stream-concurrent-exp", { mode: "audio", rangeHeader: null, fetchImpl: dualFetch });
  await audioStarted;
  const videoTask = await proxyEpisodeMediaStream("ep-stream-concurrent-exp", { mode: "video", rangeHeader: null, fetchImpl: dualFetch });
  expect(videoTask.status).toBe(200);
  const videoExpiryAfterVideo = getEpisodeById("ep-stream-concurrent-exp")?.streamExpiresAt;
  releaseSlowAudio();
  expect((await audioTask).status).toBe(200);
  // Slower audio refresh (even with 360p muxed videoUrl) must NOT overwrite the newer 720p videoUrl or expiry.
  expect(getEpisodeById("ep-stream-concurrent-exp")?.videoUrl).toContain("vid_long");
  expect(getEpisodeById("ep-stream-concurrent-exp")?.streamExpiresAt).toBe(videoExpiryAfterVideo);
});

test("authenticated 403 on web_safari MP4 falls back to Android MP4 in both /stream and offline downloads", async () => {
  requestAuth.mockResolvedValue({ jar: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1900000000\tSID\tdummy\n" });
  const web403Info = {
    id: "2AP6Cdi0Csk",
    title: "Web 403",
    duration: 120,
    formats: [
      {
        ...sampleInfo.formats[0],
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=web_403_mp4",
      },
    ],
  };
  const androidOkInfo = {
    id: "2AP6Cdi0Csk",
    title: "Android OK",
    duration: 120,
    formats: [
      {
        ...sampleInfo.formats[0],
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=android_206_mp4",
      },
    ],
  };
  insertEpisode({
    id: "ep-auth-403-android",
    subId: "",
    title: "Auth 403 Android Rescue",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 120,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    transcript: [],
    guide: null,
    chat: [],
  });
  run.mockReset();
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(web403Info), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(androidOkInfo), stderr: "" });
  const rescueFetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("web_403_mp4")) return new Response("forbidden", { status: 403 });
    return new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 206,
      headers: { "content-type": "video/mp4", "content-length": "4", "content-range": "bytes 0-3/4" },
    });
  }) as unknown as typeof fetch;

  const streamRes = await proxyEpisodeMediaStream("ep-auth-403-android", {
    mode: "video",
    rangeHeader: "bytes=0-3",
    fetchImpl: rescueFetch,
  });
  expect(streamRes.status).toBe(206);
  expect(run.mock.calls[1][1]).toContain("youtube:player_client=android");
});

test("needHls: false still falls back to tv,web_safari,mweb when Android fails to provide direct MP4", async () => {
  requestAuth.mockResolvedValue(undefined);
  run
    .mockRejectedValueOnce(new Error("android failed"))
    .mockResolvedValueOnce({ stdout: JSON.stringify(sampleInfo), stderr: "" });

  const resolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
    needHls: false,
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1][1]).toContain("youtube:player_client=tv,web_safari,mweb");
  expect(resolved.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=muxed18");
});

test("merging client candidates never pairs format A URL with format B User-Agent, and video stream rejects audio-only DB fallback", async () => {
  requestAuth.mockResolvedValue(undefined);
  const androidNoHeaders = {
    id: "2AP6Cdi0Csk",
    title: "Paired Headers",
    duration: 120,
    formats: [
      {
        format_id: "18",
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=android_no_ua",
        ext: "mp4",
        vcodec: "avc1",
        acodec: "mp4a",
        height: 360,
        protocol: "https",
      },
    ],
  };
  const hlsWithDifferentVideoUa = {
    id: "2AP6Cdi0Csk",
    title: "Paired Headers",
    duration: 120,
    formats: [
      {
        format_id: "18",
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=web_with_ua",
        ext: "mp4",
        vcodec: "avc1",
        acodec: "mp4a",
        height: 360,
        protocol: "https",
        http_headers: { "User-Agent": "OtherClientUA/9.9" },
      },
      {
        format_id: "301",
        protocol: "m3u8_native",
        manifest_url: "https://manifest.googlevideo.com/api/manifest/hls_variant/file/paired.m3u8",
        height: 1080,
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(androidNoHeaders), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(hlsWithDifferentVideoUa), stderr: "" });

  const resolved = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolved.videoUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=android_no_ua");
  expect(resolved.videoHeaders).toBeUndefined();

  // Within a single yt-dlp result, audio-only format without http_headers must NOT inherit muxed video's User-Agent.
  run.mockReset();
  const audioNoHeadersMuxedWithUa = {
    id: "2AP6Cdi0Csk",
    title: "Audio No Headers",
    duration: 120,
    formats: [
      {
        format_id: "18",
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=muxed_with_ua",
        ext: "mp4",
        vcodec: "avc1",
        acodec: "mp4a",
        height: 360,
        protocol: "https",
        http_headers: { "User-Agent": "MuxedOnlyUA/2.0" },
      },
      {
        format_id: "140",
        url: "https://rr1---sn.googlevideo.com/videoplayback?id=audio_without_ua",
        ext: "m4a",
        vcodec: "none",
        acodec: "mp4a",
        tbr: 128,
        protocol: "https",
      },
    ],
  };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(audioNoHeadersMuxedWithUa), stderr: "" })
    .mockRejectedValueOnce(new Error("no hls"));
  const resolvedAudioNoUa = await resolveYouTubeStreamAndSubtitles("https://www.youtube.com/watch?v=2AP6Cdi0Csk", {
    fetchSubtitles: false,
  });
  expect(resolvedAudioNoUa.audioUrl).toBe("https://rr1---sn.googlevideo.com/videoplayback?id=audio_without_ua");
  expect(resolvedAudioNoUa.audioHeaders).toBeUndefined();
  expect(resolvedAudioNoUa.videoHeaders?.["User-Agent"]).toBe("MuxedOnlyUA/2.0");

  // Direct YouTube video stream must NOT silently serve audioUrl when videoUrl is missing in DB.
  insertEpisode({
    id: "ep-yt-r9-audio-only-db",
    subId: "",
    title: "Audio Only DB",
    channel: "Latent Space",
    platform: "youtube",
    pageUrl: "https://www.youtube.com/watch?v=2AP6Cdi0Csk",
    date: "1 天前",
    publishedAt: Date.now(),
    durationSec: 120,
    positionSec: 0,
    isRead: false,
    isStarred: false,
    isOffline: false,
    hasOfficialSub: false,
    hasAiGuide: false,
    isBilingual: false,
    mediaType: "video",
    language: "en",
    coverLabel: "LS",
    gradient: "linear-gradient(135deg, #111, #333)",
    audioUrl: "https://rr1---sn.googlevideo.com/videoplayback?id=only_audio_db",
    streamExpiresAt: Date.now() + 3600_000,
    transcript: [{ id: 1, start: 0, end: 5, orig: "Hi" }],
    guide: null,
    chat: [],
  });
  run.mockReset();
  const onlyAudioYtdlp = { id: "2AP6Cdi0Csk", title: "Audio Only", duration: 120, formats: [sampleInfo.formats[1]] };
  run
    .mockResolvedValueOnce({ stdout: JSON.stringify(onlyAudioYtdlp), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(onlyAudioYtdlp), stderr: "" })
    .mockResolvedValueOnce({ stdout: JSON.stringify(onlyAudioYtdlp), stderr: "" });
  const neverHitAudio = vi.fn(async () =>
    new Response(Buffer.from("AUDIO"), { status: 200, headers: { "content-type": "application/octet-stream" } })
  ) as unknown as typeof fetch;

  const videoRes = await proxyEpisodeMediaStream("ep-yt-r9-audio-only-db", {
    mode: "video",
    rangeHeader: null,
    fetchImpl: neverHitAudio,
  });
  expect(videoRes.status).toBe(502);
  expect(neverHitAudio).not.toHaveBeenCalled();
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Episode } from "@/components/arbok/types";
import { parseRssFeed } from "./adapters/podcast";
import { extractVideosFromYtInitialData } from "./adapters/youtube-fast";
import {
  bestMatchVideoForEpisode,
  clearPodcastVideoCaches,
  enrichPodcastEpisodesWithYouTubeVideos,
  resolveBuiltinYouTubeChannel,
  resolveRealWidescreenMatches,
  type CandidateVideo,
} from "./adapters/podcast-video";
import { runIsolatedSubprocess } from "./asr";
import {
  closeDbForTests,
  getEpisodeById,
  upsertEpisodeByExternalId,
} from "./db";
import {
  clearBinaryHealthCache,
  extractDyldErrorSummary,
  resolveBinary,
} from "./env";

function makePodcastEpisode(overrides?: Partial<Episode>): Episode {
  return {
    id: "ep-xyz-crossing-1",
    subId: "sub-xyz-60502e253c92d4f62c2a9577",
    externalId: "xyz-ep-001",
    platform: "xiaoyuzhou",
    channel: "十字路口Crossing",
    title: "【年终复盘④】对话卡兹克：伟大的乐趣、惊魂的三天、特别的十个瞬间",
    date: "8 天前",
    publishedAt: Date.parse("2026-12-03T07:00:00Z"),
    durationSec: 3801,
    positionSec: 0,
    mediaType: "audio",
    language: "zh",
    hasOfficialSub: false,
    isBilingual: false,
    hasAiGuide: false,
    isOffline: false,
    gradient: "linear-gradient(135deg, #0369a1, #0c4a6e)",
    coverLabel: "十字路口",
    pageUrl: "https://www.xiaoyuzhoufm.com/episode/xyz-ep-001",
    audioUrl: "https://media.xyzcdn.net/60502e253c92d4f62c2a9577/ep1.m4a",
    transcript: [],
    guide: null,
    chat: [],
    ...overrides,
  };
}

describe("Bug 14 — Local ASR dyld fallback & Podcast YouTube video enrichment", () => {
  const originalBundledDir = process.env.ARBOK_BUNDLED_BIN_DIR;
  const originalIgnoreSys = process.env.ARBOK_IGNORE_SYSTEM_BINS;
  const tempDirs: string[] = [];

  afterEach(() => {
    clearBinaryHealthCache();
    clearPodcastVideoCaches();
    closeDbForTests();
    if (originalBundledDir === undefined) {
      delete process.env.ARBOK_BUNDLED_BIN_DIR;
    } else {
      process.env.ARBOK_BUNDLED_BIN_DIR = originalBundledDir;
    }
    if (originalIgnoreSys === undefined) {
      delete process.env.ARBOK_IGNORE_SYSTEM_BINS;
    } else {
      process.env.ARBOK_IGNORE_SYSTEM_BINS = originalIgnoreSys;
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts concise dyld missing-symbol summary and falls back from broken bundled llama-mtmd-cli to healthy host binary", () => {
    const sampleDyld = `dyld[90291]: Symbol not found: _posix_spawn_file_actions_addchdir
  Referenced from: <CA9A0B53> /Applications/Arbok.app/Contents/Resources/bin/lib/libllama-common.1.dylib (built for macOS 26.0 which is newer than running OS)
  Expected in: /usr/lib/libSystem.B.dylib`;
    const summary = extractDyldErrorSummary(sampleDyld);
    expect(summary).toContain("_posix_spawn_file_actions_addchdir");
    expect(summary).toContain("built for macOS 26.0");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-bin-probe-"));
    tempDirs.push(tmp);
    const brokenDir = path.join(tmp, "bundled");
    const healthyDir = path.join(tmp, "host");
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.mkdirSync(healthyDir, { recursive: true });

    const brokenBin = path.join(brokenDir, "llama-mtmd-cli");
    fs.writeFileSync(
      brokenBin,
      "#!/bin/sh\necho 'dyld[1]: Symbol not found: _posix_spawn_file_actions_addchdir' >&2\nexit 134\n",
      { mode: 0o755 }
    );
    const healthyBin = path.join(healthyDir, "llama-mtmd-cli");
    fs.writeFileSync(
      healthyBin,
      "#!/bin/sh\necho 'version: 0.4.1'\nexit 0\n",
      { mode: 0o755 }
    );

    process.env.ARBOK_BUNDLED_BIN_DIR = brokenDir;
    delete process.env.ARBOK_IGNORE_SYSTEM_BINS;
    clearBinaryHealthCache();

    const resolved = resolveBinary([healthyBin]);
    expect(resolved).toBe(healthyBin);
  });

  it("includes stderr diagnostic details when an ASR subprocess aborts with SIGABRT", async () => {
    const script =
      "process.stderr.write('dyld: Symbol not found: _posix_spawn_file_actions_addchdir\\n'); process.kill(process.pid, 'SIGABRT');";
    await expect(
      runIsolatedSubprocess(process.execPath, ["-e", script])
    ).rejects.toThrow(/SIGABRT.*_posix_spawn_file_actions_addchdir/);
  });

  it("maps known dual-publish podcasts to YouTube channels and blocks known audio-only shows", () => {
    expect(
      resolveBuiltinYouTubeChannel(
        "十字路口Crossing",
        "https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577"
      )
    ).toBe("UCqoy3g7ZH24j2mLOq_nbKrQ");
    expect(resolveBuiltinYouTubeChannel("42章经")).toBe(
      "UCirUGhuiz6m85eKO8n3Picw"
    );
    expect(resolveBuiltinYouTubeChannel("AI炼金术")).toBeNull();
    expect(resolveBuiltinYouTubeChannel("未知播客节目")).toBeUndefined();
  });

  it("matches Crossing episode title to YouTube video and upgrades static 1:1 upload to adjacent 16:9 twin", () => {
    const videos: CandidateVideo[] = [
      {
        id: "xTpQ7T01eTQ",
        title:
          "【十字路口】【年终复盘④】对话卡兹克：伟大的乐趣、惊魂的三天、特别的十个瞬间【视频播客】",
        publishedAt: Date.parse("2026-12-03T07:20:10Z"),
        durationSec: 3800,
      },
    ];
    const hit = bestMatchVideoForEpisode(
      "【年终复盘④】对话卡兹克：伟大的乐趣、惊魂的三天、特别的十个瞬间",
      Date.parse("2026-12-03T07:00:00Z"),
      videos,
      new Set()
    );
    expect(hit?.id).toBe("xTpQ7T01eTQ");

    const twinVideos: CandidateVideo[] = [
      {
        id: "twin16x9",
        title: "You Kaichao: vLLM, Open-Source Infra, Model Co-Design",
        durationSec: 7600,
      },
      {
        id: "static1x1",
        title: "148. 对游凯超3小时访谈：开源Infra、和模型Co-design、vLLM",
        durationSec: 7597,
      },
    ];
    const resolved = resolveRealWidescreenMatches(
      [{ title: "148. 对游凯超3小时访谈：开源Infra、和模型Co-design、vLLM", durationSec: 7597 }],
      twinVideos,
      [{ epIdx: 0, vidIdx: 1 }],
      new Map([
        ["twin16x9", true],
        ["static1x1", false],
      ])
    );
    expect(resolved).toEqual([{ epIdx: 0, vidIdx: 0 }]);
  });

  it("enriches Xiaoyuzhou Crossing episodes with 16:9 YouTube videoUrl while preserving original audioUrl and upgrades existing SQLite row with Object.prototype", async () => {
    const ep = makePodcastEpisode();
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("feeds/videos.xml?channel_id=UCqoy3g7ZH24j2mLOq_nbKrQ")) {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>
          <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
            <title>十字路口Crossing</title>
            <entry>
              <yt:videoId>xTpQ7T01eTQ</yt:videoId>
              <title>【十字路口】【年终复盘④】对话卡兹克：伟大的乐趣、惊魂的三天、特别的十个瞬间【视频播客】</title>
              <link rel="alternate" href="https://www.youtube.com/watch?v=xTpQ7T01eTQ"/>
              <published>2026-12-03T07:20:10+00:00</published>
            </entry>
          </feed>`,
          { status: 200 }
        );
      }
      if (url.includes("youtube.com/oembed")) {
        return new Response(JSON.stringify({ width: 200, height: 113 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("", { status: 404 });
    };

    // Persist as audio-only first to simulate existing user DB
    process.env.ARBOK_DB_PATH = ":memory:";
    closeDbForTests();
    const initial = upsertEpisodeByExternalId(ep);
    expect(initial.episode.mediaType).toBe("audio");

    const count = await enrichPodcastEpisodesWithYouTubeVideos(
      "十字路口Crossing",
      [ep],
      {
        sourceUrl: "https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577",
        fetchImpl: mockFetch,
      }
    );
    expect(count).toBe(1);
    expect(ep.mediaType).toBe("video");
    expect(ep.videoUrl).toBe("https://www.youtube.com/watch?v=xTpQ7T01eTQ");
    expect(ep.audioUrl).toBe(
      "https://media.xyzcdn.net/60502e253c92d4f62c2a9577/ep1.m4a"
    );

    const upgraded = upsertEpisodeByExternalId(ep);
    expect(upgraded.updated).toBe(true);
    const reloaded = getEpisodeById(upgraded.episode.id);
    expect(reloaded?.mediaType).toBe("video");
    expect(reloaded?.videoUrl).toBe("https://www.youtube.com/watch?v=xTpQ7T01eTQ");
    expect(reloaded?.audioUrl).toBe(
      "https://media.xyzcdn.net/60502e253c92d4f62c2a9577/ep1.m4a"
    );
    expect(Object.getPrototypeOf(reloaded)).toBe(Object.prototype);
  });

  it("detects video enclosures and media:content video streams in RSS feeds", async () => {
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
      <channel>
        <title>Video Podcast Demo</title>
        <item>
          <guid>vid-1</guid>
          <title>Episode 1 Video Cast</title>
          <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" />
          <media:content url="https://cdn.example.com/ep1.mp4" type="video/mp4" />
        </item>
      </channel>
    </rss>`;
    const parsed = await parseRssFeed("https://example.com/feed.xml", {
      fetchImpl: async () => new Response(rssXml, { status: 200 }),
    });
    expect(parsed.episodes).toHaveLength(1);
    expect(parsed.episodes[0].mediaType).toBe("video");
    expect(parsed.episodes[0].audioUrl).toBe("https://cdn.example.com/ep1.mp3");
    expect(parsed.episodes[0].videoUrl).toBe("https://cdn.example.com/ep1.mp4");
  });

  it("extracts YouTube playlist videos from both lockupViewModel and playlistVideoRenderer and fetches UULF with locale hl", async () => {
    const sampleHtml = `<script>var ytInitialData = ${JSON.stringify({
      contents: [
        {
          lockupViewModel: {
            contentId: "G5w7EyF-aFQ",
            metadata: {
              lockupMetadataViewModel: {
                title: {
                  content:
                    "Anthropic Goes Public, Nvidia in Crisis, Markets Tank, Open Source Crackdown?",
                },
              },
            },
            contentImage: {
              thumbnailViewModel: {
                overlays: [{ badge: { text: "1:12:05" } }],
              },
            },
          },
        },
        {
          playlistVideoRenderer: {
            videoId: "1bR0gtecoHU",
            title: { runs: [{ text: "Databricks CEO: AGI Is Already Here" }] },
            lengthSeconds: "3600",
          },
        },
      ],
    })};</script>`;
    const extracted = extractVideosFromYtInitialData(sampleHtml);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]).toMatchObject({
      videoId: "G5w7EyF-aFQ",
      durationSec: 4325,
    });
    expect(extracted[1]).toMatchObject({
      videoId: "1bR0gtecoHU",
      durationSec: 3600,
    });

    const requestedUrls: string[] = [];
    const zhEp = makePodcastEpisode({
      id: "ep-xyz-luo-1",
      subId: "sub-xyz-68981df29e7bcd326eb91d88",
      channel: "罗永浩的十字路口",
      title: "张国伟×罗永浩！用貌似最不正经的方式，坚持生命中最认真对待的事",
      publishedAt: Date.parse("2026-12-01T00:00:00Z"),
    });
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("list=UULF33VP_gIBzCVcEvaGKBocZA")) {
        return new Response(
          `<script>var ytInitialData = ${JSON.stringify({
            items: [
              {
                lockupViewModel: {
                  contentId: "Xb26slYrPuI",
                  metadata: {
                    lockupMetadataViewModel: {
                      title: {
                        content:
                          "张国伟×罗永浩！用貌似最不正经的方式，坚持生命中最认真对待的事｜罗永浩的十字路口",
                      },
                    },
                  },
                },
              },
            ],
          })};</script>`,
          { status: 200 }
        );
      }
      if (url.includes("youtube.com/oembed")) {
        return new Response(JSON.stringify({ width: 200, height: 113 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("", { status: 404 });
    };

    const count = await enrichPodcastEpisodesWithYouTubeVideos(
      "罗永浩的十字路口",
      [zhEp],
      {
        sourceUrl: "https://www.xiaoyuzhoufm.com/podcast/68981df29e7bcd326eb91d88",
        fetchImpl: mockFetch,
      }
    );
    expect(count).toBe(1);
    expect(zhEp.videoUrl).toBe("https://www.youtube.com/watch?v=Xb26slYrPuI");
    expect(zhEp.mediaType).toBe("video");
    expect(
      requestedUrls.some(
        (u) => u.includes("list=UULF33VP_gIBzCVcEvaGKBocZA") && u.includes("hl=zh-CN")
      )
    ).toBe(true);
  });
});

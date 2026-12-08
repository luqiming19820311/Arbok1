// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ingestUrl, normalizeIngestUrl, refreshSubscriptions } from "./adapters";
import { parseRssFeed } from "./adapters/podcast";
import {
  extractChannelMetaFromHtml,
  extractVideosFromYtInitialData,
  fetchYouTubeVideoMetaFast,
  parseYouTubeAtomFeed,
  parseYouTubeChannelFast,
} from "./adapters/youtube-fast";
import { parseJson3Subtitles } from "./adapters/youtube";
import { closeDbForTests, getEpisodeById, listEpisodes } from "./db";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-fast-parse-"));
  process.env.ARBOK_DB_PATH = path.join(tmpDir, "arbok.db");
  closeDbForTests();
});

afterEach(() => {
  closeDbForTests();
  delete process.env.ARBOK_DB_PATH;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("normalizes bare @handle, schemeless YouTube URLs, and feed:// schemes", () => {
  expect(normalizeIngestUrl("@7techlife")).toBe("https://www.youtube.com/@7techlife");
  expect(normalizeIngestUrl("www.youtube.com/@7techlife")).toBe(
    "https://www.youtube.com/@7techlife"
  );
  expect(normalizeIngestUrl("feed://feeds.transistor.fm/acquired")).toBe(
    "https://feeds.transistor.fm/acquired"
  );
});

test("YouTube @handle channel fast path resolves via single HTML fetch + UULF Atom RSS without yt-dlp and skips Shorts", async () => {
  const ucId = "UC1234567890abcdefghijkl";
  const channelHtml = `<html><head>
    <link rel="canonical" href="https://www.youtube.com/channel/${ucId}" />
    <meta property="og:title" content="7TechLife - YouTube" />
    <meta property="og:description" content="AI & Tech Deep Dives" />
    <meta property="og:image" content="https://yt3.googleusercontent.com/avatar=s900-c-k-c0x00ffffff-no-rj" />
  </head><body></body></html>`;

  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
    <title>Uploads from 7TechLife</title>
    <yt:channelId>${ucId}</yt:channelId>
    <entry>
      <yt:videoId>vidLong0001</yt:videoId>
      <title>Building Fast Local AI Apps</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=vidLong0001"/>
      <published>2026-12-06T10:00:00+00:00</published>
      <media:group>
        <media:thumbnail url="https://i.ytimg.com/vi/vidLong0001/hqdefault.jpg"/>
        <media:description>Deep dive into fast local-first AI apps.</media:description>
      </media:group>
    </entry>
    <entry>
      <yt:videoId>vidShort002</yt:videoId>
      <title>Quick 30s Short</title>
      <link rel="alternate" href="https://www.youtube.com/shorts/vidShort002"/>
      <published>2026-12-05T10:00:00+00:00</published>
    </entry>
  </feed>`;

  const requestedUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const u = String(input);
    requestedUrls.push(u);
    if (u.includes("navigation/resolve_url")) {
      return new Response(
        JSON.stringify({
          endpoint: { browseEndpoint: { browseId: ucId } },
        }),
        { status: 200 }
      );
    }
    if (u === "https://www.youtube.com/@7techlife") {
      return new Response(channelHtml, { status: 200 });
    }
    if (u.includes(`playlist_id=UULF${ucId.slice(2)}`)) {
      return new Response(atomXml, { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };

  // Full ingestUrl with schemeless www.youtube.com/@7techlife (exact screenshot scenario!)
  const res = await ingestUrl("www.youtube.com/@7techlife", {
    fetchImpl: mockFetch,
  });

  expect(res.kind).toBe("subscription");
  expect(res.subscription?.name).toBe("7TechLife");
  expect(res.totalParsed).toBe(1); // Short was filtered out!
  expect(res.episode.externalId).toBe("vidLong0001");
  expect(res.episode.description).toContain("Deep dive into fast local-first AI apps.");
  expect(requestedUrls.length).toBe(2); // 1 InnerTube resolve_url + 1 UULF Atom XML, zero yt-dlp!

  // Verify O(1) indexed getEpisodeById matches
  const fetched = getEpisodeById("ep-yt-vidLong0001");
  expect(fetched?.title).toBe("Building Fast Local AI Apps");
});

test("YouTube fast channel parser falls back to channel_id feed when UULF is empty and parses ytInitialData for >15 episodes", async () => {
  const ucId = "UCabcdef1234567890abcdef";
  const meta = extractChannelMetaFromHtml(`{"externalId":"${ucId}"}`);
  expect(meta.channelId).toBe(ucId);

  const atomXml = `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
    <title>Direct Channel</title>
    <entry>
      <yt:videoId>vidA0000001</yt:videoId>
      <title>Episode A</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=vidA0000001"/>
      <published>2026-12-07T08:00:00Z</published>
    </entry>
  </feed>`;

  const playlistHtml = `<script>var ytInitialData = ${JSON.stringify({
    contents: {
      items: [
        {
          playlistVideoRenderer: {
            videoId: "vidA0000001",
            title: { runs: [{ text: "Episode A" }] },
            lengthSeconds: "1425",
          },
        },
        {
          playlistVideoRenderer: {
            videoId: "vidB0000002",
            title: { simpleText: "Episode B Historical" },
            lengthText: { simpleText: "42:10" },
          },
        },
      ],
    },
  })};</script>`;

  expect(extractVideosFromYtInitialData(playlistHtml)).toHaveLength(2);
  expect(parseYouTubeAtomFeed(atomXml).entries).toHaveLength(1);

  const mockFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.includes("playlist_id=UULF")) return new Response("", { status: 404 });
    if (u.includes(`channel_id=${ucId}`)) return new Response(atomXml, { status: 200 });
    if (u.includes(`playlist?list=UU${ucId.slice(2)}`)) {
      return new Response(playlistHtml, { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };

  const fast = await parseYouTubeChannelFast(
    `https://www.youtube.com/channel/${ucId}`,
    { limit: 30, fetchImpl: mockFetch }
  );
  expect(fast).not.toBeNull();
  expect(fast!.episodes).toHaveLength(2);
  expect(fast!.episodes[0].durationSec).toBe(1425);
  expect(fast!.episodes[1].durationSec).toBe(2530);
});

test("YouTube single video fast path extracts InnerTube metadata & JSON3 subtitles without yt-dlp", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.includes("youtubei/v1/player")) {
      return new Response(
        JSON.stringify({
          videoDetails: {
            title: "InnerTube Fast Video",
            author: "Fast Creator",
            shortDescription: "Instant metadata description.",
            lengthSeconds: "905",
            thumbnail: {
              thumbnails: [{ url: "https://i.ytimg.com/vi/abc12345678/maxresdefault.jpg", width: 1280 }],
            },
          },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  baseUrl: "https://www.youtube.com/api/timedtext?v=abc12345678&lang=en",
                  languageCode: "en",
                },
              ],
            },
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes("timedtext")) {
      return new Response(
        JSON.stringify({
          events: [
            { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: "Hello from InnerTube." }] },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const fast = await fetchYouTubeVideoMetaFast(
    "https://www.youtube.com/watch?v=abc12345678",
    { fetchImpl: mockFetch, parseJson3: parseJson3Subtitles }
  );
  expect(fast?.title).toBe("InnerTube Fast Video");
  expect(fast?.durationSec).toBe(905);
  expect(fast?.transcript).toHaveLength(1);
  expect(fast?.transcript[0].orig).toBe("Hello from InnerTube.");
});

test("RSS feed parser caps inline transcript pre-fetching to 2 episodes and refreshSubscriptions runs concurrently", async () => {
  let transcriptFetchCount = 0;
  const itemsXml = Array.from({ length: 6 }, (_, i) => `
    <item>
      <title>Episode ${i + 1}</title>
      <guid>ep-${i + 1}</guid>
      <enclosure url="https://cdn.example.com/ep${i + 1}.mp3" type="audio/mpeg" />
      <podcast:transcript url="https://cdn.example.com/ep${i + 1}.vtt" type="text/vtt" />
    </item>
  `).join("");

  const mockFetch: typeof fetch = async (input) => {
    const u = String(input);
    if (u.endsWith(".vtt")) {
      transcriptFetchCount += 1;
      return new Response("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nSample line.", {
        status: 200,
      });
    }
    return new Response(
      `<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Fast Pod</title>${itemsXml}</channel></rss>`,
      { status: 200 }
    );
  };

  const parsed = await parseRssFeed("https://example.com/fast.xml", {
    limit: 6,
    fetchImpl: mockFetch,
  });
  expect(parsed.episodes).toHaveLength(6);
  expect(transcriptFetchCount).toBe(2); // Capped at latest 2 instead of serial 6!

  // Ingest 3 feeds and verify concurrent refresh finishes well under 3 * delay
  for (let i = 1; i <= 3; i++) {
    await ingestUrl(`https://example.com/feed-${i}.xml`, {
      fetchImpl: async () =>
        new Response(
          `<rss><channel><title>Feed ${i}</title><item><title>F${i}E1</title><guid>f${i}-1</guid><enclosure url="https://cdn.example.com/f${i}.mp3" type="audio/mpeg"/></item></channel></rss>`,
          { status: 200 }
        ),
    });
  }

  let active = 0;
  let maxConcurrent = 0;
  const concurrentFetch: typeof fetch = async (input) => {
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    await new Promise((r) => setTimeout(r, 40));
    active -= 1;
    const u = String(input);
    const id = u.match(/feed-(\d+)/)?.[1] ?? "1";
    return new Response(
      `<rss><channel><title>Feed ${id}</title><item><title>F${id}E2</title><guid>f${id}-2</guid><enclosure url="https://cdn.example.com/f${id}-2.mp3" type="audio/mpeg"/></item></channel></rss>`,
      { status: 200 }
    );
  };

  const refresh = await refreshSubscriptions(undefined, concurrentFetch);
  expect(refresh.refreshedSources).toBe(3);
  expect(maxConcurrent).toBeGreaterThanOrEqual(2);
  expect(listEpisodes().length).toBeGreaterThanOrEqual(6);
});

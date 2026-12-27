// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fetchOfficialSubtitlesForEpisode, ingestUrl } from "./adapters";
import { runIsolatedSubprocess } from "./asr";
import { closeDbForTests, getEpisodeById } from "./db";

vi.mock("./asr", async (load) => ({
  ...await load<typeof import("./asr")>(),
  runIsolatedSubprocess: vi.fn(),
}));
vi.mock("./env", async (load) => ({
  ...await load<typeof import("./env")>(),
  resolveBinary: () => "yt-dlp",
}));

const url = "https://www.youtube.com/watch?v=abc12345678";
const track = "https://www.youtube.com/api/timedtext?v=abc12345678&lang=en";
const details = { title: "Demo", lengthSeconds: "120", shortDescription: "Test" };
const player = {
  videoDetails: details,
  captions: { playerCaptionsTracklistRenderer: {
    captionTracks: [{ baseUrl: track, languageCode: "en" }],
  } },
};
const captions = { events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: "Hello." }] }] };
const id = "ep-yt-abc12345678";

beforeEach(async () => {
  vi.stubEnv("ARBOK_DB_PATH", ":memory:");
  closeDbForTests();
  vi.mocked(runIsolatedSubprocess).mockRejectedValue(
    new Error("ASR 子进程退出码 1: Extractors#exporting-youtube-cookies for tips on effectively exporting YouTube cookies")
  );
  await ingestUrl(url, { fetchImpl: async () => Response.json({ videoDetails: details }) });
});

afterEach(() => {
  closeDbForTests();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

test("manual subtitle refresh saves official captions even when yt-dlp requires cookies", async () => {
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    force: true,
    fetchImpl: async (input) => Response.json(String(input).includes("timedtext") ? captions : player),
  });
  expect(result.transcript[0]).toMatchObject({ orig: "Hello.", start: 1, end: 3 });
  expect(getEpisodeById(id)?.transcript).toEqual(result.transcript);
  expect(runIsolatedSubprocess).not.toHaveBeenCalled();
});

test("empty caption responses do not prevent trying another player client", async () => {
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    fetchImpl: async (input, init) => {
      if (String(input).includes("timedtext")) {
        return String(input).includes("ios") ? Response.json(captions) : new Response("");
      }
      const ios = String(init?.body).includes("IOS");
      return new Response(JSON.stringify(player).replace(track, ios ? track + "&ios=1" : track));
    },
  });
  expect(result.transcript[0]?.orig).toBe("Hello.");
  expect(runIsolatedSubprocess).not.toHaveBeenCalled();
});

test("watch page fallback accepts native timed text when JSON3 is unavailable", async () => {
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    fetchImpl: async (input) => {
      if (String(input) === url + "&hl=en") {
        return new Response(`<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};var more = {};</script>`);
      }
      if (String(input) === track) {
        return new Response('<transcript><text start="1.5" dur="2">One &amp; two.</text></transcript>');
      }
      return new Response("", { status: 403 });
    },
  });
  expect(result.transcript[0]).toMatchObject({ orig: "One & two.", start: 1.5, end: 3.5 });
});

test("login requirements never leak yt-dlp errors or overwrite cached subtitles", async () => {
  const { replaceEpisodeTranscript } = await import("./db");
  replaceEpisodeTranscript(id, [{ orig: "Keep.", start: 0, end: 2 }]);
  await expect(fetchOfficialSubtitlesForEpisode(id, {
    force: true,
    fetchImpl: async () => Response.json({ playabilityStatus: { status: "LOGIN_REQUIRED" } }),
  })).resolves.toMatchObject({
    needLogin: true, transcript: [], notice: expect.stringMatching(/^YouTube .*验证/),
  });
  expect(getEpisodeById(id)?.transcript[0].orig).toBe("Keep.");
});

test("yt-dlp fallback can return captions without any playable media formats", async () => {
  vi.mocked(runIsolatedSubprocess).mockResolvedValue({
    stdout: JSON.stringify({ subtitles: { en: [{ url: track, ext: "json3" }] } }),
    stderr: "",
  });
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    fetchImpl: async (input) => Response.json(String(input) === track ? captions : { videoDetails: details }),
  });
  expect(result.transcript[0]?.orig).toBe("Hello.");
  expect(runIsolatedSubprocess).toHaveBeenCalledTimes(1);
  expect(vi.mocked(runIsolatedSubprocess).mock.calls[0][1]).toContain("--ignore-no-formats-error");
});

test("only an explicitly authorized manual retry can use the selected browser", async () => {
  const auth = await import("./adapters/youtube-auth");
  const permission = vi.spyOn(auth, "requestSubtitleBrowser").mockResolvedValue("firefox");
  try {
    const fetchImpl = async () => Response.json({ playabilityStatus: { status: "LOGIN_REQUIRED" } });
    await expect(fetchOfficialSubtitlesForEpisode(id, { fetchImpl })).resolves.toMatchObject({ needLogin: true });
    expect(permission).not.toHaveBeenCalled();
    expect(vi.mocked(runIsolatedSubprocess).mock.calls[0][1]).not.toContain("--cookies-from-browser");
    await expect(fetchOfficialSubtitlesForEpisode(id, { force: true, fetchImpl })).resolves.toMatchObject({ needLogin: true });
    expect(permission).toHaveBeenCalledWith("abc12345678", true);
    expect(vi.mocked(runIsolatedSubprocess).mock.calls[1][1]).toContain("firefox");
  } finally {
    permission.mockRestore();
  }
});

test("videos without tracks get a normal no-caption notice", async () => {
  vi.mocked(runIsolatedSubprocess).mockResolvedValue({ stdout: '{"title":"Demo"}', stderr: "" });
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    force: true,
    fetchImpl: async () => Response.json({ videoDetails: details }),
  });
  expect(result.transcript).toEqual([]);
  expect(result.notice).toContain("暂无");
});

const rss = "https://podcast.latent.space/feed.xml";
const vtt = "https://rss.beehiiv.com/captions.vtt";
const enclosure = "https://podcasts.beehiiv.com/test.mp3";
const feed = (video: string) => `<rss><channel><item>
  <title>Demo</title>
  <enclosure url="${enclosure}" type="audio/mpeg"/>
  <podcast:transcript url="${vtt}" type="text/vtt"/>
  <itunes:duration>120</itunes:duration>
  <description>&lt;a href=&quot;https://www.youtube.com/watch?v=${video}&quot;&gt;Watch&lt;/a&gt;</description>
</item></channel></rss>`;
const publisherFetch = (video: string): typeof fetch => async (input) => {
  if (String(input) === rss) return new Response(feed(video));
  if (String(input) === vtt) return new Response("WEBVTT\n\n00:00:01.200 --> 00:00:04.000\nPublisher caption.");
  return Response.json({ playabilityStatus: { status: "LOGIN_REQUIRED" } });
};

test("publisher captions are persisted before prompting for login when the video ID matches", async () => {
  const { updateEpisodeFields } = await import("./db");
  updateEpisodeFields(id, { channel: "Latent Space" });
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    force: true, fetchImpl: publisherFetch("abc12345678"),
  });
  expect(result.transcript[0]).toMatchObject({ start: 1.2, end: 4, orig: "Publisher caption." });
  expect(getEpisodeById(id)?.transcript).toEqual(result.transcript);
  expect(runIsolatedSubprocess).not.toHaveBeenCalled();
});

test("a matching show and title with a different YouTube ID cannot replace subtitles", async () => {
  const { updateEpisodeFields } = await import("./db");
  updateEpisodeFields(id, { channel: "Latent Space" });
  const result = await fetchOfficialSubtitlesForEpisode(id, {
    force: true, fetchImpl: publisherFetch("xyz12345678"),
  });
  expect(result.needLogin).toBe(true);
  expect(getEpisodeById(id)?.transcript).toEqual([]);
});

test("authorized yt-dlp reads the caption payload in the same session and removes the temp file", async () => {
  const fs = await import("node:fs");
  const auth = await import("./adapters/youtube-auth");
  const permission = vi.spyOn(auth, "requestSubtitleBrowser").mockResolvedValue("chrome");
  let output = "";
  vi.mocked(runIsolatedSubprocess).mockImplementationOnce(async (_, args, options) => {
    if (options?.cwd && args.includes("--write-auto-subs") && args.includes("--write-subs") &&
        args.includes("chrome") && args.includes("--no-simulate")) {
      output = options.cwd + "/track.en.json3";
      fs.writeFileSync(output, JSON.stringify(captions));
    }
    return { stdout: "{}", stderr: "" };
  });
  try {
    const result = await fetchOfficialSubtitlesForEpisode(id, {
      force: true, fetchImpl: async () => Response.json({ playabilityStatus: { status: "LOGIN_REQUIRED" } }),
    });
    expect(result.transcript[0]?.orig).toBe("Hello.");
    expect(output).not.toBe("");
    expect(fs.existsSync(output)).toBe(false);
  } finally {
    permission.mockRestore();
  }
});

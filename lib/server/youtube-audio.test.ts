// @vitest-environment node
import { beforeEach, expect, test, vi } from "vitest";
import { downloadYouTubeAudio } from "./adapters/youtube-audio";
import { requestSubtitleBrowser } from "./adapters/youtube-auth";
import { runIsolatedSubprocess } from "./asr";

vi.mock("./asr", () => ({ runIsolatedSubprocess: vi.fn() }));
vi.mock("./adapters/youtube-auth", () => ({ requestSubtitleBrowser: vi.fn() }));
vi.mock("./adapters/youtube-dlp", () => ({
  findYtDlp: () => "yt-dlp",
  buildProxyArgs: () => ["--proxy", "http://localhost:1234"],
  buildJsRuntimeArgs: () => [],
}));

const run = vi.mocked(runIsolatedSubprocess);
const permission = vi.mocked(requestSubtitleBrowser);
const audio = (signal = new AbortController().signal) => downloadYouTubeAudio(
  "abc12345678", "ep-yt-abc12345678", "/tmp/source.%(ext)s", signal
);

beforeEach(() => {
  vi.resetAllMocks();
  run.mockRejectedValue(new Error("ASR 子进程退出码 1: Extractors#exporting-youtube-cookies"));
});

test("the ASR retry uses the effective proxy and the authorized browser for the same video", async () => {
  permission.mockResolvedValue("chrome");
  run.mockRejectedValueOnce(new Error("Sign in to confirm")).mockResolvedValueOnce({ stdout: "", stderr: "" });
  await audio();
  expect(run.mock.calls[0][1]).toContain("http://localhost:1234");
  expect(run.mock.calls[0][1]).not.toContain("--cookies-from-browser");
  expect(permission).toHaveBeenCalledWith("abc12345678", true, true);
  expect(run.mock.calls[1][1]).toEqual(expect.arrayContaining([
    "--cookies-from-browser", "chrome", "https://www.youtube.com/watch?v=abc12345678",
  ]));
});

test("declining the browser prevents another download and hides raw yt-dlp cookie errors", async () => {
  await expect(audio()).rejects.toThrow(/^YouTube .*账号鉴权/);
  expect(run).toHaveBeenCalledTimes(1);
});

test("cancelling while choosing a browser prevents an authenticated download", async () => {
  const controller = new AbortController();
  permission.mockImplementation(async () => {
    controller.abort();
    return "chrome";
  });
  await expect(audio(controller.signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});

test("in-app login uses a private temporary file and clears it even on failure", async () => {
  const fs = await import("node:fs");
  const { withYoutubeSession } = await import("./adapters/youtube-session");
  let file = "";
  await expect(withYoutubeSession({ jar: "fixture" }, async args => {
    expect(args[0]).toBe("--cookies");
    file = args[1];
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    throw new Error("cancelled");
  })).rejects.toThrow("cancelled");
  expect(fs.existsSync(file)).toBe(false);
});

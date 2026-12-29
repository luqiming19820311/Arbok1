// @vitest-environment node
import { expect, test, vi } from "vitest";
import { handleSubtitleRequest } from "./youtube-subtitles.cjs";
import { createYoutubeAccount } from "./youtube-account.cjs";

function setup() {
  const child = { pid: 42, postMessage: vi.fn() };
  const dialog = { showMessageBox: vi.fn(async () => ({ response: 1 })) };
  const execute = vi.fn(async () => ({ stdout: "WL\n" }));
  const account = createYoutubeAccount({ dialog, native: undefined, binary: () => "yt-dlp", proxy: () => "", execute });
  const request = (prompt: boolean, audio = false) => handleSubtitleRequest(child, dialog, {
    type: "youtube-subtitle-auth", id: "test", videoId: "abc12345678", prompt, audio,
  }, account);
  return { account, child, execute, dialog, request };
}

test("login opens the selected browser and only a verified account enables manual requests", async () => {
  const { child, execute, account, request, dialog } = setup();
  await request(false);
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect((await account.action("login")).state).toBe("pending");
  expect(execute).toHaveBeenCalledWith("/usr/bin/open", ["-a", "Google Chrome", "https://www.youtube.com/signin"]);
  expect(await account.browser()).toBeUndefined();
  expect((await account.action("verify")).state).toBe("connected");
  for (const audio of [true, false]) {
    await request(true, audio);
    expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: "chrome" }));
  }
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  await account.action("disconnect");
  await request(false);
  expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
});

test("a blocked, empty or cancelled login never marks the browser as connected", async () => {
  const { account, execute, dialog } = setup();
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
  expect((await account.action("login")).state).toBe("off");
  expect(execute).not.toHaveBeenCalled();
  await account.action("login");
  execute.mockResolvedValueOnce({ stdout: "NA" });
  expect((await account.action("verify")).state).toBe("pending");
  execute.mockRejectedValueOnce(new Error("private browser error"));
  expect((await account.action("verify")).error).not.toContain("private browser error");
  expect(await account.browser()).toBeUndefined();
});

test("a one-off choice requires a prompt and never authorizes the next job", async () => {
  const { request, child, dialog } = setup();
  await request(true, true);
  expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: "chrome" }));
  await request(false);
  expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
  dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
  await request(true);
  expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
});

test("nativeOnly playback auth request never returns verified external browser cookies", async () => {
  const { account, child, dialog } = setup();
  await account.action("login");
  expect((await account.action("verify")).state).toBe("connected");
  expect(await account.browser()).toBe("chrome");
  expect(await account.browser({ nativeOnly: true })).toBeUndefined();

  await handleSubtitleRequest(child, dialog, {
    type: "youtube-subtitle-auth",
    id: "playback-1",
    videoId: "abc12345678",
    prompt: false,
    audio: false,
    nativeOnly: true,
  }, account);
  expect(child.postMessage).toHaveBeenLastCalledWith({
    type: "youtube-subtitle-reply",
    id: "playback-1",
    browser: undefined,
  });
});

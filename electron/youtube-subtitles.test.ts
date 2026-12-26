// @vitest-environment node
import { expect, test, vi } from "vitest";
import { handleSubtitleRequest, youtubeMenu } from "./youtube-subtitles.cjs";

test("native permission is opt-in, scoped to one request and expires", () => {
  vi.useFakeTimers();
  try {
    const child = { postMessage: vi.fn() };
    const dialog = { showMessageBoxSync: vi.fn(() => 1) };
    const menu = youtubeMenu(dialog);
    const request = () => handleSubtitleRequest(child, dialog, {
      type: "youtube-subtitle-auth", id: "test", videoId: "abc12345678",
    });
    request();
    expect(dialog.showMessageBoxSync).not.toHaveBeenCalled();
    menu.submenu[0].click();
    request();
    expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: "chrome" }));
    request();
    expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
    menu.submenu[0].click();
    vi.advanceTimersByTime(121_000);
    request();
    expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
    menu.submenu[0].click();
    dialog.showMessageBoxSync.mockReturnValueOnce(0);
    request();
    expect(child.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ browser: undefined }));
  } finally {
    vi.useRealTimers();
  }
});

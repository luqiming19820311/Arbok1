import { render } from "@testing-library/react";
import { useRef } from "react";
import { expect, test, vi } from "vitest";

const listeners = new Map<string, Array<(ev: string, data: unknown) => void>>();
const loadSourceSpy = vi.fn();
const attachMediaSpy = vi.fn();
const recoverMediaErrorSpy = vi.fn();
const destroySpy = vi.fn();

vi.mock("hls.js", () => {
  class FakeHls {
    static isSupported = () => true;
    static Events = {
      MANIFEST_PARSED: "MANIFEST_PARSED",
      FRAG_LOADED: "FRAG_LOADED",
      LEVEL_SWITCHED: "LEVEL_SWITCHED",
      ERROR: "ERROR",
    };
    static ErrorTypes = {
      MEDIA_ERROR: "mediaError",
      NETWORK_ERROR: "networkError",
    };
    levels: Array<{ height?: number }> = [];
    currentLevel = -1;
    loadLevel = -1;
    on(event: string, fn: (ev: string, data: unknown) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    }
    loadSource(url: string) {
      loadSourceSpy(url);
    }
    attachMedia(el: HTMLVideoElement) {
      attachMediaSpy(el);
    }
    recoverMediaError() {
      recoverMediaErrorSpy();
    }
    destroy() {
      destroySpy();
    }
  }
  return { default: FakeHls };
});

import { useHlsVideo } from "./use-hls-video";

function emit(event: string, data: unknown) {
  for (const fn of listeners.get(event) ?? []) {
    fn(event, data);
  }
}

function Harness({
  hlsUrl,
  fallbackUrl,
  onVideoError,
}: {
  hlsUrl: string;
  fallbackUrl: string;
  onVideoError?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const { isHlsHandledError } = useHlsVideo({
    videoRef,
    hlsUrl,
    fallbackUrl,
    videoQuality: "1080P",
    isPlaying: false,
    enableInTest: true,
  });
  return (
    <video
      ref={videoRef}
      onError={(e) => {
        if (isHlsHandledError(e.nativeEvent)) return;
        onVideoError?.();
      }}
    />
  );
}

test("useHlsVideo does not loop on repeated fatal network errors and falls back to direct MP4 after one reload", () => {
  listeners.clear();
  loadSourceSpy.mockClear();
  attachMediaSpy.mockClear();
  destroySpy.mockClear();

  const { container, unmount } = render(
    <Harness hlsUrl="/api/episodes/ep-1/hls" fallbackUrl="/api/episodes/ep-1/stream?mode=video" />
  );
  const video = container.querySelector("video")!;
  video.load = vi.fn();

  expect(loadSourceSpy).toHaveBeenCalledTimes(1);
  emit("MANIFEST_PARSED", { levels: [{ height: 1080 }] });

  // First fatal network error triggers a single manifest reload.
  emit("ERROR", { fatal: true, type: "networkError" });
  expect(loadSourceSpy).toHaveBeenCalledTimes(2);
  expect(destroySpy).not.toHaveBeenCalled();

  // Even if audio fragments load cleanly, FRAG_LOADED does not reset network retry budget.
  emit("FRAG_LOADED", {});
  emit("ERROR", { fatal: true, type: "networkError" });

  expect(destroySpy).toHaveBeenCalledTimes(1);
  expect(video.getAttribute("src")).toBe("/api/episodes/ep-1/stream?mode=video");
  expect(video.load).toHaveBeenCalledTimes(1);
  unmount();
});

test("native <video> MEDIA_ERR_DECODE recovers twice then falls back to direct MP4 without triggering parent onVideoError until fallback fails", () => {
  listeners.clear();
  loadSourceSpy.mockClear();
  attachMediaSpy.mockClear();
  recoverMediaErrorSpy.mockClear();
  destroySpy.mockClear();

  const onVideoError = vi.fn();
  const { container, unmount } = render(
    <Harness
      hlsUrl="/api/episodes/ep-2/hls"
      fallbackUrl="/api/episodes/ep-2/stream?mode=video"
      onVideoError={onVideoError}
    />
  );
  const video = container.querySelector("video")!;
  video.load = vi.fn();
  Object.defineProperty(video, "error", { value: { code: 3 }, configurable: true });

  // First two native decode errors invoke HLS recoverMediaError and suppress onVideoError.
  video.dispatchEvent(new Event("error"));
  video.dispatchEvent(new Event("error"));
  expect(recoverMediaErrorSpy).toHaveBeenCalledTimes(2);
  expect(destroySpy).not.toHaveBeenCalled();
  expect(onVideoError).not.toHaveBeenCalled();

  // Third native decode error switches to direct MP4 fallback while still suppressing onVideoError.
  video.dispatchEvent(new Event("error"));
  expect(destroySpy).toHaveBeenCalledTimes(1);
  expect(video.getAttribute("src")).toBe("/api/episodes/ep-2/stream?mode=video");
  expect(video.load).toHaveBeenCalledTimes(1);
  expect(onVideoError).not.toHaveBeenCalled();

  // Subsequent error on direct MP4 itself reaches parent onVideoError normally.
  video.dispatchEvent(new Event("error"));
  expect(onVideoError).toHaveBeenCalledTimes(1);
  unmount();
});

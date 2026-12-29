import { render } from "@testing-library/react";
import { createRef } from "react";
import { expect, test, vi } from "vitest";
import {
  YouTubeHdPlayer,
  type YouTubeHdPlayerHandle,
  buildYouTubeEmbedSrc,
  extractYouTubeVideoId,
  mapUiQualityToYouTubeCode,
  mapYouTubeCodeToUiQuality,
} from "./youtube-hd-player";

test("buildYouTubeEmbedSrc builds direct embed URL with enablejsapi and matching origin", () => {
  const url = new URL(
    buildYouTubeEmbedSrc("https://www.youtube.com", "vyxYLmHUIj0", {
      autoplay: true,
      startSec: 42.8,
      origin: "http://127.0.0.1:54321",
      widgetId: 3,
    })
  );
  expect(url.origin).toBe("https://www.youtube.com");
  expect(url.pathname).toBe("/embed/vyxYLmHUIj0");
  expect(url.searchParams.get("enablejsapi")).toBe("1");
  expect(url.searchParams.get("autoplay")).toBe("1");
  expect(url.searchParams.get("start")).toBe("42");
  expect(url.searchParams.get("origin")).toBe("http://127.0.0.1:54321");
  expect(url.searchParams.get("widgetid")).toBe("3");
  expect(url.searchParams.get("cc_load_policy")).toBe("0");
});

test("YouTube video ID and quality mapping helpers handle 1080P/4K", () => {
  expect(extractYouTubeVideoId(undefined, "https://www.youtube.com/watch?v=2AP6Cdi0Csk")).toBe("2AP6Cdi0Csk");
  expect(mapUiQualityToYouTubeCode("1080P")).toBe("hd1080");
  expect(mapUiQualityToYouTubeCode("4K")).toBe("hd2160");
  expect(mapYouTubeCodeToUiQuality("hd1080")).toBe("1080P");
  expect(mapYouTubeCodeToUiQuality("hd2160")).toBe("4K");
});

test("pre-ready pause and seekTo commands are preserved and applied on initialDelivery without reporting stale time", () => {
  const ref = createRef<YouTubeHdPlayerHandle>();
  const onTimeUpdate = vi.fn();
  const onPlayingChange = vi.fn();
  const onDurationReady = vi.fn();
  const onActualQualityChange = vi.fn();
  const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];

  const { container, unmount } = render(
    <YouTubeHdPlayer
      ref={ref}
      videoId="vyxYLmHUIj0"
      initialTimeSec={20}
      isPlaying={true}
      playbackRate={1.25}
      volume={0.8}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={onDurationReady}
      onPlayingChange={onPlayingChange}
      onBufferingChange={vi.fn()}
      onActualQualityChange={onActualQualityChange}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  const fakeWindow = {
    postMessage: vi.fn((raw: string, targetOrigin: string) => {
      posted.push({ payload: JSON.parse(raw), targetOrigin });
    }),
  };
  Object.defineProperty(iframe!, "contentWindow", { value: fakeWindow, configurable: true });

  // Issue pause() and seekTo(90) BEFORE handshake finishes.
  ref.current?.pause();
  ref.current?.seekTo(90);

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({
        event: "initialDelivery",
        info: {
          currentTime: 20,
          duration: 110,
          playerState: 1,
          playbackQuality: "hd1080",
          availableQualityLevels: ["hd1080", "hd720"],
        },
      }),
    })
  );

  const funcs = posted.map((p) => p.payload.func);
  expect(funcs).toContain("seekTo");
  expect(funcs).toContain("pauseVideo");
  expect(funcs).not.toContain("playVideo");
  expect(posted.find((p) => p.payload.func === "seekTo")?.payload.args).toEqual([90, true]);
  expect(onTimeUpdate).not.toHaveBeenCalledWith(20);
  expect(onActualQualityChange).toHaveBeenCalledWith("1080P", "1080P");
  unmount();
});

test("unrelated re-renders preserve pre-ready imperative controls, onStateChange enforces pause intent, and getCurrentTime holds pending seek target", () => {
  const ref = createRef<YouTubeHdPlayerHandle>();
  const onTimeUpdate = vi.fn();
  const onPlayingChange = vi.fn();
  const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];

  const { container, rerender, unmount } = render(
    <YouTubeHdPlayer
      ref={ref}
      videoId="vyxYLmHUIj0"
      initialTimeSec={20}
      isPlaying={true}
      playbackRate={1.25}
      volume={0.8}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={vi.fn()}
      onPlayingChange={onPlayingChange}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  const fakeWindow = {
    postMessage: vi.fn((raw: string, targetOrigin: string) => {
      posted.push({ payload: JSON.parse(raw), targetOrigin });
    }),
  };
  Object.defineProperty(iframe!, "contentWindow", { value: fakeWindow, configurable: true });

  // Issue imperative commands before iframe finishes handshaking.
  ref.current?.pause();
  ref.current?.setVolume(0.3);
  ref.current?.setPlaybackRate(1.5);
  ref.current?.setQuality("720P");
  ref.current?.seekTo(90);

  // Trigger an unrelated parent re-render with unchanged control props.
  rerender(
    <YouTubeHdPlayer
      ref={ref}
      videoId="vyxYLmHUIj0"
      initialTimeSec={20}
      isPlaying={true}
      playbackRate={1.25}
      volume={0.8}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={() => {}}
      onPlayingChange={onPlayingChange}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({
        event: "initialDelivery",
        info: {
          currentTime: 20,
          duration: 180,
          playerState: 1,
          playbackQuality: "hd720",
          availableQualityLevels: ["hd1080", "hd720"],
        },
      }),
    })
  );

  expect(posted.find((p) => p.payload.func === "setVolume")?.payload.args).toEqual([30]);
  expect(posted.find((p) => p.payload.func === "setPlaybackRate")?.payload.args).toEqual([1.5]);
  expect(posted.find((p) => p.payload.func === "setPlaybackQuality")?.payload.args).toEqual(["hd720"]);
  expect(posted.find((p) => p.payload.func === "seekTo")?.payload.args).toEqual([90, true]);
  expect(posted.some((p) => p.payload.func === "playVideo")).toBe(false);
  expect(ref.current?.getCurrentTime()).toBe(90);
  expect(onTimeUpdate).not.toHaveBeenCalledWith(20);
  expect(onPlayingChange).not.toHaveBeenCalledWith(true);

  const pauseCountBefore = posted.filter((p) => p.payload.func === "pauseVideo").length;
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({ event: "onStateChange", info: 1 }),
    })
  );
  expect(posted.filter((p) => p.payload.func === "pauseVideo").length).toBe(pauseCountBefore + 1);
  expect(onPlayingChange).not.toHaveBeenCalledWith(true);

  // Once seek settles near 90s, time updates resume normally.
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({ event: "infoDelivery", info: { currentTime: 91 } }),
    })
  );
  expect(onTimeUpdate).toHaveBeenCalledWith(91);
  expect(ref.current?.getCurrentTime()).toBe(91);
  unmount();
});

test("playing initialDelivery does not clear pending seek early before iframe settles at target", () => {
  const ref = createRef<YouTubeHdPlayerHandle>();
  const onTimeUpdate = vi.fn();
  const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];

  const { container, unmount } = render(
    <YouTubeHdPlayer
      ref={ref}
      videoId="vyxYLmHUIj0"
      initialTimeSec={20}
      isPlaying={true}
      playbackRate={1}
      volume={1}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={vi.fn()}
      onPlayingChange={vi.fn()}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  const fakeWindow = {
    postMessage: vi.fn((raw: string, targetOrigin: string) => {
      posted.push({ payload: JSON.parse(raw), targetOrigin });
    }),
  };
  Object.defineProperty(iframe!, "contentWindow", { value: fakeWindow, configurable: true });

  ref.current?.seekTo(90);

  // initialDelivery arrives while playing at stale 20s.
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({
        event: "initialDelivery",
        info: {
          currentTime: 20,
          duration: 180,
          playerState: 1,
          playbackQuality: "hd1080",
          availableQualityLevels: ["hd1080", "hd720"],
        },
      }),
    })
  );

  // Subsequent stale infoDelivery at 20.25s must STILL be suppressed and not regress getCurrentTime().
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({ event: "infoDelivery", info: { currentTime: 20.25 } }),
    })
  );

  expect(onTimeUpdate).not.toHaveBeenCalled();
  expect(ref.current?.getCurrentTime()).toBe(90);

  // Once iframe reports time near 90s, pending seek settles and updates flow normally.
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({ event: "infoDelivery", info: { currentTime: 90.4 } }),
    })
  );

  expect(onTimeUpdate).toHaveBeenCalledWith(90.4);
  expect(ref.current?.getCurrentTime()).toBe(90.4);
  unmount();
});

test("initialDelivery with stale playerState 2 does not revoke freshly issued playVideo", () => {
  const ref = createRef<YouTubeHdPlayerHandle>();
  const onPlayingChange = vi.fn();
  const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];

  const { container, unmount } = render(
    <YouTubeHdPlayer
      ref={ref}
      videoId="vyxYLmHUIj0"
      initialTimeSec={0}
      isPlaying={true}
      playbackRate={1}
      volume={1}
      preferredQuality="1080P"
      onTimeUpdate={vi.fn()}
      onDurationReady={vi.fn()}
      onPlayingChange={onPlayingChange}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  const iframe = container.querySelector("iframe");
  expect(iframe).toBeTruthy();
  const fakeWindow = {
    postMessage: vi.fn((raw: string, targetOrigin: string) => {
      posted.push({ payload: JSON.parse(raw), targetOrigin });
    }),
  };
  Object.defineProperty(iframe!, "contentWindow", { value: fakeWindow, configurable: true });

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindow as unknown as Window,
      data: JSON.stringify({
        event: "initialDelivery",
        info: {
          currentTime: 0,
          duration: 180,
          playerState: 2,
          playbackQuality: "hd1080",
        },
      }),
    })
  );

  expect(posted.some((p) => p.payload.func === "playVideo")).toBe(true);
  expect(onPlayingChange).not.toHaveBeenCalledWith(false);
  unmount();
});

test("switching videoId clears pendingSeekRef so episode A seek does not leak into episode B", () => {
  const ref = createRef<YouTubeHdPlayerHandle>();
  const onTimeUpdate = vi.fn();
  const postedB: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];

  const { container, rerender, unmount } = render(
    <YouTubeHdPlayer
      ref={ref}
      videoId="videoAAAAAAA"
      initialTimeSec={0}
      isPlaying={true}
      playbackRate={1}
      volume={1}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={vi.fn()}
      onPlayingChange={vi.fn()}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  // Seek episode A to 90s before iframe A is ready.
  ref.current?.seekTo(90);

  // Switch to episode B whose saved position is 12s.
  rerender(
    <YouTubeHdPlayer
      ref={ref}
      videoId="videoBBBBBBB"
      initialTimeSec={12}
      isPlaying={true}
      playbackRate={1}
      volume={1}
      preferredQuality="1080P"
      onTimeUpdate={onTimeUpdate}
      onDurationReady={vi.fn()}
      onPlayingChange={vi.fn()}
      onBufferingChange={vi.fn()}
      onActualQualityChange={vi.fn()}
      onEnded={vi.fn()}
      onEmbedUnavailable={vi.fn()}
      enableInTest={true}
    />
  );

  const iframeB = container.querySelector("iframe");
  expect(iframeB).toBeTruthy();
  expect(new URL(iframeB!.src).searchParams.get("start")).toBe("12");

  const fakeWindowB = {
    postMessage: vi.fn((raw: string, targetOrigin: string) => {
      postedB.push({ payload: JSON.parse(raw), targetOrigin });
    }),
  };
  Object.defineProperty(iframeB!, "contentWindow", { value: fakeWindowB, configurable: true });

  window.dispatchEvent(
    new MessageEvent("message", {
      origin: "https://www.youtube.com",
      source: fakeWindowB as unknown as Window,
      data: JSON.stringify({
        event: "initialDelivery",
        info: {
          currentTime: 12,
          duration: 300,
          playerState: 1,
          playbackQuality: "hd1080",
        },
      }),
    })
  );

  expect(postedB.some((p) => p.payload.func === "seekTo")).toBe(false);
  expect(ref.current?.getCurrentTime()).toBe(12);
  expect(onTimeUpdate).toHaveBeenCalledWith(12);
  expect(onTimeUpdate).not.toHaveBeenCalledWith(90);
  unmount();
});

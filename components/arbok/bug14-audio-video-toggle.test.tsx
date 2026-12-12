// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@/lib/arbok/providers";
import { ArbokApp } from "./arbok-app";
import type { Episode } from "./types";

const CROSSING_VIDEO_PODCAST: Episode = {
  id: "ep-xyz-crossing-video",
  subId: "sub-xyz-60502e253c92d4f62c2a9577",
  externalId: "xyz-ep-crossing-4",
  platform: "xiaoyuzhou",
  channel: "十字路口Crossing",
  title: "【年终复盘④】对话卡兹克：伟大的乐趣、惊魂的三天、特别的十个瞬间",
  date: "8 天前",
  durationSec: 3801,
  positionSec: 120,
  mediaType: "video",
  language: "zh",
  hasOfficialSub: false,
  isBilingual: false,
  hasAiGuide: false,
  isOffline: false,
  gradient: "linear-gradient(135deg, #0369a1, #0c4a6e)",
  coverLabel: "十字路口",
  pageUrl: "https://www.xiaoyuzhoufm.com/episode/xyz-ep-crossing-4",
  audioUrl: "https://media.xyzcdn.net/60502e253c92d4f62c2a9577/ep4.m4a",
  videoUrl: "https://www.youtube.com/watch?v=xTpQ7T01eTQ",
  transcript: [
    { id: 1, start: 0, end: 10, orig: "大家好，欢迎来到十字路口。" },
  ],
  guide: null,
  chat: [],
};

const PURE_AUDIO_PODCAST: Episode = {
  ...CROSSING_VIDEO_PODCAST,
  id: "ep-xyz-audio-only",
  title: "纯音频播客示例单集",
  mediaType: "audio",
  videoUrl: undefined,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Bug 14 — Podcast audio/video segmented switch in controls bar", () => {
  it("renders 音频/视频 switcher next to speed selector for podcast episodes with matched videoUrl and switches cleanly", async () => {
    const user = userEvent.setup();
    render(
      <ArbokApp
        initialData={{
          subscriptions: [
            {
              id: "sub-xyz-60502e253c92d4f62c2a9577",
              name: "十字路口Crossing",
              platform: "xiaoyuzhou",
              sourceUrl: "https://www.xiaoyuzhoufm.com/podcast/60502e253c92d4f62c2a9577",
              gradient: "linear-gradient(135deg, #0369a1, #0c4a6e)",
              shortLabel: "十字",
            },
          ],
          episodes: [CROSSING_VIDEO_PODCAST],
          notes: [],
          settings: DEFAULT_APP_SETTINGS,
          playQueue: [],
          downloadJobs: [],
        }}
      />
    );

    await user.click(screen.getByRole("button", { name: /继续播放|开始播放/ }));

    const controlsBar = screen.getByTestId("player-controls-bar");
    const modeGroup = within(controlsBar).getByRole("radiogroup", {
      name: "播放模式",
    });
    const audioRadio = within(modeGroup).getByRole("radio", { name: "音频" });
    const videoRadio = within(modeGroup).getByRole("radio", { name: "视频" });

    // Video mode is active by default and persistent video stage is mounted
    expect(videoRadio.getAttribute("aria-checked")).toBe("true");
    expect(audioRadio.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("video-stage")).toBeTruthy();

    // Switch to Audio mode
    await user.click(audioRadio);
    expect(audioRadio.getAttribute("aria-checked")).toBe("true");
    expect(videoRadio.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("video-stage")).toBeNull();

    // Switch back to Video mode
    await user.click(videoRadio);
    expect(videoRadio.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("video-stage")).toBeTruthy();
  });

  it("shows 纯音频播客流 label when a podcast episode has no matched video source", async () => {
    const user = userEvent.setup();
    render(
      <ArbokApp
        initialData={{
          subscriptions: [],
          episodes: [PURE_AUDIO_PODCAST],
          notes: [],
          settings: DEFAULT_APP_SETTINGS,
          playQueue: [],
          downloadJobs: [],
        }}
      />
    );

    await user.click(screen.getByRole("button", { name: /继续播放|开始播放/ }));

    const controlsBar = screen.getByTestId("player-controls-bar");
    expect(within(controlsBar).queryByRole("radiogroup", { name: "播放模式" })).toBeNull();
    expect(within(controlsBar).getByText("纯音频播客流")).toBeTruthy();
    expect(within(controlsBar).getByRole("button", { name: "匹配配套视频" })).toBeTruthy();
  });
});

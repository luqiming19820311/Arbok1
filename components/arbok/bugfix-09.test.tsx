import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { ArbokApp } from "./arbok-app";
import type { Episode, Subscription } from "./types";

const REAL_SUB: Subscription = {
  id: "sub-real-1",
  name: "时代指北Finding North",
  platform: "xiaoyuzhou",
  gradient: "linear-gradient(135deg, #1e293b, #334155)",
  shortLabel: "时代指北",
};

const REAL_EPISODE: Episode = {
  id: "ep-real-1",
  subId: "sub-real-1",
  platform: "xiaoyuzhou",
  channel: "美妆内行人",
  title: "刚毕业零经验如何进入美妆行业？国际巨头面试流程揭秘+行业纯干货分享 Vol.017",
  date: "今天",
  durationSec: 5200,
  positionSec: 666,
  mediaType: "audio",
  language: "zh",
  hasOfficialSub: true,
  isBilingual: false,
  hasAiGuide: false,
  isOffline: false,
  gradient: "linear-gradient(135deg, #7f1d1d, #b91c1c)",
  coverLabel: "美妆内行人",
  pageUrl: "https://www.xiaoyuzhoufm.com/episode/real-017",
  audioUrl: "https://media.example.com/real-017.mp3",
  guide: null,
  transcript: [
    {
      id: 1,
      start: 0,
      end: 10,
      orig: "欢迎来到美妆内行人。",
      zh: "欢迎来到美妆内行人。",
    },
  ],
  chat: [],
};

describe("09-Arbok bug regressions", () => {
  test("Bug 1: renders server initialData immediately on startup without flashing mock subscriptions or episodes", () => {
    render(
      <ArbokApp
        initialData={{
          subscriptions: [REAL_SUB],
          episodes: [REAL_EPISODE],
          notes: [],
          playQueue: [],
          downloadJobs: [],
        }}
      />
    );

    // Real subscription and episode must appear on the very first synchronous render
    expect(
      screen.getAllByText("时代指北Finding North").length
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(/刚毕业零经验如何进入美妆行业/).length
    ).toBeGreaterThanOrEqual(1);

    // Mock placeholder subscriptions and episodes must NOT flash on startup
    expect(screen.queryByText("Andrej Karpathy")).toBeNull();
    expect(screen.queryByText("影视飓风")).toBeNull();
    expect(
      screen.queryByText(/深度拆解 2026 本地优先 AI 智能体与上下文工程/)
    ).toBeNull();
  });

  test("Bug 1: preserves empty subscriptions from initialData instead of falling back to mock subscriptions", () => {
    render(
      <ArbokApp
        initialData={{
          subscriptions: [],
          episodes: [REAL_EPISODE],
          notes: [],
          playQueue: [],
          downloadJobs: [],
        }}
      />
    );

    expect(screen.queryByText("Andrej Karpathy")).toBeNull();
    expect(screen.queryByText("影视飓风")).toBeNull();
  });

  test("Bug 2: video subtitle overlay uses max-content width capped at 92% so centered subtitles spread wide instead of wrapping at 50%", async () => {
    const user = userEvent.setup();
    render(<ArbokApp />);

    await user.click(screen.getByRole("button", { name: "继续播放" }));
    const overlay = screen.getByTestId("video-subtitle-overlay");

    expect(overlay.className).toContain("w-max");
    expect(overlay.className).toContain("max-w-[92%]");
  });

  test("Bug 3: right workbench header and bottom playback controls stay single-row without wrapping and enforce pixel minSize", async () => {
    const user = userEvent.setup();
    render(<ArbokApp />);

    await user.click(screen.getByRole("button", { name: "继续播放" }));

    // 1. Right workbench header tabs & export button must never wrap vertically
    const workbenchHeader = screen.getByTestId("player-workbench-header");
    expect(workbenchHeader.className).toContain("flex-nowrap");

    for (const tabName of ["字幕", "AI 导读", "AI 问答", "笔记 (1)"]) {
      const tab = screen.getByRole("tab", { name: tabName });
      expect(tab.className).toContain("whitespace-nowrap");
      expect(tab.className).toContain("shrink-0");
    }

    const exportBtn = screen.getByRole("button", { name: "导出 MD" });
    expect(exportBtn.className).toContain("whitespace-nowrap");
    expect(exportBtn.className).toContain("shrink-0");

    // 2. Bottom playback controls bar must stay strictly single-row (no flex-wrap)
    const controlsBar = screen.getByTestId("player-controls-bar");
    expect(controlsBar.className).toContain("flex-nowrap");
    expect(controlsBar.className).not.toContain("flex-wrap");

    for (const child of Array.from(controlsBar.children)) {
      expect(child.className).toContain("shrink-0");
      expect(child.className).not.toContain("flex-wrap");
    }

    // 3. Resizable panels report pixel min-width constraints via data attributes
    const stagePanel = document.getElementById("player-stage");
    const workbenchPanel = document.getElementById("player-workbench");
    expect(stagePanel?.getAttribute("data-min-px")).toBeTruthy();
    expect(workbenchPanel?.getAttribute("data-min-px")).toBeTruthy();
    expect(Number(stagePanel?.getAttribute("data-min-px"))).toBeGreaterThanOrEqual(
      600
    );
    expect(
      Number(workbenchPanel?.getAttribute("data-min-px"))
    ).toBeGreaterThanOrEqual(340);
  });
});

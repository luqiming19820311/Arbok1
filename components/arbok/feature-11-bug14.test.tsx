import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ArbokApp } from "./arbok-app";
import {
  CHANGELOG,
  getRecentHighlights,
  shouldShowWhatsNewOnStartup,
} from "@/lib/arbok/changelog";
import { APP_VERSION } from "@/lib/arbok/version";
import { pickStreamsFromFormats } from "@/lib/server/adapters/youtube";

afterEach(() => {
  cleanup();
});

describe("Feature 11 (Changelog) & Bug 14 (Double Playback / Auto-Dub)", () => {
  test("11-1: Auto-shows WhatsNewCard on startup after upgrade and opens ChangelogModal on 看看变化", () => {
    expect(
      shouldShowWhatsNewOnStartup({
        currentVersion: "0.3.0-beta.12",
        lastSeenVersion: "0.3.0-beta.11",
        hasExistingUserData: false,
      })
    ).toBe(true);
    expect(
      shouldShowWhatsNewOnStartup({
        currentVersion: "0.3.0-beta.12",
        lastSeenVersion: "0.3.0-beta.12",
        hasExistingUserData: true,
      })
    ).toBe(false);
    expect(getRecentHighlights().length).toBeGreaterThan(0);

    render(
      <ArbokApp
        initialData={{
          settings: { lastSeenVersion: "0.3.0-beta.10" },
        }}
      />
    );

    const card = screen.getByTestId("whats-new-card");
    expect(within(card).getByText(`已更新到 V${APP_VERSION}`)).toBeTruthy();

    // Clicking "看看变化" dismisses the floating card and opens the full ChangelogModal
    fireEvent.click(within(card).getByRole("button", { name: "看看变化" }));
    expect(screen.queryByTestId("whats-new-card")).toBeNull();

    const modal = screen.getByTestId("changelog-modal");
    expect(within(modal).getByText("更新日志")).toBeTruthy();
    expect(within(modal).getByText(`v${CHANGELOG[0].version}`)).toBeTruthy();
    expect(within(modal).getByText("当前")).toBeTruthy();

    // Pressing Escape closes the modal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("changelog-modal")).toBeNull();
  });

  test("11-2: Clicking the version number in Settings -> About opens ChangelogModal", () => {
    render(
      <ArbokApp
        initialData={{
          settings: { lastSeenVersion: APP_VERSION },
        }}
      />
    );

    // Already seen this version -> no startup popup
    expect(screen.queryByTestId("whats-new-card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "偏好设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "关于" }));

    const versionBtn = screen.getByTestId("about-version-btn");
    expect(versionBtn.textContent).toBe(`版本 V${APP_VERSION}`);

    fireEvent.click(versionBtn);
    const modal = screen.getByTestId("changelog-modal");
    expect(within(modal).getByText("更新日志")).toBeTruthy();
    expect(within(modal).getByText("在 GitHub 查看全部发布")).toBeTruthy();

    fireEvent.click(within(modal).getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("changelog-modal")).toBeNull();
  });

  test("Bug 14: pickStreamsFromFormats prefers original audio over higher-bitrate auto-dubbed tracks", () => {
    const picked = pickStreamsFromFormats([
      {
        format_id: "251-0",
        format_note: "medium, Russian (dubbed)",
        language: "ru",
        language_preference: -10,
        vcodec: "none",
        acodec: "opus",
        ext: "webm",
        tbr: 160,
        url: "https://example.com/audio-ru-dubbed.webm",
      },
      {
        format_id: "140-1",
        format_note: "medium, English (US) original (default)",
        language: "en",
        language_preference: 10,
        vcodec: "none",
        acodec: "mp4a.40.2",
        ext: "m4a",
        tbr: 128,
        url: "https://example.com/audio-en-orig.m4a",
      },
      {
        format_id: "18-ru",
        format_note: "360p, Russian (dubbed)",
        language: "ru",
        language_preference: -10,
        vcodec: "avc1",
        acodec: "mp4a",
        ext: "mp4",
        height: 720,
        url: "https://example.com/video-ru-dubbed.mp4",
      },
      {
        format_id: "18-en",
        format_note: "360p, English original",
        language: "en",
        language_preference: 10,
        vcodec: "avc1",
        acodec: "mp4a",
        ext: "mp4",
        height: 360,
        url: "https://example.com/video-en-orig.mp4",
      },
    ]);

    expect(picked.audioUrl).toBe("https://example.com/audio-en-orig.m4a");
    expect(picked.videoUrl).toBe("https://example.com/video-en-orig.mp4");
  });
});

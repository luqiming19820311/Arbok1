import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ArbokApp } from "./arbok-app";
import { VideoOverlayControls } from "./video-overlay-controls";
import { DEFAULT_APP_SETTINGS } from "@/lib/arbok/providers";
import { resolveTaskLlmConfig } from "@/lib/server/llm";

afterEach(() => {
  cleanup();
});

describe("Feature 10 & Bug 13", () => {
  test("10-1: AI settings renders Subcast-style 各功能模型分配 with 笔记 and resolveTaskLlmConfig routes per task", () => {
    render(<ArbokApp />);

    fireEvent.click(screen.getByRole("button", { name: "偏好设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "AI 翻译" }));

    const card = screen.getByTestId("llm-model-allocation-card");
    expect(within(card).getByText("各功能模型分配")).toBeTruthy();
    expect(within(card).getByText("全局默认")).toBeTruthy();
    expect(within(card).getByText("问答")).toBeTruthy();
    expect(within(card).getByText("笔记")).toBeTruthy();
    expect(within(card).getByText("笔记的分析")).toBeTruthy();
    expect(within(card).getByText("AI 导读")).toBeTruthy();
    expect(within(card).getByText("AI 章节")).toBeTruthy();
    expect(within(card).getByText("字幕翻译")).toBeTruthy();
    expect(within(card).getByText("服务商")).toBeTruthy();
    expect(within(card).getByText("模型")).toBeTruthy();

    expect(within(card).getByRole("combobox", { name: "全局默认服务商" })).toBeTruthy();
    expect(within(card).getByRole("combobox", { name: "全局默认模型" })).toBeTruthy();
    expect(within(card).getByRole("combobox", { name: "笔记服务商" })).toBeTruthy();
    expect(within(card).getByRole("combobox", { name: "笔记模型" })).toBeTruthy();

    // Backend per-task routing resolves overrides & falls back to global default
    const customSettings = {
      ...DEFAULT_APP_SETTINGS,
      llmProvider: "deepseek" as const,
      llmModel: "deepseek-chat",
      llmChatProvider: "openai" as const,
      llmChatModel: "gpt-4.1",
      llmNotesProvider: "xiaomi-mimo" as const,
      llmNotesModel: "mimo-v2-pro",
      llmChaptersProvider: "default" as const,
      llmChaptersModel: "deepseek-reasoner",
      llmTranslateProvider: "default" as const,
      llmTranslateModel: "",
    };

    const chatCfg = resolveTaskLlmConfig("chat", customSettings);
    expect(chatCfg.provider).toBe("openai");
    expect(chatCfg.model).toBe("gpt-4.1");

    const notesCfg = resolveTaskLlmConfig("notes", customSettings);
    expect(notesCfg.provider).toBe("xiaomi-mimo");
    expect(notesCfg.model).toBe("mimo-v2-pro");

    const chaptersCfg = resolveTaskLlmConfig("chapters", customSettings);
    expect(chaptersCfg.provider).toBe("deepseek");
    expect(chaptersCfg.model).toBe("deepseek-reasoner");

    const translateCfg = resolveTaskLlmConfig("translate", customSettings);
    expect(translateCfg.provider).toBe("deepseek");
    expect(translateCfg.model).toBe("deepseek-chat");
  });

  test("10-2: Subscription sidebar shows animated 3-dot indicator on the currently playing channel", () => {
    render(<ArbokApp />);

    // Initially paused: no playing dots indicator
    expect(screen.queryByTestId("sub-playing-dots")).toBeNull();

    // Trigger play via Space shortcut
    fireEvent.keyDown(document.body, { code: "Space", key: " " });

    const dots = screen.getByTestId("sub-playing-dots");
    expect(dots).toBeTruthy();
    expect(dots.querySelectorAll("span").length).toBe(3);

    // Pause again -> dots disappear
    fireEvent.keyDown(document.body, { code: "Space", key: " " });
    expect(screen.queryByTestId("sub-playing-dots")).toBeNull();
  });

  test("13-1: Video AA overlay and Settings subtitle sliders share unified 70%-200% scale and migrate legacy values", () => {
    // Legacy 65 in settings migrates to 115% identically in both Settings and Video AA popover
    render(
      <ArbokApp
        initialData={{
          settings: {
            subtitleZhFontSize: 65,
            subtitleOrigFontSize: 50,
          },
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "偏好设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "字幕" }));

    expect(screen.getByText("字号调节（70% – 200%）")).toBeTruthy();
    expect(screen.getByText("115%")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();

    // VideoOverlayControls also renders the exact same 115% / 100% with min=70 max=200
    cleanup();
    render(
      <VideoOverlayControls
        platform="youtube"
        isYoutube
        subtitleMode="bilingual"
        subtitleZhFontSize={115}
        subtitleOrigFontSize={100}
        videoSubtitleStyle="translucent"
        videoQuality="auto"
        actualQuality="1080P"
        isOffline={false}
        onSubtitleModeChange={() => {}}
        onSubtitleZhFontSizeChange={() => {}}
        onSubtitleOrigFontSizeChange={() => {}}
        onVideoSubtitleStyleChange={() => {}}
        onResetSubtitleOverlay={() => {}}
        onOpenSubtitleSettings={() => {}}
        onVideoQualityChange={() => {}}
        onToggleFullscreen={() => {}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    const zhSlider = screen.getByRole("slider", { name: "中文字幕字号" });
    const origSlider = screen.getByRole("slider", { name: "原文字幕字号" });
    expect(zhSlider.getAttribute("min")).toBe("70");
    expect(zhSlider.getAttribute("max")).toBe("200");
    expect(zhSlider.getAttribute("value")).toBe("115");
    expect(origSlider.getAttribute("value")).toBe("100");
    expect(screen.getByText("115%")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
  });
});

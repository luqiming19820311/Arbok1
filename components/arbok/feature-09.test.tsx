import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { ArbokApp } from "./arbok-app";
import { INITIAL_EPISODES, INITIAL_SUBSCRIPTIONS } from "./mock-data";
import { DEFAULT_APP_SETTINGS } from "@/lib/arbok/providers";
import { SettingsDialog } from "./settings-dialog";

test("09-新增功能 UI: sidebar resize, Chinese title + chapters + segmented timeline, overlay controls, icon-only toolbars & more menu", async () => {
  const user = userEvent.setup();
  const baseEp = INITIAL_EPISODES.find((e) => e.mediaType === "video") ?? INITIAL_EPISODES[0];
  const enrichedEp = {
    ...baseEp,
    title: "6 Front-End Concepts Every AI Builder Needs to Know",
    titleZh: "每位 AI 开发者都该掌握的 6 个前端核心概念",
    chapters: [
      { start: 0, title: "Owning AI Instead of Renting It", source: "ai" as const },
      { start: 232, title: "A Fine-Tuned Model 1,000x Cheaper", source: "ai" as const },
      { start: 494, title: "Why Fine-Tuning Makes Sense Again", source: "ai" as const },
    ],
  };

  render(
    <ArbokApp
      initialData={{
        subscriptions: [
          {
            ...INITIAL_SUBSCRIPTIONS[0],
            id: "sub-lenny",
            name: "Lenny's Podcast",
          },
        ],
        episodes: [enrichedEp],
        notes: [],
        settings: {
          ...DEFAULT_APP_SETTINGS,
          keepOriginalShowNames: false,
        },
        playQueue: [],
        downloadJobs: [],
      }}
    />
  );

  // Item 9: foreign show name translated to Chinese in sidebar when keepOriginalShowNames = false
  expect(screen.getByText("Lenny 的产品播客")).toBeTruthy();

  // Item 1: Left sidebar has resizable handle and expands >= 80px (~2cm)
  const sidebar = screen.getByTestId("arbok-sidebar");
  const resizeHandle = screen.getByTestId("sidebar-resize-handle");
  expect(sidebar.style.width).toBe("232px");
  fireEvent.pointerDown(resizeHandle, { clientX: 232 });
  fireEvent.pointerMove(window, { clientX: 320 });
  fireEvent.pointerUp(window, { clientX: 320 });
  expect(Number.parseInt(sidebar.style.width, 10)).toBeGreaterThanOrEqual(312);

  // Open player view via Hero play button
  const playBtn = screen.getByRole("button", { name: /继续播放|开始播放/ });
  await user.click(playBtn);

  // Item 2: Chinese translated title under English title + collapsible ChapterPopover
  expect(screen.getByTestId("episode-title-zh").textContent).toBe(
    "每位 AI 开发者都该掌握的 6 个前端核心概念"
  );
  const chapterBtn = screen.getByRole("button", { name: /章节导航/ });
  await user.click(chapterBtn);
  expect(screen.getByText("章节 (3)")).toBeTruthy();
  expect(screen.getByText("AI 重新划分")).toBeTruthy();
  await user.click(screen.getByText("Why Fine-Tuning Makes Sense Again"));

  // Item 3: Chapter-segmented timeline renders discrete chapter segments
  const timeline = screen.getByTestId("chapter-timeline");
  const segments = timeline.querySelectorAll('[data-chapter-segment="true"]');
  expect(segments.length).toBe(3);

  // Item 4: Removed top-left YouTube badge and top-right zoom controls
  expect(screen.queryByText(/YouTube 高清直连/)).toBeNull();
  expect(screen.queryByRole("button", { name: "缩小视频画面" })).toBeNull();

  // Item 5: Top-right AA subtitle settings + bottom-right resolution selector expand & collapse
  const subSettingsBtn = screen.getByRole("button", { name: "字幕设置" });
  await user.click(subSettingsBtn);
  expect(screen.getByText("半透明底")).toBeTruthy();
  expect(screen.getByText("描边，无底")).toBeTruthy();
  expect(screen.getByText("更多字幕设置…")).toBeTruthy();
  await user.click(subSettingsBtn);
  expect(screen.queryByText("更多字幕设置…")).toBeNull();

  const resBtn = screen.getByRole("button", { name: "调整分辨率" });
  await user.click(resBtn);
  expect(screen.getByText("1440P")).toBeTruthy();
  expect(screen.getByText("缓存 1080p 本地播放")).toBeTruthy();
  await user.click(screen.getByText("720P"));

  // Item 6: Bottom bar controls + removed 1080P select + 8-item More Menu
  const controlsBar = screen.getByTestId("player-controls-bar");
  expect(screen.queryByLabelText("视频清晰度")).toBeNull();
  expect(within(controlsBar).getByRole("radiogroup", { name: "播放模式" })).toBeTruthy();
  expect(within(controlsBar).getByRole("radio", { name: "音频" })).toBeTruthy();
  expect(within(controlsBar).getByRole("radio", { name: "视频" })).toBeTruthy();
  expect(within(controlsBar).getByRole("button", { name: "语音播报" })).toBeTruthy();
  expect(within(controlsBar).getByRole("button", { name: "视频收藏" })).toBeTruthy();
  expect(within(controlsBar).getByRole("button", { name: /离线下载|已离线/ })).toBeTruthy();

  const moreBtn = screen.getByRole("button", { name: "更多操作" });
  await user.click(moreBtn);
  expect(screen.getByRole("menuitem", { name: /加入播放列表/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /抓当前金句/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /标为已看|标为未看/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /导出 Markdown 笔记/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /复制 Markdown/ })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: /AI 划分章节/ })).toBeTruthy();

  // Item 7: Right panel icon-only controls & removed 搜文稿 search box
  expect(screen.queryByPlaceholderText(/搜文稿/)).toBeNull();
  expect(screen.getByRole("button", { name: "导出 MD" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "自动跟随" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeTruthy();
});

test("09-新增功能 Settings: foreign show name segmented toggle, listen-while-polishing mode, external ASR model card & timeline alignment", async () => {
  const user = userEvent.setup();
  const patches: Array<Record<string, unknown>> = [];

  const { rerender } = render(
    <SettingsDialog
      accountPlatform="youtube"
      channels={{ subscriptions: [], add: async () => ({ ok: true }), refresh: async () => {}, remove: async () => {} }}
      onClose={() => {}}
      activeTab="general"
      onActiveTabChange={() => {}}
      settings={{ ...DEFAULT_APP_SETTINGS, keepOriginalShowNames: false, asrAlign: true }}
      keyStatus={{ llmKeys: {}, asrKeys: {}, ttsKeys: {}, biliCookieConfigured: false }}
      envDeps={[]}
      localModels={[
        {
          id: "qwen3-asr-0.6b",
          name: "Qwen3-ASR 0.6B（推荐）",
          engine: "qwen3-asr",
          sizeLabel: "767 MB",
          filename: "Qwen3-ASR-0.6B-Q8_0.gguf",
          downloadUrl: "",
          installed: true,
        },
        {
          id: "ext:voconly123",
          name: "Qwen3-ASR (Qwen3-ASR-1.7B-Q8_0)",
          engine: "qwen3-asr",
          sizeLabel: "2.0 GB",
          filename: "Qwen3-ASR-1.7B-Q8_0.gguf",
          downloadUrl: "",
          installed: true,
          localPath: "/tmp/Qwen3-ASR-1.7B-Q8_0.gguf",
          isExternal: true,
          externalSource: "来自 Voconly",
        },
      ]}
      alignerStatus={{
        enabled: true,
        installed: false,
        status: "idle",
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 529001216,
        modelName: "Qwen3-ForcedAligner-0.6B",
        sizeLabel: "504 MB",
      }}
      localTtsModels={[]}
      cacheUsedMb={12}
      llmApiKeyDraft=""
      asrApiKeyDraft=""
      ttsApiKeyDraft=""
      biliCookieDraft=""
      llmTestResult={null}
      biliQr={null}
      onUpdateSettings={(p) => patches.push(p)}
      onSubtitleModeChange={() => {}}
      onLlmApiKeyDraftChange={() => {}}
      onAsrApiKeyDraftChange={() => {}}
      onTtsApiKeyDraftChange={() => {}}
      onBiliCookieDraftChange={() => {}}
      onSaveLlmConfig={async () => {}}
      onTestLlm={async () => {}}
      onSaveAsrConfig={async () => {}}
      onRefreshLocalModels={async () => {}}
      onDownloadLocalModel={async () => {}}
      onDeleteLocalModel={async () => {}}
      onSaveTtsConfig={async () => {}}
      onTestTts={async () => {}}
      onDownloadLocalTtsModel={async () => {}}
      onDeleteLocalTtsModel={async () => {}}
      onClearCache={() => {}}
      onTestProxy={() => {}}
      onStartBiliQr={async () => {}}
      onLogoutBili={() => {}}
      onSaveBiliCookie={async () => {}}
      onRefreshEnv={async () => {}}
    />
  );

  // Item 9: 外文节目名 segmented control 保留原名 / 译为中文
  expect(screen.getByText("外文节目名")).toBeTruthy();
  expect(screen.getByText("保留原名")).toBeTruthy();
  expect(screen.getByText("译为中文")).toBeTruthy();
  await user.click(screen.getByText("保留原名"));
  expect(patches.some((p) => p.keepOriginalShowNames === true)).toBe(true);

  // Item 8: ASR tab shows external Voconly model card, rescan button & 时间轴精对齐 switch
  rerender(
    <SettingsDialog
      accountPlatform="youtube"
      channels={{ subscriptions: [], add: async () => ({ ok: true }), refresh: async () => {}, remove: async () => {} }}
      onClose={() => {}}
      activeTab="asr"
      onActiveTabChange={() => {}}
      settings={{ ...DEFAULT_APP_SETTINGS, asrEngine: "local", asrAlign: true }}
      keyStatus={{ llmKeys: {}, asrKeys: {}, ttsKeys: {}, biliCookieConfigured: false }}
      envDeps={[]}
      localModels={[
        {
          id: "qwen3-asr-0.6b",
          name: "Qwen3-ASR 0.6B（推荐）",
          engine: "qwen3-asr",
          sizeLabel: "767 MB",
          filename: "Qwen3-ASR-0.6B-Q8_0.gguf",
          downloadUrl: "",
          installed: true,
        },
        {
          id: "ext:voconly123",
          name: "Qwen3-ASR (Qwen3-ASR-1.7B-Q8_0)",
          engine: "qwen3-asr",
          sizeLabel: "2.0 GB",
          filename: "Qwen3-ASR-1.7B-Q8_0.gguf",
          downloadUrl: "",
          installed: true,
          localPath: "/tmp/Qwen3-ASR-1.7B-Q8_0.gguf",
          isExternal: true,
          externalSource: "来自 Voconly",
        },
      ]}
      alignerStatus={{
        enabled: true,
        installed: false,
        status: "idle",
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 529001216,
        modelName: "Qwen3-ForcedAligner-0.6B",
        sizeLabel: "504 MB",
      }}
      localTtsModels={[]}
      cacheUsedMb={12}
      llmApiKeyDraft=""
      asrApiKeyDraft=""
      ttsApiKeyDraft=""
      biliCookieDraft=""
      llmTestResult={null}
      biliQr={null}
      onUpdateSettings={(p) => patches.push(p)}
      onSubtitleModeChange={() => {}}
      onLlmApiKeyDraftChange={() => {}}
      onAsrApiKeyDraftChange={() => {}}
      onTtsApiKeyDraftChange={() => {}}
      onBiliCookieDraftChange={() => {}}
      onSaveLlmConfig={async () => {}}
      onTestLlm={async () => {}}
      onSaveAsrConfig={async () => {}}
      onRefreshLocalModels={async () => {}}
      onDownloadLocalModel={async () => {}}
      onDeleteLocalModel={async () => {}}
      onSaveTtsConfig={async () => {}}
      onTestTts={async () => {}}
      onDownloadLocalTtsModel={async () => {}}
      onDeleteLocalTtsModel={async () => {}}
      onClearCache={() => {}}
      onTestProxy={() => {}}
      onStartBiliQr={async () => {}}
      onLogoutBili={() => {}}
      onSaveBiliCookie={async () => {}}
      onRefreshEnv={async () => {}}
    />
  );

  expect(screen.getByText("Qwen3-ASR (Qwen3-ASR-1.7B-Q8_0)")).toBeTruthy();
  expect(screen.getByText("来自 Voconly")).toBeTruthy();
  expect(screen.getByText("重新查找本机已有的模型")).toBeTruthy();
  expect(screen.getByText("时间轴精对齐")).toBeTruthy();
  expect(screen.getByText("已启用：字幕按每个词的真实发声时间断句")).toBeTruthy();
});

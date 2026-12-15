import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ArbokApp } from "./arbok-app";
import { INITIAL_EPISODES } from "./mock-data";
import type { TranscriptSegment } from "./types";
import {
  buildSubtitleExportFilename,
  buildSubtitlesMarkdown,
  buildSubtitlesSrt,
  buildSubtitlesText,
  formatSrtTimestamp,
} from "@/lib/arbok/subtitle-export";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Feature 13: Export Subtitles", () => {
  test("buildSubtitlesText preserves timestamps, both EN & ZH lines, and separates segments cleanly", () => {
    const segments: TranscriptSegment[] = [
      {
        id: 1,
        start: 0,
        end: 12,
        orig: "Welcome back everyone.",
        zh: "欢迎大家回来。",
      },
      {
        id: 2,
        start: 65,
        end: 78,
        orig: "Context engineering matters.",
        zh: "上下文工程很重要。",
      },
      {
        id: 3,
        start: 120,
        end: 130,
        orig: "纯中文字幕片段",
        zh: "纯中文字幕片段",
      },
      {
        id: 4,
        start: 140,
        end: 150,
        orig: "Only English line",
      },
      {
        id: 5,
        start: 160,
        end: 170,
        orig: "   ",
        zh: "",
      },
    ];

    const out = buildSubtitlesText(segments);
    expect(out).toBe(
      [
        "[00:00] Welcome back everyone.\n欢迎大家回来。",
        "[01:05] Context engineering matters.\n上下文工程很重要。",
        "[02:00] 纯中文字幕片段",
        "[02:20] Only English line",
      ].join("\n\n") + "\n"
    );
    expect(buildSubtitlesText([])).toBe("");
  });

  test("formatSrtTimestamp and buildSubtitlesSrt handle hours, ms carry-over, and end fallbacks", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(59.9999)).toBe("00:01:00,000");
    expect(formatSrtTimestamp(3661.25)).toBe("01:01:01,250");

    const segments: TranscriptSegment[] = [
      {
        id: 1,
        start: 0,
        end: 0,
        orig: "First sentence.",
        zh: "第一句。",
      },
      {
        id: 2,
        start: 8.5,
        end: 12.25,
        orig: "Second sentence.",
        zh: "第二句。",
      },
    ];

    const srt = buildSubtitlesSrt(segments);
    expect(srt).toBe(
      [
        "1\n00:00:00,000 --> 00:00:08,500\nFirst sentence.\n第一句。",
        "2\n00:00:08,500 --> 00:00:12,250\nSecond sentence.\n第二句。",
      ].join("\n\n") + "\n"
    );
  });

  test("buildSubtitleExportFilename strips illegal characters and adds extension", () => {
    expect(
      buildSubtitleExportFilename('AI/Podcast: "Episode 1"?*', "txt")
    ).toBe("AIPodcast Episode 1-subtitles.txt");
    expect(buildSubtitleExportFilename("   ", "srt")).toBe(
      "subtitles-subtitles.srt"
    );
    expect(buildSubtitleExportFilename("My Episode", "md")).toBe(
      "My Episode-subtitles.md"
    );
  });

  test("buildSubtitlesMarkdown prepends episode title heading and keeps bilingual blocks", () => {
    const segments: TranscriptSegment[] = [
      {
        id: 1,
        start: 0,
        end: 10,
        orig: "Hello world.",
        zh: "你好世界。",
      },
    ];
    expect(buildSubtitlesMarkdown(segments, "Demo Show")).toBe(
      "# Demo Show\n\n[00:00] Hello world.\n你好世界。\n"
    );
    expect(buildSubtitlesMarkdown(segments, "   ")).toBe(
      "[00:00] Hello world.\n你好世界。\n"
    );
    expect(buildSubtitlesMarkdown([], "Demo Show")).toBe("");
  });

  test("PlayerMoreMenu places 导出字幕 between 复制 Markdown and AI 划分章节, and dialog exports full bilingual subtitles", () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const createObjectUrlMock = vi.fn().mockReturnValue("blob:subtitles-test");
    const revokeObjectUrlMock = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectUrlMock,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectUrlMock,
      configurable: true,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    // Even when subtitleDisplayMode is set to "orig", exporting subtitles must export both orig and zh
    render(
      <ArbokApp
        initialData={{
          episodes: [INITIAL_EPISODES[0]],
          settings: {
            subtitleDisplayMode: "orig",
          },
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /继续播放|开始播放/ }));

    const moreBtn = screen.getByRole("button", { name: "更多操作" });
    fireEvent.click(moreBtn);

    const menu = screen.getByRole("menu", { name: "更多单集操作" });
    const items = within(menu).getAllByRole("menuitem");
    const labels = items.map((el) => el.textContent?.trim() ?? "");

    const copyMdIdx = labels.findIndex((t) => t.includes("复制 Markdown"));
    const exportSubIdx = labels.findIndex((t) => t.includes("导出字幕"));
    const chaptersIdx = labels.findIndex((t) => t.includes("AI 划分章节"));

    expect(copyMdIdx).toBeGreaterThanOrEqual(0);
    expect(exportSubIdx).toBe(copyMdIdx + 1);
    expect(chaptersIdx).toBe(exportSubIdx + 1);

    fireEvent.click(items[exportSubIdx]);

    const dialog = screen.getByRole("dialog", { name: "导出字幕" });
    const preview = within(dialog).getByTestId("export-subtitles-preview");
    const firstSeg = INITIAL_EPISODES[0].transcript[0];

    expect(preview.textContent).toContain(`[00:00] ${firstSeg.orig}`);
    expect(preview.textContent).toContain(firstSeg.zh!);
    expect(preview.textContent).toContain("\n\n");

    // Default view shows all 3 format tabs & both 保存 .md 文件 + 保存 .txt 文件
    const formatGroup = within(dialog).getByRole("group", {
      name: "导出字幕格式",
    });
    expect(
      within(formatGroup).getByRole("button", { name: "原字幕文本 (.txt)" })
    ).toBeTruthy();
    expect(
      within(formatGroup).getByRole("button", { name: "SRT 字幕 (.srt)" })
    ).toBeTruthy();
    expect(
      within(formatGroup).getByRole("button", { name: "原字幕文本 (.md)" })
    ).toBeTruthy();

    const mdSaveBtn = within(dialog).getByRole("button", {
      name: "保存 .md 文件",
    });
    const closeBtn = within(dialog).getByRole("button", { name: "关闭预览" });
    expect(
      closeBtn.compareDocumentPosition(mdSaveBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Direct 保存 .md 文件 download from default .txt tab
    fireEvent.click(mdSaveBtn);
    expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);

    // Switch to SRT format
    fireEvent.click(
      within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" })
    );
    expect(preview.textContent).toContain("00:00:00,000 -->");
    expect(preview.textContent).toContain(firstSeg.orig);
    expect(preview.textContent).toContain(firstSeg.zh!);

    // Switch to .md format -> shows # title heading and single 保存 .md 文件 button
    fireEvent.click(
      within(dialog).getByRole("button", { name: "原字幕文本 (.md)" })
    );
    expect(preview.textContent).toBe(
      buildSubtitlesMarkdown(
        INITIAL_EPISODES[0].transcript,
        INITIAL_EPISODES[0].title
      )
    );
    expect(
      within(dialog).getAllByRole("button", { name: "保存 .md 文件" })
    ).toHaveLength(1);
    expect(
      within(dialog).queryByRole("button", { name: "保存 .txt 文件" })
    ).toBeNull();

    // Switch back to .txt and download
    fireEvent.click(
      within(dialog).getByRole("button", { name: "原字幕文本 (.txt)" })
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "保存 .txt 文件" })
    );
    expect(createObjectUrlMock).toHaveBeenCalledTimes(2);
    expect(anchorClickSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:subtitles-test");

    // Switch to .md and copy full Markdown subtitle text
    fireEvent.click(
      within(dialog).getByRole("button", { name: "原字幕文本 (.md)" })
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "一键复制全部字幕" })
    );
    expect(writeTextMock).toHaveBeenCalledWith(
      buildSubtitlesMarkdown(
        INITIAL_EPISODES[0].transcript,
        INITIAL_EPISODES[0].title
      )
    );
  });

  test("Clicking 导出字幕 on an episode without transcript shows info toast without opening dialog", () => {
    const emptyEp = {
      ...INITIAL_EPISODES[0],
      id: "ep-empty-subs",
      transcript: [],
      chapters: [],
    };
    render(
      <ArbokApp
        initialData={{
          episodes: [emptyEp],
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /继续播放|开始播放/ }));
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "导出字幕" }));

    expect(screen.queryByRole("dialog", { name: "导出字幕" })).toBeNull();
    expect(
      screen.getByText("当前单集暂无可导出的字幕，请先获取或转写字幕")
    ).toBeTruthy();
  });
});

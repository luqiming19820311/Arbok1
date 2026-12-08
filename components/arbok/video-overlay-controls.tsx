"use client";

import { useEffect, useRef, useState } from "react";
import {
  ALargeSmallIcon,
  CheckIcon,
  DownloadIcon,
  Maximize2Icon,
  PictureInPicture2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import type {
  Platform,
  SubtitleMode,
  VideoSubtitleStyle,
} from "@/components/arbok/types";
import {
  normalizeSubtitleFontPct,
  SUBTITLE_FONT_PCT_MAX,
  SUBTITLE_FONT_PCT_MIN,
} from "@/lib/arbok/tts-sync";

const RESOLUTION_OPTIONS = [
  { value: "auto", label: "自动" },
  { value: "4K", label: "4K" },
  { value: "2K", label: "1440P" },
  { value: "1080P", label: "1080P" },
  { value: "720P", label: "720P" },
  { value: "480P", label: "480P" },
  { value: "360P", label: "360P" },
  { value: "240P", label: "240P" },
  { value: "144P", label: "144P" },
];

interface VideoOverlayControlsProps {
  platform: Platform;
  isYoutube: boolean;
  subtitleMode: SubtitleMode;
  subtitleZhFontSize: number;
  subtitleOrigFontSize: number;
  videoSubtitleStyle: VideoSubtitleStyle;
  videoQuality: string;
  actualQuality: string | null;
  isOffline: boolean;
  onSubtitleModeChange: (mode: SubtitleMode) => void;
  onSubtitleZhFontSizeChange: (val: number) => void;
  onSubtitleOrigFontSizeChange: (val: number) => void;
  onVideoSubtitleStyleChange: (style: VideoSubtitleStyle) => void;
  onResetSubtitleOverlay: () => void;
  onOpenSubtitleSettings: () => void;
  onSwitchOriginalAudio?: () => void;
  onVideoQualityChange: (quality: string) => void;
  onCacheLocalPlayback?: () => void;
  onTogglePip?: () => void;
  onToggleFullscreen: () => void;
}

export function VideoOverlayControls({
  platform,
  isYoutube,
  subtitleMode,
  subtitleZhFontSize,
  subtitleOrigFontSize,
  videoSubtitleStyle,
  videoQuality,
  actualQuality,
  isOffline,
  onSubtitleModeChange,
  onSubtitleZhFontSizeChange,
  onSubtitleOrigFontSizeChange,
  onVideoSubtitleStyleChange,
  onResetSubtitleOverlay,
  onOpenSubtitleSettings,
  onSwitchOriginalAudio,
  onVideoQualityChange,
  onCacheLocalPlayback,
  onTogglePip,
  onToggleFullscreen,
}: VideoOverlayControlsProps) {
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const subRef = useRef<HTMLDivElement>(null);
  const qualityRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!subMenuOpen && !qualityMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (subMenuOpen && subRef.current && !subRef.current.contains(target)) {
        setSubMenuOpen(false);
      }
      if (
        qualityMenuOpen &&
        qualityRef.current &&
        !qualityRef.current.contains(target)
      ) {
        setQualityMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSubMenuOpen(false);
        setQualityMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [subMenuOpen, qualityMenuOpen]);

  const zhPct = normalizeSubtitleFontPct(subtitleZhFontSize);
  const origPct = normalizeSubtitleFontPct(subtitleOrigFontSize);
  const displayQualityLabel =
    actualQuality ?? (videoQuality === "auto" ? "自动" : videoQuality);
  const platformLabel =
    platform === "youtube"
      ? "YouTube 播放"
      : platform === "bilibili"
        ? "B站 播放"
        : "视频播放";

  return (
    <>
      {/* Top-right: Collapsible AA Subtitle Settings */}
      <div
        ref={subRef}
        className="pointer-events-auto absolute top-2.5 right-2.5 z-30"
        data-testid="video-subtitle-settings-overlay"
      >
        <button
          type="button"
          aria-label="字幕设置"
          aria-expanded={subMenuOpen}
          title="字幕设置"
          onClick={(e) => {
            e.stopPropagation();
            setQualityMenuOpen(false);
            setSubMenuOpen((v) => !v);
          }}
          className="inline-flex size-8 items-center justify-center rounded-lg border border-white/15 bg-black/65 text-white shadow-md backdrop-blur-md transition-colors hover:bg-black/80"
        >
          <ALargeSmallIcon className="size-4" aria-hidden="true" />
        </button>

        {subMenuOpen && (
          <div
            role="dialog"
            aria-label="视频字幕设置"
            onClick={(e) => e.stopPropagation()}
            className="absolute top-full right-0 mt-1.5 w-[288px] rounded-xl border border-white/15 bg-zinc-900/95 p-3.5 text-left text-xs text-zinc-100 shadow-2xl backdrop-blur-xl"
          >
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2.5">
                <span className="w-8 shrink-0 text-zinc-400">中文</span>
                <input
                  type="range"
                  aria-label="中文字幕字号"
                  min={SUBTITLE_FONT_PCT_MIN}
                  max={SUBTITLE_FONT_PCT_MAX}
                  step={5}
                  value={zhPct}
                  onChange={(e) =>
                    onSubtitleZhFontSizeChange(Number(e.target.value))
                  }
                  className="h-1 flex-1 accent-orange-500"
                />
                <span className="tabular-nums w-11 text-right text-[11px] text-zinc-300">
                  {zhPct}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="w-8 shrink-0 text-zinc-400">原文</span>
                <input
                  type="range"
                  aria-label="原文字幕字号"
                  min={SUBTITLE_FONT_PCT_MIN}
                  max={SUBTITLE_FONT_PCT_MAX}
                  step={5}
                  value={origPct}
                  onChange={(e) =>
                    onSubtitleOrigFontSizeChange(Number(e.target.value))
                  }
                  className="h-1 flex-1 accent-orange-500"
                />
                <span className="tabular-nums w-11 text-right text-[11px] text-zinc-300">
                  {origPct}%
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="w-8 shrink-0 text-zinc-400">显示</span>
                <div className="grid flex-1 grid-cols-4 gap-1 rounded-lg bg-white/10 p-0.5">
                  {(
                    [
                      { value: "bilingual", label: "双语" },
                      { value: "zh", label: "中文" },
                      { value: "orig", label: "原文" },
                      { value: "none", label: "关闭" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => onSubtitleModeChange(item.value)}
                      className={`rounded-md py-1 text-[11px] font-medium transition-colors ${
                        subtitleMode === item.value
                          ? "bg-white/20 text-white shadow-xs"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="w-8 shrink-0 text-zinc-400">样式</span>
                <div className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-white/10 p-0.5">
                  {(
                    [
                      { value: "translucent", label: "半透明底" },
                      { value: "outline", label: "描边，无底" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => onVideoSubtitleStyleChange(item.value)}
                      className={`rounded-md py-1 text-[11px] font-medium transition-colors ${
                        videoSubtitleStyle === item.value
                          ? "bg-white/20 text-white shadow-xs"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {isYoutube && onSwitchOriginalAudio && (
                <div className="flex items-center gap-2.5 pt-0.5">
                  <span className="w-8 shrink-0 text-zinc-400">音轨</span>
                  <button
                    type="button"
                    onClick={onSwitchOriginalAudio}
                    className="text-left text-[11px] text-zinc-200 underline decoration-white/30 underline-offset-2 hover:text-white"
                  >
                    听到的是配音？换成原声
                  </button>
                </div>
              )}

              <p className="border-t border-white/10 pt-2 text-[10.5px] leading-relaxed text-zinc-400">
                拖动字幕可以上下移动，双击字幕回到原位。快捷键 ⌘= / ⌘- 调大小。
              </p>

              <div className="flex items-center justify-between border-t border-white/10 pt-2 text-[11px]">
                <button
                  type="button"
                  onClick={onResetSubtitleOverlay}
                  className="text-zinc-400 transition-colors hover:text-white"
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubMenuOpen(false);
                    onOpenSubtitleSettings();
                  }}
                  className="text-zinc-300 transition-colors hover:text-white"
                >
                  更多字幕设置…
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom-right: Resolution selector popover + fullscreen icon */}
      <div
        ref={qualityRef}
        className="pointer-events-auto absolute right-2.5 bottom-2.5 z-30 flex items-center gap-1.5"
        data-testid="video-resolution-overlay"
      >
        <div className="relative">
          <button
            type="button"
            aria-label="调整分辨率"
            aria-expanded={qualityMenuOpen}
            title="调整分辨率"
            onClick={(e) => {
              e.stopPropagation();
              setSubMenuOpen(false);
              setQualityMenuOpen((v) => !v);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/15 bg-black/65 px-2.5 text-[11px] font-medium text-white shadow-md backdrop-blur-md transition-colors hover:bg-black/80"
          >
            <SlidersHorizontalIcon className="size-3" aria-hidden="true" />
            <span className="tabular-nums">{displayQualityLabel}</span>
          </button>

          {qualityMenuOpen && (
            <div
              role="dialog"
              aria-label="分辨率选择"
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 bottom-full mb-1.5 w-44 overflow-hidden rounded-xl border border-white/15 bg-zinc-900/95 p-1.5 text-left text-xs text-zinc-100 shadow-2xl backdrop-blur-xl"
            >
              <div className="flex items-center justify-between px-2 py-1.5 text-[11px] text-zinc-400">
                <span>{platformLabel}</span>
                <span className="tabular-nums rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200">
                  {displayQualityLabel}
                </span>
              </div>

              <div className="flex flex-col gap-0.5">
                {RESOLUTION_OPTIONS.map((opt) => {
                  const selected =
                    videoQuality === opt.value ||
                    (videoQuality === "2K" && opt.value === "2K");
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onVideoQualityChange(opt.value);
                        setQualityMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                        selected
                          ? "bg-orange-500/20 font-semibold text-orange-400"
                          : "text-zinc-200 hover:bg-white/10"
                      }`}
                    >
                      <span className="flex size-3.5 items-center justify-center">
                        {selected && (
                          <CheckIcon className="size-3.5" aria-hidden="true" />
                        )}
                      </span>
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {onCacheLocalPlayback && !isOffline && (
                <>
                  <div className="my-1.5 h-px bg-white/10" />
                  <button
                    type="button"
                    onClick={() => {
                      setQualityMenuOpen(false);
                      onCacheLocalPlayback();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-zinc-200 transition-colors hover:bg-white/10"
                  >
                    <DownloadIcon className="size-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    <span>缓存 1080p 本地播放</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {onTogglePip && (
          <button
            type="button"
            aria-label="画中画播放"
            title="画中画播放（快捷键 P）"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePip();
            }}
            className="inline-flex size-7 items-center justify-center rounded-lg border border-white/15 bg-black/65 text-white shadow-md backdrop-blur-md transition-colors hover:bg-black/80"
          >
            <PictureInPicture2Icon className="size-3.5" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          aria-label="全屏播放视频"
          title="全屏播放"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFullscreen();
          }}
          className="inline-flex size-7 items-center justify-center rounded-lg border border-white/15 bg-black/65 text-white shadow-md backdrop-blur-md transition-colors hover:bg-black/80"
        >
          <Maximize2Icon className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

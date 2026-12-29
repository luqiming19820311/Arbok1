"use client";

import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
} from "@ui-sdk/react/progress";
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
  createResizableController,
} from "@ui-sdk/react/resizable";
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Textarea } from "@ui-sdk/react/textarea";
import { Toggle, ToggleIcon } from "@ui-sdk/react/toggle";
import {
  ArrowLeftIcon,
  AudioLinesIcon,
  BookmarkIcon,
  BookmarkPlusIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LanguagesIcon,
  LocateFixedIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelLeftIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PauseIcon,
  PictureInPicture2Icon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RotateCwIcon,
  SendIcon,
  ShareIcon,
  SparklesIcon,
  Trash2Icon,
  Volume2Icon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resolveEpisodeChapters } from "@/lib/arbok/chapters";
import {
  computePlayerPanelMinPx,
  DEFAULT_PLAYER_STAGE_MIN_PX,
  DEFAULT_WORKBENCH_MIN_PX,
  shouldCancelWorkbenchDrag,
} from "@/lib/arbok/player-layout";
import {
  GUIDE_TEMPLATE_PRESETS,
  TRANSLATION_PAIR_PRESETS,
} from "@/lib/arbok/providers";
import { getUiCopy } from "@/lib/arbok/i18n";
import {
  computeListFontPx,
  normalizeSubtitleFontPct,
} from "@/lib/arbok/tts-sync";
import { EqualizerBars } from "./arbok-icons";
import { ChapterPopover } from "./chapter-popover";
import { ChapterTimeline } from "./chapter-timeline";
import { IconTooltip } from "./icon-tooltip";
import { formatTime, getPlatformMeta } from "./mock-data";
import { PlayQueuePopover } from "./play-queue-popover";
import { PlayerMoreMenu } from "./player-more-menu";
import type {
  AsrEngine,
  AsrJobState,
  Episode,
  EpisodeNote,
  GuideTemplateId,
  OfflineDownloadJob,
  RefineJobState,
  RightWorkbenchTab,
  SubtitleFontFamily,
  SubtitleMode,
  TranslationPairId,
  UiLanguage,
  VideoSubtitleStyle,
} from "./types";
import { VideoOverlayControls } from "./video-overlay-controls";
import { useHlsVideo } from "@/lib/arbok/use-hls-video";
import {
  YouTubeHdPlayer,
  type YouTubeHdPlayerHandle,
} from "./youtube-hd-player";

interface ImmersivePlayerProps {
  episode: Episode;
  allEpisodes?: Episode[];
  playQueue?: string[];
  downloadJob?: OfflineDownloadJob | null;
  notes: EpisodeNote[];
  isPlaying: boolean;
  isBuffering: boolean;
  isDemoPlaceholder: boolean;
  fetchingSubtitles: boolean;
  matchingVideo?: boolean;
  onMatchVideo?: () => void;
  mediaError: string | null;
  volume: number;
  videoStreamUrl: string | null;
  youtubeVideoId: string | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  ytPlayerRef: React.RefObject<YouTubeHdPlayerHandle | null>;
  playbackRate: number;
  audioOnly: boolean;
  videoQuality: string;
  actualQuality: string | null;
  maxAvailableQuality: string | null;
  rightTab: RightWorkbenchTab;
  subtitleMode: SubtitleMode;
  subtitleZhFontSize: number;
  subtitleOrigFontSize: number;
  subtitleFontFamily: SubtitleFontFamily;
  videoSubtitleStyle: VideoSubtitleStyle;
  subtitleShowNextAudioLine: boolean;
  subtitleOverlayX?: number;
  subtitleOverlayY?: number;
  onSubtitleOverlayPosChange?: (x: number, y: number) => void;
  showYoutubeSubscribeButton?: boolean;
  youtubeChannelUrl?: string;
  uiLanguage?: UiLanguage;
  ttsDubbingEnabled: boolean;
  ttsDubbingStatus: "idle" | "speaking" | "catching_up";
  translationPair: TranslationPairId;
  autoScroll: boolean;
  asrEngine: AsrEngine;
  localAsrModelId?: string;
  asrJob: AsrJobState | null;
  translationProgress: { completed: number; total: number } | null;
  guideTemplate: GuideTemplateId;
  customGuidePrompt: string;
  generatingGuide?: boolean;
  streamingChatText: string | null;
  chatModelOptions?: Array<{ value: string; label: string }>;
  selectedChatModel?: string;
  onSelectChatModel?: (value: string) => void;
  biliLoggedIn?: boolean;
  sidebarCollapsed: boolean;
  subSearchInputRef: React.RefObject<HTMLInputElement | null>;
  onToggleSidebar: () => void;
  onBack: () => void;
  onTogglePlay: () => void;
  onRetryPlayback: () => void;
  onOpenAddSource: () => void;
  onFetchOfficialSubtitles: (epId: string, force?: boolean) => Promise<void>;
  onVolumeChange: (volume: number) => void;
  onVideoTimeUpdate: () => void;
  onVideoLoadedMetadata: () => void;
  onVideoWaiting: () => void;
  onVideoCanPlay: () => void;
  onVideoEnded: () => void;
  onVideoError: () => void;
  onYouTubeTimeUpdate: (sec: number) => void;
  onYouTubeDurationReady: (durationSec: number) => void;
  onYouTubePlayingChange: (playing: boolean) => void;
  onYouTubeBufferingChange: (buffering: boolean) => void;
  onYouTubeActualQualityChange: (qualityLabel: string, maxLabel?: string) => void;
  onYouTubeEnded: () => void;
  onYouTubeEmbedUnavailable: () => void;
  onSkip: (delta: number) => void;
  onSeek: (sec: number, autoPlay?: boolean) => void;
  onPlaybackRateChange: (rate: number) => void;
  onAudioOnlyChange: (audioOnly: boolean) => void;
  onVideoQualityChange: (quality: string) => void;
  onTtsDubbingChange: (enabled: boolean) => void;
  onToggleStarred?: (epId: string) => void;
  onToggleOffline: (epId: string) => void;
  pipActive?: boolean;
  pipMode?: "none" | "desktop" | "document" | "floating";
  docPipContainer?: HTMLElement | null;
  chromeHidden?: boolean;
  onReturnToPlayer?: () => void;
  onTogglePip?: (enabled?: boolean) => void;
  onPauseDownload?: (epId: string) => void;
  onResumeDownload?: (epId: string) => void;
  onCancelDownload?: (epId: string) => void;
  onPlayEpisode?: (epId: string) => void;
  onMoveQueueItem?: (epId: string, dir: -1 | 1) => void;
  onRemoveQueueItem?: (epId: string) => void;
  onClearQueue?: () => void;
  onAddToQueue?: (epId: string) => void;
  onRightTabChange: (tab: RightWorkbenchTab) => void;
  onSubtitleModeChange: (mode: SubtitleMode) => void;
  onTranslationPairChange: (pair: TranslationPairId) => void;
  onAutoScrollChange: (enabled: boolean) => void;
  onTranslateSubtitles: (epId: string, force?: boolean) => Promise<void>;
  onGuideTemplateChange: (template: GuideTemplateId) => void;
  onCustomGuidePromptChange: (prompt: string) => void;
  onSaveNote: (epId: string, segId: number, body: string) => void;
  onDeleteNote: (noteId: string) => void;
  onCopySegment: (text: string) => void;
  onCopySourceUrl: (url: string) => void;
  onRunAsr: (
    epId: string,
    localAudioPath?: string,
    options?: { force?: boolean }
  ) => Promise<void>;
  onCancelAsr: (epId: string) => Promise<void>;
  onGenerateGuide: (epId: string) => Promise<void>;
  onSendChat: (epId: string, prompt: string) => Promise<void>;
  onClearChat: (epId: string) => Promise<void>;
  onOpenBiliSettings: () => void;
  onOpenAsrSettings: () => void;
  onOpenSubtitleSettings?: () => void;
  onOpenExport: () => void;
  titleZh?: string;
  generatingChapters?: boolean;
  onGenerateChapters?: (epId: string) => Promise<void>;
  onCopyMarkdown?: () => void;
  onOpenExportSubtitles?: () => void;
  onToggleRead?: (epId: string) => void;
  onUnsubscribeChannel?: (subId: string) => void;
  onSubtitleZhFontSizeChange?: (val: number) => void;
  onSubtitleOrigFontSizeChange?: (val: number) => void;
  onVideoSubtitleStyleChange?: (style: VideoSubtitleStyle) => void;
  onResetSubtitleOverlay?: () => void;
  refineJob?: RefineJobState | null;
  onToggleRefinePause?: () => void;
}

const SPEED_OPTIONS = [
  { value: "0.5", label: "0.5x" },
  { value: "0.75", label: "0.75x" },
  { value: "1", label: "1.0x" },
  { value: "1.25", label: "1.25x" },
  { value: "1.5", label: "1.5x" },
  { value: "1.75", label: "1.75x" },
  { value: "2", label: "2.0x" },
  { value: "2.5", label: "2.5x" },
  { value: "3", label: "3.0x" },
];

const TRANSLATION_PAIR_OPTIONS = TRANSLATION_PAIR_PRESETS.map((p) => ({
  value: p.id,
  label: p.label,
}));

const QUICK_PROMPTS = [
  "总结最核心的反直觉观点",
  "提取提到的技术方案与数据",
  "用三句话给非技术朋友解释",
];

function renderHighlightedText(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={`${idx}-${part}`}
        className="rounded-xs bg-amber-300/45 px-0.5 text-inherit"
      >
        {part}
      </mark>
    ) : (
      <Fragment key={`${idx}-${part}`}>{part}</Fragment>
    )
  );
}

export function ImmersivePlayer({
  episode,
  allEpisodes = [],
  playQueue = [],
  downloadJob = null,
  notes,
  isPlaying,
  isBuffering,
  isDemoPlaceholder,
  fetchingSubtitles,
  matchingVideo = false,
  onMatchVideo,
  mediaError,
  volume,
  videoStreamUrl,
  youtubeVideoId,
  videoRef,
  ytPlayerRef,
  playbackRate,
  audioOnly,
  videoQuality,
  actualQuality,
  rightTab,
  subtitleMode,
  subtitleZhFontSize,
  subtitleOrigFontSize,
  subtitleFontFamily,
  videoSubtitleStyle,
  subtitleShowNextAudioLine,
  subtitleOverlayX = 50,
  subtitleOverlayY = 84,
  onSubtitleOverlayPosChange,
  showYoutubeSubscribeButton = false,
  youtubeChannelUrl,
  uiLanguage = "system",
  ttsDubbingEnabled,
  ttsDubbingStatus,
  translationPair,
  autoScroll,
  asrEngine,
  localAsrModelId,
  asrJob,
  translationProgress,
  guideTemplate,
  customGuidePrompt,
  generatingGuide = false,
  streamingChatText,
  chatModelOptions = [],
  selectedChatModel = "default",
  onSelectChatModel,
  biliLoggedIn = false,
  sidebarCollapsed,
  onToggleSidebar,
  onBack,
  onTogglePlay,
  onRetryPlayback,
  onOpenAddSource,
  onFetchOfficialSubtitles,
  onVolumeChange,
  onVideoTimeUpdate,
  onVideoLoadedMetadata,
  onVideoWaiting,
  onVideoCanPlay,
  onVideoEnded,
  onVideoError,
  onYouTubeTimeUpdate,
  onYouTubeDurationReady,
  onYouTubePlayingChange,
  onYouTubeBufferingChange,
  onYouTubeActualQualityChange,
  onYouTubeEnded,
  onYouTubeEmbedUnavailable,
  onSkip,
  onSeek,
  onPlaybackRateChange,
  onAudioOnlyChange,
  onVideoQualityChange,
  onTtsDubbingChange,
  onToggleStarred,
  onToggleOffline,
  pipActive = false,
  pipMode = "none",
  docPipContainer = null,
  chromeHidden = false,
  onReturnToPlayer,
  onTogglePip,
  onPauseDownload,
  onResumeDownload,
  onCancelDownload,
  onPlayEpisode,
  onMoveQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onAddToQueue,
  onRightTabChange,
  onSubtitleModeChange,
  onTranslationPairChange,
  onAutoScrollChange,
  onTranslateSubtitles,
  onGuideTemplateChange,
  onCustomGuidePromptChange,
  onSaveNote,
  onDeleteNote,
  onCopySegment,
  onCopySourceUrl,
  onRunAsr,
  onCancelAsr,
  onGenerateGuide,
  onSendChat,
  onClearChat,
  onOpenBiliSettings,
  onOpenAsrSettings,
  onOpenSubtitleSettings,
  onOpenExport,
  titleZh,
  generatingChapters = false,
  onGenerateChapters,
  onCopyMarkdown,
  onOpenExportSubtitles,
  onToggleRead,
  onUnsubscribeChannel,
  onSubtitleZhFontSizeChange,
  onSubtitleOrigFontSizeChange,
  onVideoSubtitleStyleChange,
  onResetSubtitleOverlay,
  refineJob = null,
  onToggleRefinePause,
}: ImmersivePlayerProps) {
  const subSearch = "";
  const youtubeFallbackHlsUrl =
    !youtubeVideoId &&
    videoStreamUrl &&
    episode.platform === "youtube" &&
    !episode.isOffline
      ? `/api/episodes/${encodeURIComponent(episode.id)}/hls${
          videoStreamUrl.includes("&v=")
            ? `?v=${encodeURIComponent(videoStreamUrl.split("&v=")[1]?.split("&")[0] ?? "0")}`
            : ""
        }`
      : null;

  const { isHlsHandledError } = useHlsVideo({
    videoRef,
    hlsUrl: youtubeFallbackHlsUrl,
    fallbackUrl: videoStreamUrl,
    videoQuality,
    isPlaying,
    attachKey: `${pipActive ? pipMode : "inline"}`,
    onActualQualityChange: onYouTubeActualQualityChange,
  });

  const episodeChapters = useMemo(
    () => resolveEpisodeChapters(episode),
    [episode]
  );
  const [editingSegId, setEditingSegId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [chatDraft, setChatDraft] = useState("");
  const [expandedDescEpId, setExpandedDescEpId] = useState<string | null>(null);
  const descExpanded = expandedDescEpId === episode.id;
  const [descGoogleCache, setDescGoogleCache] = useState<Record<string, string>>(
    {}
  );
  const [descModeByEp, setDescModeByEp] = useState<
    Record<string, "orig" | "google">
  >({});
  const [descTranslateError, setDescTranslateError] = useState<string | null>(
    null
  );
  const [localAudioPath, setLocalAudioPath] = useState(
    episode.localFilePath ?? ""
  );
  const [videoScalePct, setVideoScalePct] = useState(100);
  const [isDraggingStage, setIsDraggingStage] = useState(false);
  const [isDraggingSubtitle, setIsDraggingSubtitle] = useState(false);
  const [dragSubtitlePos, setDragSubtitlePos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [floatingPipOffset, setFloatingPipOffset] = useState<{
    x: number;
    y: number;
  }>({ x: 0, y: 0 });
  const [resizableController] = useState(() => createResizableController());
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(false);
  const [panelMinPx, setPanelMinPx] = useState({
    leftMinPx: DEFAULT_PLAYER_STAGE_MIN_PX,
    rightMinPx: DEFAULT_WORKBENCH_MIN_PX,
  });
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const subViewportRef = useRef<HTMLDivElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const videoBoxRef = useRef<HTMLDivElement | null>(null);
  const subtitleOverlayRef = useRef<HTMLDivElement | null>(null);
  const resizableContainerRef = useRef<HTMLDivElement | null>(null);
  const controlsLeftRef = useRef<HTMLDivElement | null>(null);
  const controlsCenterRef = useRef<HTMLDivElement | null>(null);
  const controlsRightRef = useRef<HTMLDivElement | null>(null);
  const rightTabsListRef = useRef<HTMLDivElement | null>(null);
  const rightActionsRef = useRef<HTMLDivElement | null>(null);

  const syncPanelMinBounds = useCallback(() => {
    const containerWidth =
      resizableContainerRef.current?.getBoundingClientRect().width ?? 0;

    const leftW = controlsLeftRef.current?.scrollWidth ?? 0;
    const centerW = controlsCenterRef.current?.scrollWidth ?? 0;
    const rightW = controlsRightRef.current?.scrollWidth ?? 0;
    const measuredLeftPx =
      leftW > 0 && centerW > 0 && rightW > 0
        ? Math.ceil(leftW + centerW + rightW + 20 + 40 + 8)
        : DEFAULT_PLAYER_STAGE_MIN_PX;

    const tabsW = rightTabsListRef.current?.scrollWidth ?? 0;
    const actionsW = rightActionsRef.current?.scrollWidth ?? 0;
    const measuredRightPx =
      tabsW > 0 && actionsW > 0
        ? Math.ceil(tabsW + actionsW + 24 + 12)
        : DEFAULT_WORKBENCH_MIN_PX;

    const next = computePlayerPanelMinPx({
      containerWidth,
      leftRequiredPx: measuredLeftPx,
      rightRequiredPx: measuredRightPx,
    });
    setPanelMinPx((prev) =>
      prev.leftMinPx === next.leftMinPx && prev.rightMinPx === next.rightMinPx
        ? prev
        : next
    );
  }, []);

  useLayoutEffect(() => {
    syncPanelMinBounds();
  }, [
    syncPanelMinBounds,
    chromeHidden,
    rightPanelCollapsed,
    episode.mediaType,
    episode.platform,
    episode.isOffline,
    downloadJob?.status,
    notes.length,
  ]);

  useEffect(() => {
    const el = resizableContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncPanelMinBounds();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncPanelMinBounds]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !el.textTracks) return;
    const hideNativeTracks = () => {
      for (let i = 0; i < el.textTracks.length; i++) {
        el.textTracks[i].mode = "disabled";
      }
    };
    hideNativeTracks();
    el.textTracks.addEventListener?.("addtrack", hideNativeTracks);
    return () => {
      el.textTracks.removeEventListener?.("addtrack", hideNativeTracks);
    };
  }, [videoRef, videoStreamUrl]);

  function handleStartFloatingPipDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || pipMode !== "floating") return;
    if ((event.target as HTMLElement)?.closest("button")) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = floatingPipOffset.x;
    const originY = floatingPipOffset.y;

    const onMove = (moveEvent: PointerEvent) => {
      setFloatingPipOffset({
        x: originX + (moveEvent.clientX - startX),
        y: originY + (moveEvent.clientY - startY),
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  const activeSubtitlePos = dragSubtitlePos ?? {
    x: subtitleOverlayX,
    y: subtitleOverlayY,
  };

  function handleStartSubtitleDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.stopPropagation();

    const boxRect = videoBoxRef.current?.getBoundingClientRect();
    const subRect = subtitleOverlayRef.current?.getBoundingClientRect();
    const boxW = Math.max(1, boxRect?.width ?? 640);
    const boxH = Math.max(1, boxRect?.height ?? 360);
    const halfW = (subRect?.width ?? 220) / 2;
    const halfH = (subRect?.height ?? 48) / 2;
    const minX = Math.min(50, Math.max(8, (halfW / boxW) * 100 + 2));
    const maxX = Math.max(50, 100 - minX);
    const minY = Math.min(50, Math.max(10, (halfH / boxH) * 100 + 4));
    const maxY = Math.max(50, Math.min(94, 100 - (halfH / boxH) * 100 - 3));

    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startX = activeSubtitlePos.x;
    const startY = activeSubtitlePos.y;
    let latestX = startX;
    let latestY = startY;
    let hasMoved = false;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startClientX;
      const dy = moveEvent.clientY - startClientY;
      if (!hasMoved) {
        if (Math.hypot(dx, dy) < 3) return;
        hasMoved = true;
        setIsDraggingSubtitle(true);
      }
      const dxPct = (dx / boxW) * 100;
      const dyPct = (dy / boxH) * 100;
      latestX = Math.max(minX, Math.min(maxX, startX + dxPct));
      latestY = Math.max(minY, Math.min(maxY, startY + dyPct));
      setDragSubtitlePos({ x: latestX, y: latestY });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (hasMoved) {
        setIsDraggingSubtitle(false);
        const committedX = Math.round(latestX * 10) / 10;
        const committedY = Math.round(latestY * 10) / 10;
        onSubtitleOverlayPosChange?.(committedX, committedY);
        setDragSubtitlePos(null);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  const meta = getPlatformMeta(episode.platform);
  const hasVideoSource =
    episode.mediaType === "video" || Boolean(episode.videoUrl);
  const showVideo = hasVideoSource && !audioOnly;
  const canBilingual = episode.transcript.length > 0;
  const hasUntranslated = episode.transcript.some((s) => !s.zh?.trim());

  function handleStartStageDrag(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const containerWidth =
      stageContainerRef.current?.getBoundingClientRect().width ?? 640;
    const startX = event.clientX;
    const startY = event.clientY;
    const startPct = videoScalePct;
    setIsDraggingStage(true);

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      const dominantDelta = Math.abs(dx) >= Math.abs(dy) ? dx : dy * (16 / 9);
      const nextPct = Math.round(
        Math.max(45, Math.min(100, startPct + (dominantDelta / containerWidth) * 100))
      );
      setVideoScalePct(nextPct);
    };

    const onUp = () => {
      setIsDraggingStage(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function handleToggleFullscreen() {
    const target = videoBoxRef.current ?? videoRef.current;
    if (!target) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
    } else {
      void target.requestFullscreen?.();
    }
  }

  const activeSegIdx =
    episode.transcript.length > 0
      ? (() => {
          for (let i = episode.transcript.length - 1; i >= 0; i--) {
            if (episode.positionSec >= episode.transcript[i].start) return i;
          }
          return 0;
        })()
      : -1;
  const activeSeg = activeSegIdx >= 0 ? episode.transcript[activeSegIdx] : null;
  const nextSeg =
    activeSegIdx >= 0 && activeSegIdx + 1 < episode.transcript.length
      ? episode.transcript[activeSegIdx + 1]
      : null;

  const fontClass = subtitleFontFamily === "lxgw" ? "arbok-font-lxgw" : "";
  const overlayStyleClass =
    videoSubtitleStyle === "outline"
      ? "arbok-sub-overlay-outline"
      : videoSubtitleStyle === "none"
        ? "arbok-sub-overlay-none"
        : "arbok-sub-overlay-translucent";
  const overlayZhScale = normalizeSubtitleFontPct(subtitleZhFontSize) / 100;
  const overlayOrigScale = normalizeSubtitleFontPct(subtitleOrigFontSize) / 100;
  const listZhPx = computeListFontPx(subtitleZhFontSize, "zh");
  const listOrigPx = computeListFontPx(subtitleOrigFontSize, "orig");

  useEffect(() => {
    if (!autoScroll || rightTab !== "subtitles" || !activeRowRef.current) return;
    const viewport = subViewportRef.current;
    const row = activeRowRef.current;
    if (viewport && typeof viewport.scrollTo === "function") {
      const vpRect = viewport.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const centeredTop =
        viewport.scrollTop +
        (rowRect.top - vpRect.top) -
        vpRect.height / 2 +
        rowRect.height / 2;
      viewport.scrollTo({
        top: Math.max(0, centeredTop),
        behavior: "smooth",
      });
    } else {
      row.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [activeSeg?.id, autoScroll, rightTab]);

  function openNoteEditor(segId: number) {
    const existing = notes.find((n) => n.segId === segId);
    setNoteDraft(existing?.body ?? "");
    setEditingSegId(segId);
  }

  function submitInlineNote(segId: number) {
    if (!noteDraft.trim()) return;
    onSaveNote(episode.id, segId, noteDraft.trim());
    setEditingSegId(null);
    setNoteDraft("");
  }

  async function handleChatSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = chatDraft.trim();
    if (!prompt) return;
    setChatDraft("");
    await onSendChat(episode.id, prompt);
  }

  function renderInlineChatTokens(text: string, keyPrefix: string) {
    const tokenRe =
      /(\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]|\*\*[^*\n]+?\*\*|`[^`\n]+?`)/g;
    const tokens = text.split(tokenRe);
    return tokens.map((token, index) => {
      if (!token) return null;
      const tsMatch = token.match(/^\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]$/);
      if (tsMatch) {
        const hrs = tsMatch[1] ? Number(tsMatch[1]) : 0;
        const mins = Number(tsMatch[2]);
        const secs = Number(tsMatch[3]);
        const totalSec = hrs * 3600 + mins * 60 + secs;
        const label = tsMatch[1]
          ? `${tsMatch[1]}:${tsMatch[2].padStart(2, "0")}:${tsMatch[3]}`
          : `${tsMatch[2].padStart(2, "0")}:${tsMatch[3]}`;
        return (
          <Button
            key={`${keyPrefix}-ts-${index}-${label}`}
            className="tabular-nums mx-0.5 inline-flex h-5 rounded px-1.5 text-[11px] font-semibold align-baseline"
            style={{
              color: "var(--arbok-accent-text)",
              background: "var(--arbok-accent-soft)",
              borderColor: "var(--arbok-accent-border)",
            }}
            onClick={() => onSeek(totalSec, true)}
          >
            跳转 {label}
          </Button>
        );
      }
      if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
        return (
          <strong
            key={`${keyPrefix}-b-${index}`}
            className="font-semibold text-[var(--ui-foreground)]"
          >
            {renderInlineChatTokens(token.slice(2, -2), `${keyPrefix}-b-${index}`)}
          </strong>
        );
      }
      if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
        return (
          <code
            key={`${keyPrefix}-c-${index}`}
            className="rounded bg-[var(--arbok-surface)] px-1 py-0.5 font-mono text-[12px]"
          >
            {token.slice(1, -1)}
          </code>
        );
      }
      return <Fragment key={`${keyPrefix}-t-${index}`}>{token}</Fragment>;
    });
  }

  function renderChatContent(content: string) {
    // Normalize single-paragraph numbered lists (e.g. "主要有五道坎： 1. ... 2. ...") onto separate lines.
    const normalized = content
      .replace(/\r\n/g, "\n")
      .replace(/([。！？：:；;\])\s])(\s*)(\d{1,2}\.\s+)/g, (full, prev, _sp, num) => {
        if (prev === "\n") return full;
        return `${prev}\n${num}`;
      });

    const rawLines = normalized.split("\n");
    const blocks: Array<
      | { kind: "heading"; text: string }
      | { kind: "ordered"; marker: string; text: string }
      | { kind: "bullet"; text: string }
      | { kind: "paragraph"; text: string }
    > = [];

    for (const rawLine of rawLines) {
      const line = rawLine.trim();
      if (!line) continue;

      const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        blocks.push({ kind: "heading", text: headingMatch[1].trim() });
        continue;
      }

      const orderedMatch = line.match(/^(\d{1,2})[.、)]\s+(.+)$/);
      if (orderedMatch) {
        blocks.push({
          kind: "ordered",
          marker: `${orderedMatch[1]}.`,
          text: orderedMatch[2].trim(),
        });
        continue;
      }

      const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
      if (bulletMatch) {
        blocks.push({ kind: "bullet", text: bulletMatch[1].trim() });
        continue;
      }

      blocks.push({ kind: "paragraph", text: line });
    }

    if (blocks.length === 0) {
      return renderInlineChatTokens(content, "raw");
    }

    return (
      <div className="flex flex-col gap-2">
        {blocks.map((block, idx) => {
          if (block.kind === "heading") {
            return (
              <div
                key={`h-${idx}`}
                className="pt-1 text-[13.5px] font-semibold text-[var(--ui-foreground)]"
              >
                {renderInlineChatTokens(block.text, `h-${idx}`)}
              </div>
            );
          }
          if (block.kind === "ordered") {
            return (
              <div key={`ol-${idx}`} className="flex items-start gap-2 leading-relaxed">
                <span
                  className="tabular-nums mt-0.5 shrink-0 font-semibold"
                  style={{ color: "var(--arbok-accent-text)" }}
                >
                  {block.marker}
                </span>
                <div className="min-w-0 flex-1 break-words">
                  {renderInlineChatTokens(block.text, `ol-${idx}`)}
                </div>
              </div>
            );
          }
          if (block.kind === "bullet") {
            return (
              <div key={`ul-${idx}`} className="flex items-start gap-2 leading-relaxed">
                <span
                  className="mt-2 size-1.5 shrink-0 rounded-full"
                  style={{ background: "var(--arbok-accent-text)" }}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1 break-words">
                  {renderInlineChatTokens(block.text, `ul-${idx}`)}
                </div>
              </div>
            );
          }
          return (
            <p key={`p-${idx}`} className="leading-relaxed break-words">
              {renderInlineChatTokens(block.text, `p-${idx}`)}
            </p>
          );
        })}
      </div>
    );
  }

  function renderDescriptionContent(text: string) {
    const tokenRe = /(https?:\/\/[^\s<>()]+|\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)/g;
    const parts = text.split(tokenRe);
    return parts.map((part, idx) => {
      if (/^https?:\/\//.test(part)) {
        return (
          <a
            key={`${idx}-url`}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all underline underline-offset-2 hover:opacity-80"
            style={{ color: "var(--arbok-accent-text)" }}
          >
            {part}
          </a>
        );
      }
      const tsMatch = part.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
      if (tsMatch) {
        const hrs = tsMatch[1] ? Number(tsMatch[1]) : 0;
        const mins = Number(tsMatch[2]);
        const secs = Number(tsMatch[3]);
        const totalSec = hrs * 3600 + mins * 60 + secs;
        if (totalSec <= episode.durationSec + 60) {
          return (
            <Button
              key={`${idx}-ts-${part}`}
              className="tabular-nums mx-0.5 inline-flex h-5 rounded px-1.5 text-[11px] font-semibold"
              style={{
                color: "var(--arbok-accent-text)",
                background: "var(--arbok-accent-soft)",
                borderColor: "var(--arbok-accent-border)",
              }}
              onClick={() => onSeek(totalSec, true)}
            >
              {part}
            </Button>
          );
        }
      }
      return <Fragment key={`${idx}-txt`}>{part}</Fragment>;
    });
  }

  const rawDescription =
    episode.description?.trim() ||
    episode.guide?.tldr?.trim() ||
    episode.subtitle?.trim() ||
    "";
  const descViewMode = descModeByEp[episode.id] ?? "orig";
  const googleTranslatedDesc = descGoogleCache[episode.id];
  const displayedDescription =
    descViewMode === "google" && googleTranslatedDesc
      ? googleTranslatedDesc
      : rawDescription;
  const isLongDescription =
    displayedDescription.length > 260 ||
    displayedDescription.split("\n").length > 5;

  async function handleGoogleTranslateDescription() {
    if (!rawDescription) return;
    setDescTranslateError(null);
    if (descGoogleCache[episode.id]) {
      setDescModeByEp((prev) => ({ ...prev, [episode.id]: "google" }));
      return;
    }
    if (process.env.NODE_ENV === "test") {
      setDescGoogleCache((prev) => ({
        ...prev,
        [episode.id]: `[谷歌翻译] ${rawDescription}`,
      }));
      setDescModeByEp((prev) => ({ ...prev, [episode.id]: "google" }));
      return;
    }
    try {
      const res = await fetch("/api/translate/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: rawDescription, targetLang: "zh-CN" }),
      });
      const data = (await res.json()) as {
        translatedText?: string;
        error?: string;
      };
      if (!res.ok || !data.translatedText) {
        setDescTranslateError(data.error ?? "谷歌翻译失败，请检查代理连接");
        return;
      }
      setDescGoogleCache((prev) => ({
        ...prev,
        [episode.id]: data.translatedText!,
      }));
      setDescModeByEp((prev) => ({ ...prev, [episode.id]: "google" }));
    } catch {
      setDescTranslateError("谷歌翻译网络请求失败，请检查代理连接");
    }
  }

  const isAsrRunning =
    asrJob?.status === "downloading" ||
    asrJob?.status === "splitting" ||
    asrJob?.status === "transcribing";

  return (
    <div
      ref={resizableContainerRef}
      className={
        chromeHidden
          ? "pointer-events-none flex h-full w-full min-h-0 flex-1"
          : "flex h-full w-full min-h-0 flex-1"
      }
    >
      <Resizable
        controller={resizableController}
        onLayoutChange={(layout, details) => {
          if (
            shouldCancelWorkbenchDrag(
              layout,
              details.reason,
              rightPanelCollapsed
            )
          ) {
            details.cancel();
            return;
          }
          const rightSize = layout[1] ?? 36;
          setRightPanelCollapsed(rightSize <= 0.5);
        }}
        className={
          chromeHidden
            ? "arbok-resizable pointer-events-none flex h-full w-full min-h-0 flex-1 border-0 bg-transparent"
            : "arbok-resizable flex h-full w-full min-h-0 flex-1"
        }
      >
        <ResizablePanel
          id="player-stage"
          defaultSize={64}
          minSize={`${panelMinPx.leftMinPx}px`}
          data-min-px={panelMinPx.leftMinPx}
          className={
            chromeHidden
              ? "pointer-events-none flex h-full flex-col bg-transparent"
              : "flex h-full flex-col bg-[var(--ui-background)]"
          }
        >
        {!chromeHidden && (
          <div
            className={`arbok-drag-region flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] pr-4 ${
              sidebarCollapsed ? "pl-20" : "pl-4"
            }`}
          >
          <div className="flex items-center gap-1.5">
            {sidebarCollapsed && (
              <Button
                aria-label="展开侧边栏"
                className="border-transparent bg-transparent"
                onClick={onToggleSidebar}
              >
                <PanelLeftIcon className="size-4" aria-hidden="true" />
              </Button>
            )}
            <Button
              className="shrink-0 whitespace-nowrap border-transparent bg-transparent"
              onClick={onBack}
            >
              <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
              <span>返回列表</span>
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="rounded px-2 py-0.5 text-[11px] font-semibold"
              style={{ color: meta.fg, background: meta.bg }}
            >
              {meta.label}
            </span>
            <span className="max-w-[160px] truncate text-xs font-medium text-[var(--ui-muted-foreground)]">
              {episode.channel}
            </span>
            {showYoutubeSubscribeButton && episode.platform === "youtube" && (
              <a
                href={youtubeChannelUrl || episode.pageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-6 items-center gap-1 rounded-full bg-[#dc2626] px-2.5 text-[11px] font-medium text-white transition-opacity hover:opacity-90"
              >
                <span>{getUiCopy(uiLanguage).ytSubscribeAction}</span>
                <ExternalLinkIcon className="size-3" aria-hidden="true" />
              </a>
            )}
            {onPlayEpisode &&
              onMoveQueueItem &&
              onRemoveQueueItem &&
              onClearQueue &&
              onAddToQueue && (
                <PlayQueuePopover
                  queueIds={playQueue}
                  episodes={allEpisodes}
                  currentEpisodeId={episode.id}
                  onPlayEpisode={onPlayEpisode}
                  onMoveItem={onMoveQueueItem}
                  onRemoveItem={onRemoveQueueItem}
                  onClearQueue={onClearQueue}
                  onAddEpisode={onAddToQueue}
                  side="bottom"
                />
              )}
            {rightPanelCollapsed && (
              <Button
                aria-label="展开右侧字幕栏"
                title="展开右侧字幕栏"
                className="size-8 shrink-0 border-transparent bg-transparent p-0"
                onClick={() => {
                  resizableController.expand("player-workbench");
                  setRightPanelCollapsed(false);
                }}
              >
                <PanelRightOpenIcon className="size-4" aria-hidden="true" />
              </Button>
            )}
          </div>
          </div>
        )}

        <ScrollArea
          className={
            chromeHidden
              ? "arbok-scroll pointer-events-none min-h-0 flex-1 border-0 bg-transparent"
              : "arbok-scroll min-h-0 flex-1"
          }
        >
          <ScrollAreaViewport
            role="region"
            aria-label="媒体播放区"
            className={chromeHidden ? "pointer-events-none" : undefined}
          >
            <ScrollAreaContent
              className={
                chromeHidden
                  ? "pointer-events-none flex w-full flex-col justify-center p-0"
                  : "flex w-full flex-col justify-center px-5 py-4"
              }
            >
              {showVideo ? (
                (() => {
                  const isPip = pipActive && pipMode !== "none";

                  const videoStageNode = (
                    <div
                      key="persistent-video-stage"
                      ref={stageContainerRef}
                      data-testid={isPip ? "pip-stage" : "video-stage"}
                      className={
                        pipMode === "desktop" && pipActive
                          ? "pointer-events-auto fixed inset-0 z-50 flex h-screen w-screen items-center justify-center bg-[#18181b] p-2.5"
                          : pipMode === "document" && pipActive
                            ? "pointer-events-auto flex h-screen w-screen items-center justify-center bg-[#18181b] p-2"
                            : pipMode === "floating" && pipActive
                              ? `pointer-events-auto fixed right-5 ${
                                  chromeHidden ? "bottom-[84px]" : "bottom-5"
                                } z-[70] w-[420px] max-w-[calc(100vw-2rem)] rounded-2xl bg-[#18181b] p-1.5 shadow-2xl ring-1 ring-white/15`
                              : "flex w-full flex-col items-center"
                      }
                      style={
                        pipMode === "floating" && pipActive
                          ? {
                              transform: `translate3d(${floatingPipOffset.x}px, ${floatingPipOffset.y}px, 0)`,
                            }
                          : undefined
                      }
                    >
                      <div
                        ref={videoBoxRef}
                        className={
                          isPip
                            ? "group/stage group/pip relative flex aspect-video h-full w-full flex-col justify-between overflow-hidden rounded-xl p-3 text-white shadow-xl"
                            : "group/stage relative flex aspect-video flex-col justify-between overflow-hidden rounded-2xl p-4 text-white shadow-xl transition-[width] duration-75"
                        }
                        style={{
                          width: isPip ? "100%" : `${videoScalePct}%`,
                          background:
                            youtubeVideoId || videoStreamUrl
                              ? "#09090b"
                              : episode.gradient,
                        }}
                      >
                        {youtubeVideoId ? (
                          <YouTubeHdPlayer
                            ref={ytPlayerRef}
                            videoId={youtubeVideoId}
                            initialTimeSec={episode.positionSec}
                            isPlaying={isPlaying}
                            playbackRate={playbackRate}
                            volume={volume}
                            preferredQuality={videoQuality}
                            onTimeUpdate={onYouTubeTimeUpdate}
                            onDurationReady={onYouTubeDurationReady}
                            onPlayingChange={onYouTubePlayingChange}
                            onBufferingChange={onYouTubeBufferingChange}
                            onActualQualityChange={onYouTubeActualQualityChange}
                            onEnded={onYouTubeEnded}
                            onEmbedUnavailable={onYouTubeEmbedUnavailable}
                          />
                        ) : (
                          videoStreamUrl && (
                            <video
                              ref={videoRef}
                              src={youtubeFallbackHlsUrl ? undefined : videoStreamUrl}
                              poster={episode.coverUrl}
                              playsInline
                              preload="metadata"
                              className="absolute inset-0 h-full w-full bg-black object-contain"
                              onClick={onTogglePlay}
                              onTimeUpdate={onVideoTimeUpdate}
                              onLoadedMetadata={(e) => {
                                const tracks = e.currentTarget.textTracks;
                                if (tracks) {
                                  for (let i = 0; i < tracks.length; i++) {
                                    tracks[i].mode = "disabled";
                                  }
                                }
                                onVideoLoadedMetadata();
                              }}
                              onWaiting={onVideoWaiting}
                              onCanPlay={onVideoCanPlay}
                              onPlaying={onVideoCanPlay}
                              onEnded={onVideoEnded}
                              onError={(e) => {
                                if (isHlsHandledError(e.nativeEvent)) return;
                                onVideoError();
                              }}
                            />
                          )
                        )}

                        {isPip ? (
                          <div
                            onPointerDown={handleStartFloatingPipDrag}
                            className={`arbok-pip-drag-region pointer-events-auto relative z-30 flex items-center justify-between gap-2 rounded-lg bg-black/65 px-2.5 py-1.5 backdrop-blur-md transition-opacity ${
                              pipMode === "floating"
                                ? "cursor-move opacity-95"
                                : "opacity-0 group-hover/pip:opacity-100 focus-within:opacity-100"
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-white/95">
                              {episode.title}
                            </span>
                            <div className="arbok-pip-no-drag flex shrink-0 items-center gap-1">
                              <Button
                                aria-label="画中画快退 15 秒"
                                className="size-6 rounded-full border-transparent bg-transparent p-0 text-white hover:bg-white/15"
                                onClick={() => onSkip(-15)}
                              >
                                <RotateCcwIcon className="size-3" aria-hidden="true" />
                              </Button>
                              <Button
                                aria-label={isPlaying ? "画中画暂停" : "画中画播放"}
                                className="size-6 rounded-full border-transparent bg-white/15 p-0 text-white hover:bg-white/25"
                                onClick={onTogglePlay}
                              >
                                {isPlaying ? (
                                  <PauseIcon className="size-3" aria-hidden="true" />
                                ) : (
                                  <PlayIcon className="size-3 translate-x-[0.5px]" aria-hidden="true" />
                                )}
                              </Button>
                              <Button
                                aria-label="画中画快进 15 秒"
                                className="size-6 rounded-full border-transparent bg-transparent p-0 text-white hover:bg-white/15"
                                onClick={() => onSkip(15)}
                              >
                                <RotateCwIcon className="size-3" aria-hidden="true" />
                              </Button>
                              {canBilingual && (
                                <Button
                                  aria-label="画中画切换字幕"
                                  className="h-6 rounded-full border-transparent bg-transparent px-1.5 text-[10px] font-medium text-white hover:bg-white/15"
                                  onClick={() => {
                                    const nextMode: SubtitleMode =
                                      subtitleMode === "bilingual"
                                        ? "zh"
                                        : subtitleMode === "zh"
                                          ? "orig"
                                          : subtitleMode === "orig"
                                            ? "none"
                                            : "bilingual";
                                    onSubtitleModeChange(nextMode);
                                  }}
                                >
                                  {subtitleMode === "bilingual"
                                    ? "双语"
                                    : subtitleMode === "zh"
                                      ? "中"
                                      : subtitleMode === "orig"
                                        ? "原"
                                        : "关"}
                                </Button>
                              )}
                              {chromeHidden && onReturnToPlayer && (
                                <Button
                                  aria-label="回到播放页"
                                  title="回到播放页"
                                  className="size-6 rounded-full border-transparent bg-transparent p-0 text-white hover:bg-white/20"
                                  onClick={onReturnToPlayer}
                                >
                                  <Maximize2Icon className="size-3" aria-hidden="true" />
                                </Button>
                              )}
                              <Button
                                aria-label="退出画中画"
                                title="退出画中画 (Esc)"
                                className="size-6 rounded-full border-transparent bg-transparent p-0 text-white hover:bg-white/20"
                                onClick={() => onTogglePip?.(false)}
                              >
                                <Minimize2Icon className="size-3" aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            {ttsDubbingEnabled && (
                              <div className="pointer-events-none relative z-10 flex items-center gap-1.5">
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md">
                                  <span
                                    className={`size-1.5 rounded-full ${
                                      ttsDubbingStatus === "catching_up"
                                        ? "bg-amber-400 animate-pulse"
                                        : "bg-sky-400 animate-pulse"
                                    }`}
                                  />
                                  {ttsDubbingStatus === "catching_up"
                                    ? "中文播报追赶中 · 已暂停视频等待同步"
                                    : "中文 TTS 播报中"}
                                </span>
                              </div>
                            )}
                            <VideoOverlayControls
                              platform={episode.platform}
                              isYoutube={Boolean(youtubeVideoId)}
                              subtitleMode={subtitleMode}
                              subtitleZhFontSize={subtitleZhFontSize}
                              subtitleOrigFontSize={subtitleOrigFontSize}
                              videoSubtitleStyle={videoSubtitleStyle}
                              videoQuality={videoQuality}
                              actualQuality={actualQuality}
                              isOffline={episode.isOffline}
                              onSubtitleModeChange={onSubtitleModeChange}
                              onSubtitleZhFontSizeChange={(v) =>
                                onSubtitleZhFontSizeChange?.(v)
                              }
                              onSubtitleOrigFontSizeChange={(v) =>
                                onSubtitleOrigFontSizeChange?.(v)
                              }
                              onVideoSubtitleStyleChange={(s) =>
                                onVideoSubtitleStyleChange?.(s)
                              }
                              onResetSubtitleOverlay={() => {
                                setDragSubtitlePos(null);
                                onResetSubtitleOverlay?.();
                              }}
                              onOpenSubtitleSettings={() =>
                                onOpenSubtitleSettings?.()
                              }
                              onSwitchOriginalAudio={
                                youtubeVideoId
                                  ? () =>
                                      ytPlayerRef.current?.switchToOriginalAudioTrack()
                                  : undefined
                              }
                              onVideoQualityChange={onVideoQualityChange}
                              onCacheLocalPlayback={
                                episode.platform !== "local"
                                  ? () => onToggleOffline(episode.id)
                                  : undefined
                              }
                              onTogglePip={
                                onTogglePip ? () => onTogglePip(true) : undefined
                              }
                              onToggleFullscreen={handleToggleFullscreen}
                            />
                          </>
                        )}

                        {!youtubeVideoId && !videoStreamUrl && (
                          <div className="relative z-10 flex flex-col items-center gap-2 text-center">
                            <div className="text-xl font-bold tracking-tight">
                              {episode.coverLabel}
                            </div>
                            <div className="text-xs text-white/85">
                              {isBuffering
                                ? "正在加载音频流…"
                                : isPlaying
                                  ? "播放中 · 点击右侧任意字幕可毫秒级跳转"
                                  : "已暂停 · 按 Space 开始播放"}
                            </div>
                            <EqualizerBars playing={isPlaying} />
                          </div>
                        )}

                        {isDraggingSubtitle && (
                          <div
                            aria-hidden="true"
                            className="fixed inset-0 z-40 cursor-grabbing"
                          />
                        )}

                        {subtitleMode !== "none" &&
                          activeSeg &&
                          ((canBilingual && subtitleMode !== "orig" && activeSeg.zh) ||
                            subtitleMode !== "zh") && (
                            <div
                              className="arbok-video-sub-layer"
                              style={
                                {
                                  "--sub-scale": String(overlayZhScale),
                                  "--sub-orig-scale": String(overlayOrigScale),
                                } as React.CSSProperties
                              }
                            >
                              <div
                                ref={subtitleOverlayRef}
                                data-testid="video-subtitle-overlay"
                                title="按住拖动可自由移动字幕位置，双击恢复默认位置"
                                onPointerDown={handleStartSubtitleDrag}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  setDragSubtitlePos(null);
                                  onSubtitleOverlayPosChange?.(50, 84);
                                }}
                                className={`pointer-events-auto absolute w-max max-w-[92%] touch-none select-none text-center text-white antialiased transition-shadow ${overlayStyleClass} ${fontClass} ${
                                  isDraggingSubtitle
                                    ? "cursor-grabbing ring-2 ring-sky-400/85"
                                    : "cursor-grab hover:ring-1 hover:ring-white/45"
                                }`}
                                style={{
                                  left: `${activeSubtitlePos.x}%`,
                                  top: `${activeSubtitlePos.y}%`,
                                  transform: "translate(-50%, -50%)",
                                }}
                              >
                                {canBilingual &&
                                  subtitleMode !== "orig" &&
                                  activeSeg.zh && (
                                    <div className="arbok-video-sub-zh line-clamp-2 font-semibold text-white">
                                      {activeSeg.zh}
                                    </div>
                                  )}
                                {(!canBilingual ||
                                  !activeSeg.zh ||
                                  subtitleMode !== "zh") && (
                                  <div
                                    translate="no"
                                    className={`arbok-video-sub-orig notranslate line-clamp-2 ${
                                      canBilingual &&
                                      activeSeg.zh &&
                                      subtitleMode === "bilingual"
                                        ? "text-white/[0.88]"
                                        : "font-medium text-white"
                                    }`}
                                  >
                                    {activeSeg.orig}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                        {!isPip && (
                          /* Pointer drag handle for free resizing of the video stage */
                          <div
                            aria-hidden="true"
                            title="拖拽拉伸或缩小播放器画面（双击恢复 100%）"
                            onPointerDown={handleStartStageDrag}
                            onDoubleClick={() => setVideoScalePct(100)}
                            className={`absolute right-1.5 bottom-1.5 z-20 flex size-6 cursor-nwse-resize items-end justify-end rounded-md p-1 transition-opacity ${
                              isDraggingStage
                                ? "bg-white/25 opacity-100"
                                : "opacity-55 hover:bg-white/20 hover:opacity-100"
                            }`}
                          >
                            <span className="block size-2.5 border-r-2 border-b-2 border-white/90" />
                          </div>
                        )}
                      </div>
                    </div>
                  );

                  if (pipActive && pipMode === "document" && docPipContainer) {
                    return (
                      <>
                        {createPortal(videoStageNode, docPipContainer)}
                        <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--ui-border)] bg-[var(--arbok-surface)] p-6 text-center">
                          <PictureInPicture2Icon
                            className="size-8 text-[var(--arbok-accent-text)]"
                            aria-hidden="true"
                          />
                          <div className="text-sm font-semibold text-[var(--ui-foreground)]">
                            正在画中画浮窗中播放
                          </div>
                          <Button
                            data-variant="solid"
                            onClick={() => onTogglePip?.(false)}
                          >
                            退出画中画并回到主窗口
                          </Button>
                        </div>
                      </>
                    );
                  }

                  return (
                    <>
                      {!chromeHidden && pipActive && pipMode === "floating" && (
                        <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--ui-border)] bg-[var(--arbok-surface)] p-6 text-center">
                          <PictureInPicture2Icon
                            className="size-8 text-[var(--arbok-accent-text)]"
                            aria-hidden="true"
                          />
                          <div className="text-sm font-semibold text-[var(--ui-foreground)]">
                            已开启右下角画中画浮窗（可拖动，支持中英字幕）
                          </div>
                          <Button
                            data-variant="solid"
                            onClick={() => onTogglePip?.(false)}
                          >
                            退出画中画
                          </Button>
                        </div>
                      )}
                      {videoStageNode}
                    </>
                  );
                })()
              ) : (
                <div className="flex flex-col items-center py-3">
                  <div
                    className="relative flex size-56 flex-col items-center justify-center overflow-hidden rounded-2xl p-5 text-center text-white shadow-xl"
                    style={{ background: episode.gradient }}
                  >
                    {episode.coverUrl ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={episode.coverUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent" />
                        <div className="relative z-10 mt-auto flex flex-col items-center gap-1.5">
                          <span className="rounded-full bg-black/55 px-2.5 py-0.5 text-[10px] font-medium backdrop-blur-md">
                            {isBuffering
                              ? "缓冲中…"
                              : episode.mediaType === "video"
                                ? "纯音频模式"
                                : meta.label}
                          </span>
                          <EqualizerBars playing={isPlaying} />
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-[11px] tracking-widest uppercase text-white/80">
                          {isBuffering
                            ? "缓冲中…"
                            : episode.mediaType === "video"
                              ? "纯音频模式"
                              : meta.label}
                        </div>
                        <div className="mt-1.5 text-2xl font-bold tracking-tight">
                          {episode.coverLabel}
                        </div>
                        <div className="mt-4">
                          <EqualizerBars playing={isPlaying} />
                        </div>
                      </>
                    )}
                  </div>

                  {subtitleMode !== "none" && subtitleShowNextAudioLine && activeSeg && (
                    <div
                      className={`mt-4 w-full max-w-xl rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] px-4 py-3 text-center ${fontClass}`}
                    >
                      <div className="text-[11px] font-medium text-[var(--arbok-accent-text)]">
                        当前字幕
                      </div>
                      {subtitleMode !== "orig" && activeSeg.zh && listZhPx > 0 && (
                        <div
                          className="mt-1 font-medium leading-snug text-[var(--ui-foreground)]"
                          style={{ fontSize: `${listZhPx}px` }}
                        >
                          {activeSeg.zh}
                        </div>
                      )}
                      {(!activeSeg.zh || subtitleMode !== "zh") && listOrigPx > 0 && (
                        <div
                          translate="no"
                          className="notranslate mt-0.5 leading-relaxed text-[var(--ui-muted-foreground)]"
                          style={{ fontSize: `${listOrigPx}px` }}
                        >
                          {activeSeg.orig}
                        </div>
                      )}

                      {nextSeg && (
                        <div className="mt-2.5 border-t border-[var(--ui-border)] pt-2 opacity-65">
                          <div className="text-[10px] font-medium text-[var(--ui-muted-foreground)]">
                            下一句预告 · {formatTime(nextSeg.start)}
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                            {subtitleMode !== "orig" && nextSeg.zh
                              ? nextSeg.zh
                              : nextSeg.orig}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!chromeHidden && (
                <div>
              {isDemoPlaceholder && (
                <div
                  role="status"
                  className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-accent-soft)] px-3.5 py-2.5 text-xs text-[var(--ui-foreground)]"
                >
                  <span className="leading-relaxed">
                    当前条目为内置界面演示占位卡片（无真实音视频源与完整字幕），请添加真实播客、YouTube 或 B站链接体验真实播放。
                  </span>
                  <Button
                    data-variant="solid"
                    className="shrink-0"
                    onClick={onOpenAddSource}
                  >
                    导入真实内容
                  </Button>
                </div>
              )}

              {mediaError && !isDemoPlaceholder && (
                <div
                  role="alert"
                  className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--ui-border)] bg-[var(--status-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--status-warn-fg)]"
                >
                  <span className="leading-relaxed">{mediaError}</span>
                  <Button className="shrink-0" onClick={onRetryPlayback}>
                    重试播放
                  </Button>
                </div>
              )}

              <div className="mt-5 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h1 className="text-lg font-semibold leading-snug tracking-tight text-[var(--ui-foreground)]">
                    {episode.title}
                  </h1>
                  {(titleZh || episode.titleZh) &&
                    (titleZh || episode.titleZh) !== episode.title && (
                      <p
                        data-testid="episode-title-zh"
                        className="mt-1 text-sm font-normal leading-snug text-[var(--ui-muted-foreground)]"
                      >
                        {titleZh || episode.titleZh}
                      </p>
                    )}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--ui-muted-foreground)]">
                    <span>{episode.date}</span>
                    <span>·</span>
                    <span className="tabular-nums">
                      {formatTime(episode.durationSec)}
                    </span>
                    <span>·</span>
                    <Button
                      className="h-6 border-transparent bg-transparent px-1.5 text-xs"
                      style={{ color: "var(--arbok-accent-text)" }}
                      onClick={() => onCopySourceUrl(episode.pageUrl)}
                    >
                      复制原链接
                    </Button>
                  </div>
                </div>
                <ChapterPopover
                  chapters={episodeChapters}
                  currentSec={episode.positionSec}
                  generating={generatingChapters}
                  canGenerate={episode.transcript.length > 0}
                  onSeek={(sec) => onSeek(sec, isPlaying)}
                  onGenerateChapters={
                    onGenerateChapters
                      ? () => void onGenerateChapters(episode.id)
                      : undefined
                  }
                />
              </div>

              <ChapterTimeline
                positionSec={episode.positionSec}
                durationSec={episode.durationSec}
                chapters={episodeChapters}
                onSeek={(sec) => onSeek(sec, isPlaying)}
              />

              <div
                data-testid="player-controls-bar"
                className="mt-4 flex flex-nowrap items-center justify-between gap-x-2"
              >
                <div
                  ref={controlsLeftRef}
                  className="flex shrink-0 flex-nowrap items-center gap-2"
                >
                  <Select
                    items={SPEED_OPTIONS}
                    value={String(playbackRate)}
                    onValueChange={(next) => {
                      if (next) onPlaybackRateChange(Number(next));
                    }}
                  >
                    <SelectLabel className="sr-only">播放倍速</SelectLabel>
                    <SelectTrigger className="tabular-nums w-[74px] shrink-0">
                      <SelectValue />
                      <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                    </SelectTrigger>
                    <SelectContent>
                      {SPEED_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                          <SelectItemIndicator>
                            <CheckIcon className="size-3.5" aria-hidden="true" />
                          </SelectItemIndicator>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {hasVideoSource ? (
                    <SegmentedControl
                      aria-label="播放模式"
                      value={audioOnly ? "audio" : "video"}
                      onValueChange={(next) => {
                        if (next === "audio") onAudioOnlyChange(true);
                        else if (next === "video") onAudioOnlyChange(false);
                      }}
                      className="shrink-0"
                    >
                      <SegmentedControlIndicator />
                      <SegmentedControlItem value="audio" className="px-2.5 text-xs">
                        音频
                      </SegmentedControlItem>
                      <SegmentedControlItem value="video" className="px-2.5 text-xs">
                        视频
                      </SegmentedControlItem>
                    </SegmentedControl>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="shrink-0 whitespace-nowrap rounded bg-[var(--ui-muted)] px-2 py-1 text-xs text-[var(--ui-muted-foreground)]">
                        {episode.platform === "local"
                          ? "本地离线音频"
                          : matchingVideo
                            ? "正在匹配视频…"
                            : "纯音频播客流"}
                      </span>
                      {(episode.platform === "podcast" ||
                        episode.platform === "xiaoyuzhou") &&
                        onMatchVideo &&
                        !matchingVideo && (
                          <Button
                            aria-label="匹配配套视频"
                            className="h-7 shrink-0 whitespace-nowrap px-2 text-xs"
                            onClick={onMatchVideo}
                          >
                            匹配视频
                          </Button>
                        )}
                    </div>
                  )}
                </div>

                <div
                  ref={controlsCenterRef}
                  className="flex shrink-0 flex-nowrap items-center gap-2"
                >
                  <Button
                    aria-label="快退 15 秒"
                    className="size-9 shrink-0 rounded-full"
                    onClick={() => onSkip(-15)}
                  >
                    <RotateCcwIcon className="size-4" aria-hidden="true" />
                  </Button>
                  <Button
                    data-variant="solid"
                    aria-label={isPlaying ? "暂停播放" : "开始播放"}
                    className="size-11 shrink-0 rounded-full shadow-md"
                    onClick={onTogglePlay}
                  >
                    {isPlaying ? (
                      <PauseIcon className="size-5" aria-hidden="true" />
                    ) : (
                      <PlayIcon className="size-5 translate-x-[1px]" aria-hidden="true" />
                    )}
                  </Button>
                  <Button
                    aria-label="快进 15 秒"
                    className="size-9 shrink-0 rounded-full"
                    onClick={() => onSkip(15)}
                  >
                    <RotateCwIcon className="size-4" aria-hidden="true" />
                  </Button>
                </div>

                <div
                  ref={controlsRightRef}
                  className="flex shrink-0 flex-nowrap items-center gap-1.5"
                >
                  <IconTooltip label="语音播报">
                    <Toggle
                      pressed={ttsDubbingEnabled}
                      aria-label="语音播报"
                      className="size-8 shrink-0 p-0"
                      onPressedChange={onTtsDubbingChange}
                    >
                      <ToggleIcon>
                        <AudioLinesIcon className="size-4" />
                      </ToggleIcon>
                    </Toggle>
                  </IconTooltip>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Volume2Icon
                      className="size-3.5 shrink-0 text-[var(--ui-muted-foreground)]"
                      aria-hidden="true"
                    />
                    <div className="w-16 shrink-0">
                      <Slider
                        className="arbok-compact-slider"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(volume * 100)}
                        onValueChange={(next) => {
                          const val = Array.isArray(next) ? next[0] : next;
                          onVolumeChange(Math.max(0, Math.min(1, val / 100)));
                        }}
                      >
                        <SliderControl>
                          <SliderTrack>
                            <SliderIndicator />
                            <SliderThumb aria-label="播放音量" />
                          </SliderTrack>
                        </SliderControl>
                      </Slider>
                    </div>
                  </div>

                  <IconTooltip label={episode.isStarred ? "取消收藏" : "视频收藏"}>
                    <Toggle
                      pressed={Boolean(episode.isStarred)}
                      aria-label={episode.isStarred ? "取消收藏" : "视频收藏"}
                      className="size-8 shrink-0 p-0"
                      onPressedChange={() => onToggleStarred?.(episode.id)}
                    >
                      <ToggleIcon>
                        <BookmarkIcon
                          className={`size-4 ${
                            episode.isStarred
                              ? "fill-current text-[var(--arbok-settings-icon-active)]"
                              : ""
                          }`}
                        />
                      </ToggleIcon>
                    </Toggle>
                  </IconTooltip>

                  {downloadJob &&
                  (downloadJob.status === "downloading" ||
                    downloadJob.status === "queued" ||
                    downloadJob.status === "paused") ? (
                    <div className="inline-flex shrink-0 flex-nowrap items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--ui-border)] bg-[var(--arbok-surface)] px-2 py-1 text-xs">
                      <span className="tabular-nums font-medium text-[var(--ui-foreground)]">
                        {downloadJob.status === "paused"
                          ? `已暂停 ${downloadJob.progress}%`
                          : downloadJob.status === "queued"
                            ? "排队"
                            : `${downloadJob.progress}%`}
                      </span>
                      {downloadJob.status === "paused" ? (
                        <Button
                          aria-label="继续当前离线下载"
                          className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[11px]"
                          onClick={() => onResumeDownload?.(episode.id)}
                        >
                          继续
                        </Button>
                      ) : (
                        <Button
                          aria-label="暂停当前离线下载"
                          className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[11px]"
                          onClick={() => onPauseDownload?.(episode.id)}
                        >
                          暂停
                        </Button>
                      )}
                      <Button
                        aria-label="取消当前离线下载"
                        className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[11px]"
                        onClick={() => onCancelDownload?.(episode.id)}
                      >
                        取消
                      </Button>
                    </div>
                  ) : (
                    <IconTooltip
                      label={
                        episode.platform === "local"
                          ? "本地离线"
                          : episode.isOffline
                            ? "已离线"
                            : "离线下载"
                      }
                    >
                      <Toggle
                        pressed={episode.isOffline}
                        disabled={episode.platform === "local"}
                        aria-label={
                          episode.platform === "local"
                            ? "本地离线"
                            : episode.isOffline
                              ? "已离线"
                              : "离线下载"
                        }
                        className="size-8 shrink-0 p-0"
                        onPressedChange={() => onToggleOffline(episode.id)}
                      >
                        <ToggleIcon>
                          <DownloadIcon className="size-4" />
                        </ToggleIcon>
                      </Toggle>
                    </IconTooltip>
                  )}

                  <PlayerMoreMenu
                    platform={episode.platform}
                    isRead={Boolean(episode.isRead)}
                    inPlayQueue={playQueue.includes(episode.id)}
                    canUnsubscribe={Boolean(episode.subId && onUnsubscribeChannel)}
                    canGenerateChapters={
                      episode.transcript.length > 0 && Boolean(onGenerateChapters)
                    }
                    onToggleQueue={() => {
                      if (playQueue.includes(episode.id)) {
                        onRemoveQueueItem?.(episode.id);
                      } else {
                        onAddToQueue?.(episode.id);
                      }
                    }}
                    onGrabCurrentQuote={() => {
                      const seg = activeSeg ?? episode.transcript[0];
                      if (!seg) return;
                      onSaveNote(
                        episode.id,
                        seg.id,
                        seg.zh?.trim() || seg.orig
                      );
                      onRightTabChange("notes");
                    }}
                    onToggleRead={() => onToggleRead?.(episode.id)}
                    onOpenExport={onOpenExport}
                    onCopyMarkdown={() => onCopyMarkdown?.()}
                    onOpenExportSubtitles={() => onOpenExportSubtitles?.()}
                    onGenerateChapters={() => {
                      if (onGenerateChapters) {
                        void onGenerateChapters(episode.id);
                      }
                    }}
                    onUnsubscribe={() => {
                      if (episode.subId) {
                        onUnsubscribeChannel?.(episode.subId);
                      }
                    }}
                    onOpenExternal={() => {
                      if (episode.pageUrl && /^https?:\/\//i.test(episode.pageUrl)) {
                        window.open(episode.pageUrl, "_blank", "noopener,noreferrer");
                      }
                    }}
                  />
                </div>
              </div>

              <section
                aria-label={episode.mediaType === "video" ? "视频简介" : "节目简介"}
                className="mt-4 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-4"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-xs font-semibold tracking-wide text-[var(--ui-foreground)]">
                      {episode.mediaType === "video" ? "视频简介" : "节目简介"}
                    </h2>
                    <span className="text-[11px] text-[var(--ui-muted-foreground)]">
                      {episode.channel} · {episode.date}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {rawDescription && (
                      <div className="flex items-center gap-1">
                        <Button
                          data-variant={
                            descViewMode === "google" ? "solid" : undefined
                          }
                          className="h-6 px-2 text-xs"
                          pendingAnnouncement="正在使用谷歌翻译简介"
                          onClick={handleGoogleTranslateDescription}
                        >
                          谷歌翻译
                        </Button>
                        <Button
                          data-variant={
                            descViewMode === "orig" ? "solid" : undefined
                          }
                          className="h-6 px-2 text-xs"
                          onClick={() => {
                            setDescTranslateError(null);
                            setDescModeByEp((prev) => ({
                              ...prev,
                              [episode.id]: "orig",
                            }));
                          }}
                        >
                          原文
                        </Button>
                      </div>
                    )}
                    <span className="hidden text-[11px] text-[var(--ui-muted-foreground)] sm:inline">
                      Space 播放 · C 切双语 · ⌘F 搜字幕
                    </span>
                    {isLongDescription && (
                      <Button
                        className="h-6 border-transparent bg-transparent px-1.5 text-xs"
                        style={{ color: "var(--arbok-accent-text)" }}
                        onClick={() =>
                          setExpandedDescEpId((cur) =>
                            cur === episode.id ? null : episode.id
                          )
                        }
                      >
                        {descExpanded ? "收起简介" : "展开简介"}
                      </Button>
                    )}
                  </div>
                </div>

                {descTranslateError && (
                  <div
                    role="alert"
                    className="mb-2 rounded-lg bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-xs text-[var(--status-warn-fg)]"
                  >
                    {descTranslateError}
                  </div>
                )}

                {displayedDescription ? (
                  <div
                    className={`whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--ui-muted-foreground)] ${
                      !descExpanded && isLongDescription ? "line-clamp-4" : ""
                    }`}
                  >
                    {renderDescriptionContent(displayedDescription)}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ui-muted-foreground)]">
                    <span>
                      {fetchingSubtitles
                        ? "正在从原平台同步视频简介与元数据…"
                        : "暂无原始简介，可在右侧「AI 导读」一键提炼全文摘要与章节时间线。"}
                    </span>
                    {!fetchingSubtitles && (
                      <Button
                        className="h-7 px-2.5 text-xs"
                        onClick={() => onRightTabChange("guide")}
                      >
                        查看 AI 导读
                      </Button>
                    )}
                  </div>
                )}
              </section>
                </div>
              )}
            </ScrollAreaContent>
          </ScrollAreaViewport>
          {!chromeHidden && (
            <ScrollAreaScrollbar orientation="vertical">
              <ScrollAreaThumb />
            </ScrollAreaScrollbar>
          )}
        </ScrollArea>
      </ResizablePanel>

      {!chromeHidden && (
        <ResizableHandle aria-label="调整播放区与阅读区宽度" />
      )}

      {!chromeHidden && (
        <ResizablePanel
          id="player-workbench"
          defaultSize={36}
          minSize={`${panelMinPx.rightMinPx}px`}
          data-min-px={panelMinPx.rightMinPx}
          collapsible
          className="flex h-full flex-col bg-[var(--ui-background)]"
        >
        <Tabs
          value={rightTab}
          onValueChange={(next) => {
            if (
              next === "subtitles" ||
              next === "guide" ||
              next === "chat" ||
              next === "notes"
            ) {
              onRightTabChange(next);
            }
          }}
          className="flex h-full min-h-0 flex-1 flex-col"
        >
          <div
            data-testid="player-workbench-header"
            className="arbok-drag-region flex h-12 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-[var(--ui-border)] px-3"
          >
            <div
              ref={rightTabsListRef}
              className="flex shrink-0 flex-nowrap items-center"
            >
              <TabsList
                aria-label="单集阅读工作台"
                className="shrink-0 flex-nowrap border-b-0"
              >
                <TabsTab
                  value="subtitles"
                  className="shrink-0 whitespace-nowrap px-2.5"
                >
                  字幕
                </TabsTab>
                <TabsTab
                  value="guide"
                  className="shrink-0 whitespace-nowrap px-2.5"
                >
                  AI 导读
                </TabsTab>
                <TabsTab
                  value="chat"
                  className="shrink-0 whitespace-nowrap px-2.5"
                >
                  AI 问答
                </TabsTab>
                <TabsTab
                  value="notes"
                  className="shrink-0 whitespace-nowrap px-2.5"
                >
                  {notes.length > 0 ? `笔记 (${notes.length})` : "笔记"}
                </TabsTab>
              </TabsList>
            </div>

            <div
              ref={rightActionsRef}
              className="flex shrink-0 flex-nowrap items-center gap-1.5"
            >
              <IconTooltip label="导出 MD" side="bottom">
                <Button
                  aria-label="导出 MD"
                  className="size-8 shrink-0 whitespace-nowrap p-0"
                  onClick={onOpenExport}
                >
                  <ShareIcon className="size-3.5" aria-hidden="true" />
                </Button>
              </IconTooltip>
              <IconTooltip label="收起右侧字幕栏" side="bottom">
                <Button
                  aria-label="收起右侧字幕栏"
                  className="size-8 shrink-0 border-transparent bg-transparent p-0"
                  onClick={() => {
                    resizableController.collapse("player-workbench");
                    setRightPanelCollapsed(true);
                  }}
                >
                  <PanelRightCloseIcon className="size-4" aria-hidden="true" />
                </Button>
              </IconTooltip>
            </div>
          </div>

          <TabsPanel
            value="subtitles"
            className="flex min-h-0 flex-1 flex-col p-0"
          >
            {episode.transcript.length === 0 ? (
              <div className="mx-auto my-10 w-full max-w-md rounded-2xl border border-dashed border-[var(--ui-input)] bg-[var(--ui-muted)] p-6 text-center">
                <h2 className="text-[15px] font-semibold text-[var(--ui-foreground)]">
                  {fetchingSubtitles
                    ? "正在拉取完整官方字幕…"
                    : "该单集暂无官方字幕"}
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                  当前引擎：{" "}
                  <strong className="text-[var(--ui-foreground)]">
                    {asrEngine === "cloud"
                      ? "云端 ASR API（支持分片断点重试）"
                      : localAsrModelId?.startsWith("qwen3-asr")
                        ? "本地离线 ASR（Qwen3-ASR 独立子进程）"
                        : "本地离线 ASR（whisper.cpp 独立子进程）"}
                  </strong>
                </p>

                {isAsrRunning && asrJob && (
                  <div className="mt-4 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-3.5 text-left">
                    <Progress value={asrJob.progress} className="arbok-compact-progress">
                      <div className="flex items-center justify-between text-xs">
                        <ProgressLabel className="font-medium text-[var(--ui-foreground)]">
                          {asrJob.message}
                        </ProgressLabel>
                        <ProgressValue className="tabular-nums text-[var(--ui-muted-foreground)]" />
                      </div>
                      <ProgressTrack>
                        <ProgressIndicator />
                      </ProgressTrack>
                    </Progress>
                    <div className="mt-3 flex justify-end">
                      <Button onClick={() => onCancelAsr(episode.id)}>
                        取消转写任务
                      </Button>
                    </div>
                  </div>
                )}

                {asrJob?.status === "failed" && asrJob.error && (
                  <div
                    role="alert"
                    className="mt-4 rounded-lg border border-[var(--ui-border)] bg-[var(--status-warn-bg)] p-3 text-left text-xs leading-relaxed text-[var(--status-warn-fg)]"
                  >
                    {asrJob.error}
                  </div>
                )}

                <div className="mt-4 text-left">
                  <Field name="localAudioPath">
                    <FieldLabel className="text-xs">
                      可选：指定本机音频文件路径（离线直转）
                    </FieldLabel>
                    <Input
                      value={localAudioPath}
                      placeholder="/Users/.../episode.mp3（留空则自动拉取）"
                      onValueChange={setLocalAudioPath}
                    />
                  </Field>
                </div>

                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button
                    data-variant="solid"
                    disabled={isAsrRunning || fetchingSubtitles}
                    pendingAnnouncement="正在转写字幕"
                    onClick={() =>
                      onRunAsr(episode.id, localAudioPath.trim() || undefined)
                    }
                  >
                    {asrJob?.status === "failed"
                      ? asrJob.completedChunks > 0 ? "从断点重试转写" : "重试转写"
                      : "开始转写字幕"}
                  </Button>
                  {!isDemoPlaceholder &&
                    (episode.platform === "youtube" ||
                      episode.platform === "bilibili") && (
                      <Button
                        disabled={fetchingSubtitles || isAsrRunning}
                        pendingAnnouncement="正在拉取官方字幕"
                        onClick={() => onFetchOfficialSubtitles(episode.id, true)}
                      >
                        拉取官方字幕
                      </Button>
                    )}
                  <Button onClick={onOpenAsrSettings}>配置 ASR 引擎</Button>
                  {episode.platform === "youtube" && !isDemoPlaceholder && (
                    <Button onClick={onOpenBiliSettings}>YouTube 账号设置</Button>
                  )}
                  {episode.platform === "bilibili" && (
                    <Button onClick={onOpenBiliSettings}>
                      {biliLoggedIn
                        ? "已登录 B站（管理账号）"
                        : "登录 B站解锁官方 AI 字幕"}
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] px-4 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {canBilingual ? (
                      <>
                        <SegmentedControl
                          aria-label="字幕显示语言"
                          value={subtitleMode}
                          onValueChange={(next) => {
                            if (
                              next === "none" ||
                              next === "bilingual" ||
                              next === "zh" ||
                              next === "orig"
                            ) {
                              onSubtitleModeChange(next);
                            }
                          }}
                        >
                          <SegmentedControlIndicator />
                          <SegmentedControlItem value="none">无</SegmentedControlItem>
                          <SegmentedControlItem value="bilingual">双语</SegmentedControlItem>
                          <SegmentedControlItem value="zh">纯中文</SegmentedControlItem>
                          <SegmentedControlItem value="orig">纯原文</SegmentedControlItem>
                        </SegmentedControl>

                        <Select
                          items={TRANSLATION_PAIR_OPTIONS}
                          value={translationPair}
                          onValueChange={(next) => {
                            if (next) {
                              onTranslationPairChange(next as TranslationPairId);
                            }
                          }}
                        >
                          <SelectLabel className="sr-only">翻译语言方向</SelectLabel>
                          <SelectTrigger className="w-[144px] shrink-0">
                            <SelectValue />
                            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                          </SelectTrigger>
                          <SelectContent>
                            {TRANSLATION_PAIR_OPTIONS.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                                <SelectItemIndicator>
                                  <CheckIcon className="size-3.5" aria-hidden="true" />
                                </SelectItemIndicator>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <IconTooltip
                          label={hasUntranslated ? "翻译双语字幕" : "重新翻译字幕"}
                          side="bottom"
                        >
                          <Button
                            aria-label={
                              hasUntranslated ? "翻译双语字幕" : "重新翻译字幕"
                            }
                            className="size-8 shrink-0 p-0"
                            pendingAnnouncement="正在流式翻译双语字幕"
                            onClick={() =>
                              onTranslateSubtitles(episode.id, !hasUntranslated)
                            }
                          >
                            <LanguagesIcon className="size-4" aria-hidden="true" />
                          </Button>
                        </IconTooltip>
                      </>
                    ) : (
                      <span className="rounded bg-[var(--ui-muted)] px-2 py-1 text-xs text-[var(--ui-muted-foreground)]">
                        中文原文
                      </span>
                    )}

                    <IconTooltip label="自动跟随" side="bottom">
                      <Toggle
                        pressed={autoScroll}
                        aria-label="自动跟随"
                        className="size-8 shrink-0 p-0"
                        onPressedChange={onAutoScrollChange}
                      >
                        <ToggleIcon>
                          <LocateFixedIcon className="size-4" />
                        </ToggleIcon>
                      </Toggle>
                    </IconTooltip>

                    <IconTooltip
                      label={isAsrRunning ? "生成中…" : "重新生成"}
                      side="bottom"
                    >
                      <Button
                        disabled={isAsrRunning || fetchingSubtitles}
                        aria-label={isAsrRunning ? "生成中…" : "重新生成"}
                        className="size-8 shrink-0 p-0"
                        pendingAnnouncement="正在重新生成字幕"
                        onClick={() =>
                          void onRunAsr(episode.id, undefined, { force: true })
                        }
                      >
                        <RefreshCwIcon
                          className={`size-4 ${isAsrRunning ? "animate-spin" : ""}`}
                          aria-hidden="true"
                        />
                      </Button>
                    </IconTooltip>

                    {refineJob &&
                      (refineJob.status === "running" ||
                        refineJob.status === "paused" ||
                        refineJob.status === "done") && (
                        <IconTooltip
                          label={
                            refineJob.status === "done"
                              ? "边听边精修已完成（100%）"
                              : refineJob.status === "paused"
                                ? `精修已暂停（${refineJob.completedScenes}/${refineJob.totalScenes} 段，${refineJob.percent}%），点击继续`
                                : `正在后台精修（${refineJob.completedScenes}/${refineJob.totalScenes} 段，${refineJob.percent}%），点击暂停`
                          }
                          side="bottom"
                        >
                          <button
                            type="button"
                            data-testid="refine-progress-badge"
                            disabled={refineJob.status === "done"}
                            onClick={onToggleRefinePause}
                            className={`tabular-nums inline-flex h-7 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors ${
                              refineJob.status === "done"
                                ? "border-emerald-500/30 bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
                                : "border-[var(--arbok-accent-border)] bg-[var(--arbok-accent-soft)] text-[var(--arbok-accent-text)] hover:opacity-85"
                            }`}
                          >
                            {refineJob.status === "done" ? (
                              <CheckIcon className="size-3" aria-hidden="true" />
                            ) : refineJob.status === "paused" ? (
                              <PauseIcon className="size-3" aria-hidden="true" />
                            ) : (
                              <span className="size-1.5 animate-pulse rounded-full bg-current" />
                            )}
                            <span>
                              {refineJob.status === "done"
                                ? "已精修"
                                : `精修 ${refineJob.percent}%`}
                            </span>
                          </button>
                        </IconTooltip>
                      )}

                    <span className="tabular-nums rounded bg-[var(--ui-muted)] px-2 py-0.5 text-[11px] text-[var(--ui-muted-foreground)]">
                      共 {episode.transcript.length} 句 · 至{" "}
                      {formatTime(
                        episode.transcript[episode.transcript.length - 1]?.end ?? 0
                      )}
                    </span>
                  </div>
                </div>

                {isAsrRunning && asrJob && (
                  <div className="border-b border-[var(--ui-border)] bg-[var(--arbok-surface)] px-4 py-2">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <Progress
                          value={asrJob.progress}
                          className="arbok-compact-progress"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <ProgressLabel className="truncate font-medium text-[var(--ui-foreground)]">
                              {asrJob.message}
                            </ProgressLabel>
                            <ProgressValue className="tabular-nums text-[var(--arbok-accent-text)]" />
                          </div>
                          <ProgressTrack>
                            <ProgressIndicator />
                          </ProgressTrack>
                        </Progress>
                      </div>
                      <Button
                        className="h-7 shrink-0 px-2.5 text-xs"
                        onClick={() => onCancelAsr(episode.id)}
                      >
                        取消转写
                      </Button>
                    </div>
                  </div>
                )}

                {!isAsrRunning && asrJob?.status === "failed" && asrJob.error && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--status-warn-bg)] px-4 py-2 text-xs text-[var(--status-warn-fg)]"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      重新生成字幕失败：{asrJob.error}
                    </span>
                    <Button
                      className="h-7 shrink-0 px-2.5 text-xs"
                      onClick={() =>
                        void onRunAsr(episode.id, undefined, { force: true })
                      }
                    >
                      重试
                    </Button>
                  </div>
                )}

                {translationProgress && (
                  <div className="border-b border-[var(--ui-border)] bg-[var(--arbok-accent-soft)] px-4 py-2">
                    <Progress
                      value={Math.round(
                        (translationProgress.completed /
                          Math.max(1, translationProgress.total)) *
                          100
                      )}
                      className="arbok-compact-progress"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <ProgressLabel className="font-medium text-[var(--ui-foreground)]">
                          流式上下文翻译中（已写入 SQLite 缓存：
                          {translationProgress.completed} /{" "}
                          {translationProgress.total} 句）
                        </ProgressLabel>
                        <ProgressValue className="tabular-nums text-[var(--arbok-accent-text)]" />
                      </div>
                      <ProgressTrack>
                        <ProgressIndicator />
                      </ProgressTrack>
                    </Progress>
                  </div>
                )}

                <ScrollArea className="arbok-scroll min-h-0 flex-1">
                  <ScrollAreaViewport
                    ref={subViewportRef}
                    role="region"
                    aria-label="同步字幕列表"
                  >
                    <ScrollAreaContent className="flex flex-col gap-1 px-4 pt-16 pb-[42vh]">
                      {episode.transcript.map((seg) => {
                        const isActive = activeSeg?.id === seg.id;
                        const ts = formatTime(seg.start);
                        const existingNote = notes.find((n) => n.segId === seg.id);
                        const isEditing = editingSegId === seg.id;

                        return (
                          <div
                            key={seg.id}
                            ref={isActive ? activeRowRef : null}
                            className="group relative rounded-xl"
                          >
                            <div className="flex items-start gap-1">
                              <Button
                                data-active={isActive ? "true" : "false"}
                                className="arbok-subtitle-row flex-1 gap-3.5"
                                onClick={() => onSeek(seg.start, true)}
                              >
                                <span
                                  className="tabular-nums w-11 shrink-0 pt-0.5 text-xs"
                                  style={{
                                    color: isActive
                                      ? "var(--arbok-accent-text)"
                                      : "var(--ui-muted-foreground)",
                                    fontWeight: isActive ? 600 : 400,
                                  }}
                                >
                                  {ts}
                                </span>
                                <span
                                  className={`flex min-w-0 flex-1 flex-col gap-1 ${fontClass}`}
                                >
                                  {(!canBilingual ||
                                    !seg.zh ||
                                    subtitleMode !== "zh") &&
                                    listOrigPx > 0 && (
                                      <span
                                        translate="no"
                                        className="notranslate leading-relaxed text-[var(--ui-foreground)]"
                                        style={{ fontSize: `${listOrigPx}px` }}
                                      >
                                        {renderHighlightedText(seg.orig, subSearch)}
                                      </span>
                                    )}
                                  {canBilingual &&
                                    seg.zh &&
                                    subtitleMode !== "orig" &&
                                    listZhPx > 0 && (
                                      <span
                                        className={
                                          subtitleMode === "zh"
                                            ? "leading-relaxed text-[var(--ui-foreground)]"
                                            : "leading-relaxed text-[var(--ui-muted-foreground)]"
                                        }
                                        style={{ fontSize: `${listZhPx}px` }}
                                      >
                                        {renderHighlightedText(seg.zh, subSearch)}
                                      </span>
                                    )}
                                </span>
                              </Button>

                              <div className="flex shrink-0 items-center gap-1 pt-2 pr-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                                <Button
                                  aria-label={`为 ${ts} 记笔记`}
                                  className="size-7"
                                  onClick={() => openNoteEditor(seg.id)}
                                >
                                  <BookmarkPlusIcon
                                    className="size-3.5"
                                    aria-hidden="true"
                                  />
                                </Button>
                                <Button
                                  aria-label={`复制 ${ts} 字幕`}
                                  className="size-7"
                                  onClick={() =>
                                    onCopySegment(
                                      `[${ts}] ${seg.orig}${seg.zh ? `\n${seg.zh}` : ""}`
                                    )
                                  }
                                >
                                  <CopyIcon className="size-3.5" aria-hidden="true" />
                                </Button>
                              </div>
                            </div>

                            {existingNote && !isEditing && (
                              <div
                                className="mx-3 mb-2 rounded-lg border-l-2 px-3 py-2 text-xs leading-relaxed text-[var(--ui-foreground)]"
                                style={{
                                  background: "var(--status-warn-bg)",
                                  borderColor: "var(--status-warn-fg)",
                                }}
                              >
                                <strong>笔记：</strong>
                                {existingNote.body}
                              </div>
                            )}

                            {isEditing && (
                              <div className="mx-3 mb-2 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-muted)] p-3">
                                <Field name={`note-${seg.id}`}>
                                  <FieldLabel>单句笔记（{ts}）</FieldLabel>
                                  <Textarea
                                    autoResize
                                    rows={2}
                                    value={noteDraft}
                                    placeholder="记录这一句给你的启发或待办..."
                                    onValueChange={setNoteDraft}
                                  />
                                </Field>
                                <div className="mt-2.5 flex justify-end gap-2">
                                  <Button
                                    onClick={() => {
                                      setEditingSegId(null);
                                      setNoteDraft("");
                                    }}
                                  >
                                    取消编辑笔记
                                  </Button>
                                  <Button
                                    data-variant="solid"
                                    onClick={() => submitInlineNote(seg.id)}
                                  >
                                    保存单句笔记
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </ScrollAreaContent>
                  </ScrollAreaViewport>
                  <ScrollAreaScrollbar orientation="vertical">
                    <ScrollAreaThumb />
                  </ScrollAreaScrollbar>
                </ScrollArea>
              </>
            )}
          </TabsPanel>

          <TabsPanel value="guide" className="flex min-h-0 flex-1 flex-col p-0">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] px-4 py-2">
              <div className="flex items-center gap-2">
                <Select
                  items={GUIDE_TEMPLATE_PRESETS.map((t) => ({
                    value: t.id,
                    label: t.label,
                  }))}
                  value={guideTemplate}
                  onValueChange={(next) => {
                    if (
                      next === "deep" ||
                      next === "brief" ||
                      next === "technical" ||
                      next === "custom"
                    ) {
                      onGuideTemplateChange(next);
                    }
                  }}
                >
                  <SelectLabel className="sr-only">AI 导读模板</SelectLabel>
                  <SelectTrigger className="w-44">
                    <SelectValue />
                    <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                  </SelectTrigger>
                  <SelectContent>
                    {GUIDE_TEMPLATE_PRESETS.map((tpl) => (
                      <SelectItem key={tpl.id} value={tpl.id}>
                        {tpl.label}
                        <SelectItemIndicator>
                          <CheckIcon className="size-3.5" aria-hidden="true" />
                        </SelectItemIndicator>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {episode.guide?.modelName && (
                  <span className="text-xs text-[var(--ui-muted-foreground)]">
                    {episode.guide.modelName} · SQLite 已缓存
                  </span>
                )}
              </div>

              <Button
                data-variant={episode.guide ? undefined : "solid"}
                disabled={generatingGuide}
                pendingAnnouncement="正在生成 AI 导读"
                onClick={() => onGenerateGuide(episode.id)}
              >
                <SparklesIcon
                  className={`size-3.5 ${generatingGuide ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>
                  {generatingGuide
                    ? "正在生成导读…"
                    : episode.guide
                      ? "重新生成导读"
                      : "一键生成 AI 导读"}
                </span>
              </Button>
            </div>

            {guideTemplate === "custom" && (
              <div className="border-b border-[var(--ui-border)] bg-[var(--ui-muted)] px-4 py-2.5">
                <Field name="customGuidePrompt">
                  <FieldLabel className="text-xs">自定义导读提示词</FieldLabel>
                  <Textarea
                    rows={2}
                    value={customGuidePrompt}
                    placeholder="例如：重点提炼本期提到的商业模式、增长指标与反常识案例..."
                    onValueChange={onCustomGuidePromptChange}
                  />
                </Field>
              </div>
            )}

            {generatingGuide && !episode.guide ? (
              <div
                role="status"
                className="mx-auto my-12 max-w-md rounded-2xl border border-[var(--arbok-accent-border)] bg-[var(--arbok-accent-soft)] p-6 text-center"
              >
                <SparklesIcon
                  className="mx-auto size-6 animate-pulse text-[var(--arbok-accent-text)]"
                  aria-hidden="true"
                />
                <h2 className="mt-2.5 text-[15px] font-semibold text-[var(--ui-foreground)]">
                  正在生成 AI 导读…
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                  正在提炼全部 {episode.transcript.length} 句文稿的核心观点、章节时间线与必听片段，请稍候（通常需 10–30 秒）。
                </p>
              </div>
            ) : !episode.guide ? (
              <div className="mx-auto my-12 max-w-md rounded-2xl border border-dashed border-[var(--ui-input)] bg-[var(--ui-muted)] p-6 text-center">
                <h2 className="text-[15px] font-semibold text-[var(--ui-foreground)]">
                  尚未生成 AI 导读
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                  选择上方模板后点击「一键生成 AI 导读」，超长文稿将自动采用分段压缩提炼并持久化缓存。
                </p>
              </div>
            ) : (
              <ScrollArea className="arbok-scroll min-h-0 flex-1">
                <ScrollAreaViewport role="region" aria-label="AI 导读内容">
                  <ScrollAreaContent className="flex flex-col gap-6 px-5 py-4 pb-10">
                    <section>
                      <h3 className="mb-2 text-xs font-semibold tracking-wider uppercase text-[var(--ui-muted-foreground)]">
                        一句话总结
                      </h3>
                      <div
                        className="rounded-xl border p-4 text-[13.5px] leading-relaxed text-[var(--ui-foreground)]"
                        style={{
                          background: "var(--arbok-accent-soft)",
                          borderColor: "var(--arbok-accent-border)",
                        }}
                      >
                        {episode.guide.tldr}
                      </div>
                    </section>

                    <section>
                      <h3 className="mb-2 text-xs font-semibold tracking-wider uppercase text-[var(--ui-muted-foreground)]">
                        章节时间线（点击跳转播放）
                      </h3>
                      <div className="flex flex-col gap-1.5">
                        {episode.guide.timeline.map((item) => (
                          <Button
                            key={`${item.start}-${item.title}`}
                            className="arbok-card-button w-full items-start gap-3 border-transparent bg-transparent p-2.5 hover:bg-[var(--ui-muted)]"
                            onClick={() => onSeek(item.start, true)}
                          >
                            <span
                              className="tabular-nums mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold"
                              style={{
                                color: "var(--arbok-accent-text)",
                                background: "var(--arbok-accent-soft)",
                              }}
                            >
                              {formatTime(item.start)}
                            </span>
                            <span className="flex flex-col gap-0.5">
                              <span className="text-[13px] font-semibold text-[var(--ui-foreground)]">
                                {item.title}
                              </span>
                              <span className="text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                                {item.summary}
                              </span>
                            </span>
                          </Button>
                        ))}
                      </div>
                    </section>

                    <section>
                      <h3 className="mb-2 text-xs font-semibold tracking-wider uppercase text-[var(--ui-muted-foreground)]">
                        核心观点
                      </h3>
                      <ul className="flex flex-col gap-2 text-[13px] leading-relaxed text-[var(--ui-foreground)]">
                        {episode.guide.takeaways.map((point) => (
                          <li key={point} className="flex items-start gap-2.5">
                            <span
                              className="mt-2 size-1.5 shrink-0 rounded-full"
                              style={{ background: "var(--arbok-accent-text)" }}
                            />
                            <span>{point}</span>
                          </li>
                        ))}
                      </ul>
                    </section>

                    <section>
                      <h3 className="mb-2 text-xs font-semibold tracking-wider uppercase text-[var(--ui-muted-foreground)]">
                        先听这几段
                      </h3>
                      <div className="flex flex-col gap-2">
                        {episode.guide.highlights.map((clip) => (
                          <Button
                            key={`${clip.start}-${clip.end}`}
                            className="arbok-card-button w-full justify-between gap-3 rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] px-3.5 py-3 hover:border-[var(--arbok-accent-border)]"
                            onClick={() => onSeek(clip.start, true)}
                          >
                            <span className="flex flex-col gap-0.5">
                              <span className="text-[13px] font-medium text-[var(--ui-foreground)]">
                                {clip.reason}
                              </span>
                              <span className="tabular-nums text-[11px] text-[var(--ui-muted-foreground)]">
                                {formatTime(clip.start)} — {formatTime(clip.end)}
                              </span>
                            </span>
                            <span
                              className="shrink-0 rounded px-2 py-1 text-xs font-semibold"
                              style={{
                                color: "var(--arbok-accent-text)",
                                background: "var(--arbok-accent-soft)",
                              }}
                            >
                              试听片段
                            </span>
                          </Button>
                        ))}
                      </div>
                    </section>
                  </ScrollAreaContent>
                </ScrollAreaViewport>
                <ScrollAreaScrollbar orientation="vertical">
                  <ScrollAreaThumb />
                </ScrollAreaScrollbar>
              </ScrollArea>
            )}
          </TabsPanel>

          <TabsPanel value="chat" className="flex min-h-0 flex-1 flex-col p-0">
            {episode.chat.length > 0 && (
              <div className="flex shrink-0 items-center justify-between border-b border-[var(--ui-border)] px-4 py-1.5">
                <span className="text-xs text-[var(--ui-muted-foreground)]">
                  对话已持久化至本单集 SQLite 记录
                </span>
                <Button
                  className="h-7 border-transparent bg-transparent text-xs"
                  onClick={() => onClearChat(episode.id)}
                >
                  清空对话记录
                </Button>
              </div>
            )}

            <ScrollArea className="arbok-scroll min-h-0 flex-1">
              <ScrollAreaViewport role="region" aria-label="AI 问答对话记录">
                <ScrollAreaContent className="flex flex-col gap-3 px-4 py-4">
                  {episode.chat.length === 0 && !streamingChatText ? (
                    <div className="mx-auto my-8 max-w-xs text-center">
                      <div className="text-sm font-semibold text-[var(--ui-foreground)]">
                        基于本期全量文稿向 AI 提问
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                        回答流式输出并附带可点击的 [MM:SS] 时间戳引用，点击即可直接跳回原声片段核对。
                      </p>
                    </div>
                  ) : (
                    <>
                      {episode.chat.map((msg) => (
                        <div
                          key={msg.id}
                          className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed select-text ${
                            msg.role === "user"
                              ? "self-end bg-[var(--ui-primary)] text-[var(--ui-primary-foreground)]"
                              : "self-start border border-[var(--ui-border)] bg-[var(--ui-muted)] text-[var(--ui-foreground)]"
                          }`}
                        >
                          {msg.role === "assistant"
                            ? renderChatContent(msg.content)
                            : msg.content}
                        </div>
                      ))}
                      {streamingChatText !== null && (
                        <div className="max-w-[90%] self-start rounded-xl border border-[var(--arbok-accent-border)] bg-[var(--ui-muted)] px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--ui-foreground)] select-text">
                          {streamingChatText
                            ? renderChatContent(streamingChatText)
                            : "正在检索文稿并思考…"}
                        </div>
                      )}
                    </>
                  )}
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical">
                <ScrollAreaThumb />
              </ScrollAreaScrollbar>
            </ScrollArea>

            <div className="flex shrink-0 flex-wrap gap-1.5 px-4 pb-2">
              {QUICK_PROMPTS.map((q) => (
                <Button
                  key={q}
                  className="h-7 rounded-full px-2.5 text-xs"
                  onClick={() => onSendChat(episode.id, q)}
                >
                  {q}
                </Button>
              ))}
            </div>

            {chatModelOptions.length > 0 && onSelectChatModel && (
              <div className="flex shrink-0 items-center gap-2 border-t border-[var(--ui-border)] bg-[var(--arbok-surface)]/60 px-4 py-1.5">
                <span className="shrink-0 text-[11px] font-medium text-[var(--ui-muted-foreground)]">
                  问答模型
                </span>
                <Select
                  items={chatModelOptions}
                  value={selectedChatModel}
                  onValueChange={(next) => {
                    if (next) onSelectChatModel(next);
                  }}
                >
                  <SelectLabel className="sr-only">AI 问答模型</SelectLabel>
                  <SelectTrigger className="h-7 w-full max-w-[300px] text-xs">
                    <SelectValue />
                    <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                  </SelectTrigger>
                  <SelectContent>
                    {chatModelOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                        <SelectItemIndicator>
                          <CheckIcon className="size-3.5" aria-hidden="true" />
                        </SelectItemIndicator>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <form
              onSubmit={handleChatSubmit}
              className="flex shrink-0 items-center gap-2 border-t border-[var(--ui-border)] px-4 py-3"
            >
              <Field className="flex-1">
                <FieldLabel className="sr-only">向 AI 提问本期内容</FieldLabel>
                <Input
                  value={chatDraft}
                  placeholder="输入关于本期的任何问题，回车发送..."
                  onValueChange={setChatDraft}
                />
              </Field>
              <Button
                type="submit"
                data-variant="solid"
                disabled={streamingChatText !== null}
              >
                <SendIcon className="size-3.5" aria-hidden="true" />
                <span>发送提问</span>
              </Button>
            </form>
          </TabsPanel>

          <TabsPanel value="notes" className="flex min-h-0 flex-1 flex-col p-0">
            <ScrollArea className="arbok-scroll min-h-0 flex-1">
              <ScrollAreaViewport role="region" aria-label="本期笔记列表">
                <ScrollAreaContent className="flex flex-col gap-3 px-4 py-4">
                  {notes.length === 0 ? (
                    <div className="mx-auto my-8 max-w-sm rounded-2xl border border-dashed border-[var(--ui-input)] bg-[var(--ui-muted)] p-6 text-center">
                      <h3 className="text-sm font-semibold text-[var(--ui-foreground)]">
                        本期还没有笔记
                      </h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                        在「字幕」标签页悬停任意句子点击「记笔记」，批注将保存在本地并支持一键导出至 Obsidian。
                      </p>
                    </div>
                  ) : (
                    notes.map((note) => (
                      <div
                        key={note.id}
                        className="rounded-xl border border-[var(--ui-border)] bg-[var(--arbok-surface)] p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Button
                            className="tabular-nums h-6 px-2 text-xs font-semibold"
                            style={{
                              color: "var(--arbok-accent-text)",
                              background: "var(--arbok-accent-soft)",
                              borderColor: "var(--arbok-accent-border)",
                            }}
                            onClick={() => onSeek(note.ts, true)}
                          >
                            跳播 {formatTime(note.ts)}
                          </Button>
                          <Button
                            aria-label={`删除 ${formatTime(note.ts)} 的笔记`}
                            className="size-7 border-transparent bg-transparent"
                            onClick={() => onDeleteNote(note.id)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                        <blockquote className="my-2 border-l-2 border-[var(--ui-input)] pl-2.5 text-xs leading-relaxed text-[var(--ui-muted-foreground)]">
                          {note.quote}
                        </blockquote>
                        <p className="text-[13px] leading-relaxed text-[var(--ui-foreground)]">
                          {note.body}
                        </p>
                      </div>
                    ))
                  )}
                </ScrollAreaContent>
              </ScrollAreaViewport>
              <ScrollAreaScrollbar orientation="vertical">
                <ScrollAreaThumb />
              </ScrollAreaScrollbar>
            </ScrollArea>
          </TabsPanel>
        </Tabs>
      </ResizablePanel>
      )}
      </Resizable>
    </div>
  );
}

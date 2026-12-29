"use client";

import { useEffect, useImperativeHandle, useRef } from "react";

export interface YtPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlaybackQuality: () => string;
  getAvailableQualityLevels?: () => string[];
  setPlaybackQuality?: (suggestedQuality: string) => void;
  setPlaybackQualityRange?: (min: string, max?: string) => void;
  unloadModule?: (moduleName: string) => void;
  getOptions?: (moduleName?: string) => string[];
  setOption?: (moduleName: string, option: string, value: unknown) => void;
  destroy: () => void;
}

export function disableYouTubeCaptions(player: YtPlayerInstance): void {
  try {
    player.setOption?.("captions", "track", {});
    player.setOption?.("cc", "track", {});
    player.unloadModule?.("captions");
    player.unloadModule?.("cc");
  } catch {
    /* Captions module may not be attached yet. */
  }
}

export interface YouTubeHdPlayerHandle {
  play: () => void;
  pause: () => void;
  seekTo: (sec: number) => void;
  getCurrentTime: () => number | null;
  setPlaybackRate: (rate: number) => void;
  setVolume: (volume01: number) => void;
  setQuality: (quality: string) => void;
  switchToOriginalAudioTrack: () => void;
}

export function extractYouTubeVideoId(
  externalId?: string,
  pageUrl?: string
): string | null {
  if (externalId && /^[0-9A-Za-z_-]{11}$/.test(externalId)) {
    return externalId;
  }
  if (!pageUrl) return null;
  const match = pageUrl.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([0-9A-Za-z_-]{11})/
  );
  return match ? match[1] : null;
}

export function mapUiQualityToYouTubeCode(quality: string): string {
  switch (quality) {
    case "auto":
      return "default";
    case "4K":
      return "hd2160";
    case "2K":
    case "1440P":
      return "hd1440";
    case "1080P":
      return "hd1080";
    case "720P":
      return "hd720";
    case "480P":
      return "large";
    case "360P":
      return "medium";
    case "240P":
      return "small";
    case "144P":
      return "tiny";
    default:
      return "hd1080";
  }
}

export function mapYouTubeCodeToUiQuality(code: string): string {
  switch (code) {
    case "highres":
    case "hd2160":
      return "4K";
    case "hd1440":
      return "1440P";
    case "hd1080":
      return "1080P";
    case "hd720":
      return "720P";
    case "large":
      return "480P";
    case "medium":
      return "360P";
    case "small":
      return "240P";
    case "tiny":
      return "144P";
    default:
      return code.toUpperCase();
  }
}

const YOUTUBE_EMBED_HOSTS = [
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
] as const;

let nextWidgetId = 1;

export function buildYouTubeEmbedSrc(
  host: string,
  videoId: string,
  options: { autoplay: boolean; startSec: number; origin: string; widgetId: number }
): string {
  const params = new URLSearchParams({
    enablejsapi: "1",
    autoplay: options.autoplay ? "1" : "0",
    start: String(Math.floor(Math.max(0, options.startSec))),
    controls: "0",
    disablekb: "1",
    rel: "0",
    modestbranding: "1",
    playsinline: "1",
    iv_load_policy: "3",
    cc_load_policy: "0",
    fs: "0",
    origin: options.origin,
    widgetid: String(options.widgetId),
  });
  return `${host}/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

interface YouTubeHdPlayerProps {
  ref?: React.Ref<YouTubeHdPlayerHandle>;
  videoId: string;
  initialTimeSec: number;
  isPlaying: boolean;
  playbackRate: number;
  volume: number;
  preferredQuality: string;
  onTimeUpdate: (sec: number) => void;
  onDurationReady: (durationSec: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onBufferingChange: (buffering: boolean) => void;
  onActualQualityChange: (qualityLabel: string, maxAvailableLabel?: string) => void;
  onEnded: () => void;
  onEmbedUnavailable: () => void;
  enableInTest?: boolean;
}

/**
 * Direct YouTube embed iframe controlled via YouTube's native widget postMessage API.
 * Avoids loading https://www.youtube.com/iframe_api, which shared proxy IPs often
 * get 302-redirected to google.com/sorry/index on even when /embed/<id> loads cleanly.
 */
function postWidgetCommand(
  iframe: HTMLIFrameElement | null,
  host: string,
  widgetId: number,
  func: string,
  args: unknown[] = []
) {
  const win = iframe?.contentWindow;
  if (!win) return;
  try {
    win.postMessage(
      JSON.stringify({ event: "command", func, args, id: widgetId, channel: "widget" }),
      host
    );
  } catch {
    /* ignore cross-origin teardown errors */
  }
}

function hideWidgetCaptions(iframe: HTMLIFrameElement | null, host: string, widgetId: number) {
  postWidgetCommand(iframe, host, widgetId, "setOption", ["captions", "track", {}]);
  postWidgetCommand(iframe, host, widgetId, "setOption", ["cc", "track", {}]);
  postWidgetCommand(iframe, host, widgetId, "unloadModule", ["captions"]);
  postWidgetCommand(iframe, host, widgetId, "unloadModule", ["cc"]);
}

function applyWidgetQuality(
  iframe: HTMLIFrameElement | null,
  host: string,
  widgetId: number,
  uiQuality: string
) {
  const ytCode = mapUiQualityToYouTubeCode(uiQuality);
  if (uiQuality === "auto" || ytCode === "default") {
    postWidgetCommand(iframe, host, widgetId, "setPlaybackQualityRange", ["small", "hd2160"]);
  } else {
    postWidgetCommand(iframe, host, widgetId, "setPlaybackQualityRange", [ytCode, "hd2160"]);
    postWidgetCommand(iframe, host, widgetId, "setPlaybackQuality", [ytCode]);
  }
}

export function YouTubeHdPlayer({
  ref,
  videoId,
  initialTimeSec,
  isPlaying,
  playbackRate,
  volume,
  preferredQuality,
  onTimeUpdate,
  onDurationReady,
  onPlayingChange,
  onBufferingChange,
  onActualQualityChange,
  onEnded,
  onEmbedUnavailable,
  enableInTest = false,
}: YouTubeHdPlayerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeHostRef = useRef<string>(YOUTUBE_EMBED_HOSTS[0]);
  const widgetIdRef = useRef<number>(1);
  const readyRef = useRef(false);
  const currentTimeRef = useRef<number | null>(null);
  const reportedTimeRef = useRef<number | null>(null);
  const availableLevelsRef = useRef<string[]>([]);
  const desiredPlayingRef = useRef(isPlaying);
  const desiredVolumeRef = useRef(volume);
  const desiredRateRef = useRef(playbackRate);
  const desiredQualityRef = useRef(preferredQuality);
  const pendingSeekRef = useRef<number | null>(null);
  const pendingInitialSeekRef = useRef<{ target: number; deadline: number } | null>(null);
  const pendingPlayDeadlineRef = useRef<number>(0);

  const latestPropsRef = useRef({
    initialTimeSec,
    isPlaying,
    playbackRate,
    volume,
    preferredQuality,
    onTimeUpdate,
    onDurationReady,
    onPlayingChange,
    onBufferingChange,
    onActualQualityChange,
    onEnded,
    onEmbedUnavailable,
  });

  useEffect(() => {
    desiredPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    desiredVolumeRef.current = volume;
  }, [volume]);

  useEffect(() => {
    desiredRateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    desiredQualityRef.current = preferredQuality;
  }, [preferredQuality]);

  useEffect(() => {
    latestPropsRef.current = {
      initialTimeSec,
      isPlaying,
      playbackRate,
      volume,
      preferredQuality,
      onTimeUpdate,
      onDurationReady,
      onPlayingChange,
      onBufferingChange,
      onActualQualityChange,
      onEnded,
      onEmbedUnavailable,
    };
  });

  function reportQuality(activeCode?: string, levels?: string[]) {
    const list = levels && levels.length > 0 ? levels : availableLevelsRef.current;
    if (levels && levels.length > 0) availableLevelsRef.current = levels;
    const maxCode = list.find((l) => l !== "auto");
    const maxLabel = maxCode ? mapYouTubeCodeToUiQuality(maxCode) : undefined;
    if (activeCode && activeCode !== "unknown") {
      latestPropsRef.current.onActualQualityChange(
        mapYouTubeCodeToUiQuality(activeCode),
        maxLabel
      );
    } else if (maxLabel) {
      latestPropsRef.current.onActualQualityChange(maxLabel, maxLabel);
    }
  }

  useImperativeHandle(ref, () => ({
    play() {
      desiredPlayingRef.current = true;
      pendingPlayDeadlineRef.current = Date.now() + 1500;
      if (readyRef.current) postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "playVideo");
    },
    pause() {
      desiredPlayingRef.current = false;
      pendingPlayDeadlineRef.current = 0;
      if (readyRef.current) postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "pauseVideo");
    },
    seekTo(sec: number) {
      currentTimeRef.current = sec;
      if (readyRef.current) {
        pendingSeekRef.current = null;
        pendingInitialSeekRef.current = null;
        postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "seekTo", [sec, true]);
      } else {
        pendingSeekRef.current = sec;
        pendingInitialSeekRef.current = { target: sec, deadline: Date.now() + 6000 };
      }
    },
    getCurrentTime() {
      if (!readyRef.current) return null;
      if (pendingSeekRef.current !== null) return pendingSeekRef.current;
      if (pendingInitialSeekRef.current !== null) return pendingInitialSeekRef.current.target;
      return currentTimeRef.current;
    },
    setPlaybackRate(rate: number) {
      desiredRateRef.current = rate;
      if (readyRef.current) {
        postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "setPlaybackRate", [Math.min(2, Math.max(0.25, rate))]);
      }
    },
    setVolume(volume01: number) {
      desiredVolumeRef.current = volume01;
      if (readyRef.current) {
        postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "setVolume", [Math.round(Math.min(1, Math.max(0, volume01)) * 100)]);
      }
    },
    setQuality(quality: string) {
      desiredQualityRef.current = quality;
      if (readyRef.current) {
        applyWidgetQuality(iframeRef.current, activeHostRef.current, widgetIdRef.current, quality);
      }
    },
    switchToOriginalAudioTrack() {
      if (readyRef.current) {
        postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, "setOption", ["audio", "track", { isOriginal: true }]);
      }
    },
  }));

  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) return;
    let cancelled = false;
    let hostIdx = 0;
    let handshakeTimer: number | null = null;
    let readyTimer: number | null = null;
    let qualityAppliedOnPlay = false;
    let lastState: number | null = null;

    const clearTimers = () => {
      if (handshakeTimer !== null) {
        window.clearInterval(handshakeTimer);
        handshakeTimer = null;
      }
      if (readyTimer !== null) {
        window.clearTimeout(readyTimer);
        readyTimer = null;
      }
    };

    const sendCmd = (func: string, args: unknown[] = []) => {
      postWidgetCommand(iframeRef.current, activeHostRef.current, widgetIdRef.current, func, args);
    };
    const hideCaptions = () => {
      hideWidgetCaptions(iframeRef.current, activeHostRef.current, widgetIdRef.current);
    };
    const applyQuality = (q: string) => {
      applyWidgetQuality(iframeRef.current, activeHostRef.current, widgetIdRef.current, q);
    };

    const handlePlayerState = (state: number) => {
      if (state === 1 && !desiredPlayingRef.current) {
        sendCmd("pauseVideo");
        return;
      }
      if (state === lastState) return;
      lastState = state;
      const cur = latestPropsRef.current;
      if (state === 1) {
        pendingPlayDeadlineRef.current = 0;
        hideCaptions();
        if (!qualityAppliedOnPlay) {
          qualityAppliedOnPlay = true;
          applyQuality(desiredQualityRef.current);
        }
        const pending = pendingInitialSeekRef.current;
        if (pending) {
          const nowSec = reportedTimeRef.current;
          if (Date.now() >= pending.deadline) {
            pendingInitialSeekRef.current = null;
          } else if (nowSec === null || Math.abs(nowSec - pending.target) > 3) {
            sendCmd("seekTo", [pending.target, true]);
          } else {
            pendingInitialSeekRef.current = null;
          }
        }
        cur.onBufferingChange(false);
        cur.onPlayingChange(true);
      } else if (state === 2) {
        if (desiredPlayingRef.current && Date.now() < pendingPlayDeadlineRef.current) {
          lastState = null;
          return;
        }
        cur.onBufferingChange(false);
        cur.onPlayingChange(false);
      } else if (state === 3) {
        hideCaptions();
        cur.onBufferingChange(true);
      } else if (state === 0) {
        pendingInitialSeekRef.current = null;
        cur.onBufferingChange(false);
        cur.onEnded();
      }
    };

    const mountWithHost = () => {
      if (cancelled || !hostEl) return;
      clearTimers();
      readyRef.current = false;
      currentTimeRef.current = null;
      reportedTimeRef.current = null;
      availableLevelsRef.current = [];
      qualityAppliedOnPlay = false;
      lastState = null;

      const host = YOUTUBE_EMBED_HOSTS[hostIdx];
      const widgetId = nextWidgetId++;
      activeHostRef.current = host;
      widgetIdRef.current = widgetId;

      hostEl.innerHTML = "";
      const iframe = document.createElement("iframe");
      iframe.width = "100%";
      iframe.height = "100%";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      iframe.style.border = "0";
      iframe.style.display = "block";
      iframe.allow = "autoplay; encrypted-media; picture-in-picture";
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      iframe.title = "YouTube 视频播放器";

      const initial = latestPropsRef.current;
      const startTarget = pendingSeekRef.current ?? initial.initialTimeSec;
      pendingInitialSeekRef.current =
        startTarget > 1
          ? { target: startTarget, deadline: Date.now() + 6000 }
          : null;

      iframe.src = buildYouTubeEmbedSrc(host, videoId, {
        autoplay: desiredPlayingRef.current,
        startSec: startTarget,
        origin: window.location.origin,
        widgetId,
      });

      iframeRef.current = iframe;
      hostEl.appendChild(iframe);

      const sendListening = () => {
        if (cancelled || readyRef.current || !iframe.contentWindow) return;
        try {
          iframe.contentWindow.postMessage(
            JSON.stringify({ event: "listening", id: widgetId, channel: "widget" }),
            host
          );
        } catch {
          /* ignore */
        }
      };

      iframe.onload = sendListening;
      handshakeTimer = window.setInterval(sendListening, 250);
      readyTimer = window.setTimeout(() => {
        if (cancelled || readyRef.current) return;
        if (hostIdx + 1 < YOUTUBE_EMBED_HOSTS.length) {
          hostIdx += 1;
          mountWithHost();
        } else {
          latestPropsRef.current.onEmbedUnavailable();
        }
      }, 12_000);
    };

    const onMessage = (ev: MessageEvent) => {
      if (cancelled || !iframeRef.current) return;
      if (ev.source !== iframeRef.current.contentWindow) return;
      if (ev.origin !== activeHostRef.current) return;
      if (typeof ev.data !== "string") return;

      let msg: { event?: string; info?: unknown };
      try {
        msg = JSON.parse(ev.data) as { event?: string; info?: unknown };
      } catch {
        return;
      }

      if (msg.event === "onReady" || (msg.event === "initialDelivery" && !readyRef.current)) {
        if (!readyRef.current) {
          readyRef.current = true;
          clearTimers();
          sendCmd("addEventListener", ["onStateChange"]);
          sendCmd("addEventListener", ["onPlaybackQualityChange"]);
          sendCmd("addEventListener", ["onError"]);
          sendCmd("addEventListener", ["onApiChange"]);
          hideCaptions();
          sendCmd("setVolume", [Math.round(Math.min(1, Math.max(0, desiredVolumeRef.current)) * 100)]);
          sendCmd("setPlaybackRate", [Math.min(2, Math.max(0.25, desiredRateRef.current))]);
          applyQuality(desiredQualityRef.current);
          if (pendingSeekRef.current !== null) {
            const target = pendingSeekRef.current;
            pendingSeekRef.current = null;
            pendingInitialSeekRef.current = { target, deadline: Date.now() + 6000 };
            sendCmd("seekTo", [target, true]);
          }
          if (desiredPlayingRef.current) {
            pendingPlayDeadlineRef.current = Date.now() + 1500;
            sendCmd("playVideo");
          } else {
            pendingPlayDeadlineRef.current = 0;
            sendCmd("pauseVideo");
          }
        }
      }

      if ((msg.event === "initialDelivery" || msg.event === "infoDelivery") && msg.info && typeof msg.info === "object") {
        const info = msg.info as {
          currentTime?: number;
          duration?: number;
          playerState?: number;
          playbackQuality?: string;
          availableQualityLevels?: string[];
        };
        if (typeof info.duration === "number" && Number.isFinite(info.duration) && info.duration > 1) {
          latestPropsRef.current.onDurationReady(Math.round(info.duration));
        }
        if (Array.isArray(info.availableQualityLevels) && info.availableQualityLevels.length > 0) {
          availableLevelsRef.current = info.availableQualityLevels;
        }
        if (typeof info.playbackQuality === "string" && info.playbackQuality) {
          reportQuality(info.playbackQuality, info.availableQualityLevels);
        }
        if (typeof info.currentTime === "number" && Number.isFinite(info.currentTime) && info.currentTime >= 0) {
          reportedTimeRef.current = info.currentTime;
          const pending = pendingInitialSeekRef.current;
          if (pendingSeekRef.current !== null) {
            currentTimeRef.current = pendingSeekRef.current;
          } else if (pending) {
            if (Math.abs(info.currentTime - pending.target) <= 3 || Date.now() >= pending.deadline) {
              pendingInitialSeekRef.current = null;
              currentTimeRef.current = info.currentTime;
              latestPropsRef.current.onTimeUpdate(info.currentTime);
            } else {
              currentTimeRef.current = pending.target;
            }
          } else {
            currentTimeRef.current = info.currentTime;
            latestPropsRef.current.onTimeUpdate(info.currentTime);
          }
        }
        if (typeof info.playerState === "number") {
          handlePlayerState(info.playerState);
        }
      } else if (msg.event === "onStateChange" && typeof msg.info === "number") {
        handlePlayerState(msg.info);
      } else if (msg.event === "onPlaybackQualityChange" && typeof msg.info === "string") {
        reportQuality(msg.info);
      } else if (msg.event === "onApiChange") {
        hideCaptions();
      } else if (msg.event === "onError") {
        clearTimers();
        const code = typeof msg.info === "number" ? msg.info : 0;
        if ((code === 150 || code === 152 || code === 153) && hostIdx + 1 < YOUTUBE_EMBED_HOSTS.length) {
          hostIdx += 1;
          mountWithHost();
        } else {
          latestPropsRef.current.onEmbedUnavailable();
        }
      }
    };

    pendingSeekRef.current = null;
    pendingInitialSeekRef.current = null;
    pendingPlayDeadlineRef.current = 0;

    window.addEventListener("message", onMessage);
    if (process.env.NODE_ENV !== "test" || enableInTest) {
      mountWithHost();
    }

    return () => {
      cancelled = true;
      readyRef.current = false;
      pendingSeekRef.current = null;
      pendingInitialSeekRef.current = null;
      pendingPlayDeadlineRef.current = 0;
      clearTimers();
      window.removeEventListener("message", onMessage);
      try {
        sendCmd("pauseVideo");
      } catch {
        /* ignore */
      }
      iframeRef.current = null;
      if (hostEl) {
        hostEl.innerHTML = "";
      }
    };
  }, [videoId, enableInTest]);

  return <div ref={hostRef} className="absolute inset-0 h-full w-full bg-black" />;
}

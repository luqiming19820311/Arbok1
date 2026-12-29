"use client";

import Hls from "hls.js";
import { useCallback, useEffect, useRef } from "react";

function targetHeightForQuality(quality: string): number | null {
  switch (quality) {
    case "4K":
      return 2160;
    case "2K":
    case "1440P":
      return 1440;
    case "1080P":
      return 1080;
    case "720P":
      return 720;
    case "480P":
      return 480;
    case "360P":
      return 360;
    case "240P":
      return 240;
    case "144P":
      return 144;
    default:
      return null;
  }
}

function heightToQualityLabel(h: number): string {
  if (h >= 2000) return "4K";
  if (h >= 1300) return "1440P";
  if (h >= 1000) return "1080P";
  if (h >= 680) return "720P";
  return `${h}P`;
}

function pickHlsLevel(levels: Array<{ height?: number }>, quality: string): number {
  const target = targetHeightForQuality(quality);
  if (target === null || levels.length === 0) return -1;
  let bestIdx = -1;
  let bestHeight = -1;
  for (let i = 0; i < levels.length; i++) {
    const h = levels[i]?.height ?? 0;
    if (h > 0 && h <= target && h >= bestHeight) {
      bestHeight = h;
      bestIdx = i;
    }
  }
  if (bestIdx !== -1) return bestIdx;
  // All available levels exceed target: pick lowest available.
  let minIdx = 0;
  for (let i = 1; i < levels.length; i++) {
    if ((levels[i]?.height ?? 0) < (levels[minIdx]?.height ?? 0)) minIdx = i;
  }
  return minIdx;
}

export function useHlsVideo({
  videoRef,
  hlsUrl,
  fallbackUrl,
  videoQuality,
  isPlaying,
  attachKey,
  onActualQualityChange,
  enableInTest = false,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  hlsUrl: string | null;
  fallbackUrl: string | null;
  videoQuality: string;
  isPlaying: boolean;
  attachKey?: string;
  onActualQualityChange?: (quality: string, maxQuality?: string) => void;
  enableInTest?: boolean;
}) {
  const hlsRef = useRef<Hls | null>(null);
  const handledErrorsRef = useRef<WeakSet<Event>>(new WeakSet());
  const qualityRef = useRef(videoQuality);
  const playingRef = useRef(isPlaying);
  const cbRef = useRef(onActualQualityChange);

  const isHlsHandledError = useCallback((ev: Event) => {
    return handledErrorsRef.current.has(ev);
  }, []);

  useEffect(() => {
    qualityRef.current = videoQuality;
    playingRef.current = isPlaying;
    cbRef.current = onActualQualityChange;
  });

  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || !hls.levels?.length) return;
    const idx = pickHlsLevel(hls.levels, videoQuality);
    hls.currentLevel = idx;
    hls.loadLevel = idx;
  }, [videoQuality]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !hlsUrl || (process.env.NODE_ENV === "test" && !enableInTest)) return;

    if (!Hls.isSupported()) {
      if (fallbackUrl && el.getAttribute("src") !== fallbackUrl) {
        el.src = fallbackUrl;
      }
      return;
    }

    let disposed = false;
    let fellBack = false;
    let hasParsedManifest = false;
    let mediaRecoveryAttempts = 0;
    let networkRecoveryAttempts = 0;
    let lastNetworkReloadAt = 0;
    let pendingResumeTime: number | null = null;
    const NETWORK_RELOAD_COOLDOWN_MS = 10 * 60 * 1000;
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      startLevel: -1,
      capLevelToPlayerSize: false,
      maxBufferLength: 30,
      manifestLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 55_000,
          maxLoadTimeMs: 55_000,
          timeoutRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 },
          errorRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 },
        },
      },
    });
    hlsRef.current = hls;

    const fallbackToDirect = () => {
      if (disposed || fellBack) return;
      fellBack = true;
      el.removeEventListener("error", onNativeVideoError, true);
      hls.destroy();
      if (hlsRef.current === hls) hlsRef.current = null;
      if (fallbackUrl) {
        el.src = fallbackUrl;
        el.load();
        if (playingRef.current) {
          void el.play().catch(() => {});
        }
      }
    };

    const onNativeVideoError = (ev: Event) => {
      if (disposed || fellBack) return;
      handledErrorsRef.current.add(ev);
      if (el.error?.code === 3 /* MEDIA_ERR_DECODE */ && mediaRecoveryAttempts < 2) {
        mediaRecoveryAttempts += 1;
        hls.recoverMediaError();
        return;
      }
      fallbackToDirect();
    };
    el.addEventListener("error", onNativeVideoError, true);

    hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
      if (disposed) return;
      hasParsedManifest = true;
      const levels = data.levels ?? [];
      const maxH = levels.reduce((acc, l) => Math.max(acc, l.height ?? 0), 0);
      const maxLabel = maxH > 0 ? heightToQualityLabel(maxH) : undefined;
      const idx = pickHlsLevel(levels, qualityRef.current);
      if (idx >= 0) {
        hls.currentLevel = idx;
        hls.loadLevel = idx;
        const h = levels[idx]?.height ?? 0;
        if (h > 0) cbRef.current?.(heightToQualityLabel(h), maxLabel);
      } else if (maxLabel) {
        cbRef.current?.(maxLabel, maxLabel);
      }
      if (pendingResumeTime !== null && pendingResumeTime > 0) {
        try {
          el.currentTime = pendingResumeTime;
        } catch {
          /* ignore seek errors before metadata */
        }
        pendingResumeTime = null;
      }
      if (playingRef.current) {
        void el.play().catch(() => {});
      }
    });

    hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
      if (disposed) return;
      const level = hls.levels?.[data.level];
      const maxH = (hls.levels ?? []).reduce((acc, l) => Math.max(acc, l.height ?? 0), 0);
      if (level?.height && level.height > 0) {
        cbRef.current?.(
          heightToQualityLabel(level.height),
          maxH > 0 ? heightToQualityLabel(maxH) : undefined
        );
      }
    });

    hls.on(Hls.Events.ERROR, (_ev, data) => {
      if (disposed || !data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
        mediaRecoveryAttempts += 1;
        hls.recoverMediaError();
        return;
      }
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hasParsedManifest) {
        const now = Date.now();
        if (lastNetworkReloadAt > 0 && now - lastNetworkReloadAt >= NETWORK_RELOAD_COOLDOWN_MS) {
          networkRecoveryAttempts = 0;
        }
        if (networkRecoveryAttempts < 1) {
          networkRecoveryAttempts += 1;
          lastNetworkReloadAt = now;
          pendingResumeTime = el.currentTime > 0 ? el.currentTime : null;
          hls.loadSource(hlsUrl);
          return;
        }
      }
      fallbackToDirect();
    });

    hls.loadSource(hlsUrl);
    hls.attachMedia(el);

    return () => {
      disposed = true;
      el.removeEventListener("error", onNativeVideoError, true);
      hls.destroy();
      if (hlsRef.current === hls) hlsRef.current = null;
    };
  }, [videoRef, hlsUrl, fallbackUrl, attachKey, enableInTest]);

  return { isHlsHandledError };
}

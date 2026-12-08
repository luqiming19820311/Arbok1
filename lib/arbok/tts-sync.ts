export interface TtsSyncInput {
  videoSegIndex: number;
  ttsSegIndex: number;
  pausedByTts: boolean;
  lagThreshold?: number;
}

export interface TtsSyncDecision {
  action: "pause_video" | "resume_video" | "hold";
  lag: number;
}

/* Pause video when English video leads Chinese TTS by >= 2 sentences; resume once Chinese catches up. */
export function evaluateTtsSync(input: TtsSyncInput): TtsSyncDecision {
  const threshold = input.lagThreshold ?? 2;
  const lag = input.videoSegIndex - input.ttsSegIndex;

  if (!input.pausedByTts && lag >= threshold) {
    return { action: "pause_video", lag };
  }
  if (input.pausedByTts && lag <= 0) {
    return { action: "resume_video", lag };
  }
  return { action: "hold", lag };
}

export function canResumePausedTtsAudio(
  audio: { paused: boolean; ended: boolean; currentTime: number; duration: number } | null
): boolean {
  if (!audio) return false;
  if (audio.ended || !audio.paused) return false;
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    return audio.currentTime > 0 && audio.currentTime < audio.duration - 0.05;
  }
  return audio.currentTime > 0;
}

export const SUBTITLE_FONT_PCT_MIN = 70;
export const SUBTITLE_FONT_PCT_MAX = 200;
export const SUBTITLE_FONT_PCT_DEFAULT = 100;

/**
 * Normalize subtitle font percentage to the unified Subcast scale (70% – 200%, default 100%).
 * Legacy Arbok settings stored 0..100 (with 50 as 100% baseline and 65 rendered as 115%);
 * any legacy value < 70 is migrated via (50 + val) clamped to [70, 200].
 */
export function normalizeSubtitleFontPct(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return SUBTITLE_FONT_PCT_DEFAULT;
  }
  const migrated = raw < SUBTITLE_FONT_PCT_MIN ? 50 + raw : raw;
  const clamped = Math.max(
    SUBTITLE_FONT_PCT_MIN,
    Math.min(SUBTITLE_FONT_PCT_MAX, migrated)
  );
  return Math.round(clamped / 5) * 5;
}

/**
 * Subcast-aligned preview pixel sizing (.reading-preview):
 * - zh: 18px * (pct / 100)
 * - orig: 13px * (pct / 100)
 */
export function computeOverlayFontPx(
  pct: number,
  kind: "zh" | "orig"
): number {
  const scale = normalizeSubtitleFontPct(pct) / 100;
  return Math.round((kind === "zh" ? 18 : 13) * scale);
}

export function computeListFontPx(pct: number, kind: "zh" | "orig"): number {
  const scale = normalizeSubtitleFontPct(pct) / 100;
  const base = kind === "zh" ? 14 : 12.5;
  return Math.round(base * (0.88 + (scale - 0.7) * 0.28));
}

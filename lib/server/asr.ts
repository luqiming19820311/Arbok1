import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AsrEngine,
  AsrJobState,
  CloudAsrProviderId,
  LocalModelDownloadState,
  TranscriptSegment,
} from "@/components/arbok/types";
import { getCloudAsrPreset } from "@/lib/arbok/providers";
import {
  getAppSettings,
  getAsrJob,
  getEpisodeById,
  listSubscriptions,
  replaceEpisodeTranscript,
  saveAsrJob,
  updateEpisodeFields,
} from "./db";
import { attachWordTimingsAndConfidence } from "./aligner";
import {
  buildAsrHotwords,
  buildWhisperPromptWithHotwords,
  loadEpisodeGlossary,
  loadShowGlossary,
} from "./glossary";
import { needsSentencing, smartResegmentTranscript } from "./sentencing";
import {
  loadEpisodeTranslationMemory,
  lookupTranslationMemory,
} from "./translation-memory";
import { fetchPodcastOfficialTranscriptForEpisode } from "./adapters/podcast";
import {
  getAudioCacheDir,
  getModelsDir,
  listLocalAsrModels,
  resolveBinary,
} from "./env";
import { getSecret } from "./keychain";
import { proxyFetch } from "./proxy";
import { downloadYouTubeAudio } from "./adapters/youtube-audio";
import { findPublisherEpisode } from "./adapters/youtube-publisher";
import { extractYouTubeVideoIdFromUrl } from "./adapters/youtube-page";

export interface AsrChunkCheckpoint {
  chunkFiles: string[];
  chunkDurationSec: number;
  completedSegments: Array<{
    chunkIndex: number;
    segments: Array<{ start: number; end: number; orig: string }>;
  }>;
}

const activeControllers = new Map<string, AbortController>();
const activeChildren = new Map<string, ChildProcess>();
const modelDownloadStates = new Map<string, LocalModelDownloadState>();
const activeModelDownloadPromises = new Map<
  string,
  Promise<{ modelId: string; localPath: string; bytes: number }>
>();

export function parseSrtTimestamp(ts: string): number {
  const match = ts
    .trim()
    .match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!match) return 0;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3]);
  const ms = Number(match[4].padEnd(3, "0"));
  return Number((h * 3600 + m * 60 + s + ms / 1000).toFixed(2));
}

export function parseSrtOrVtt(
  content: string
): Array<{ start: number; end: number; orig: string }> {
  const blocks = content
    .replace(/\r\n/g, "\n")
    .replace(/^WEBVTT[^\n]*\n+/, "")
    .trim()
    .split(/\n{2,}/);

  const segments: Array<{ start: number; end: number; orig: string }> = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [rawStart, rawEnd] = lines[timeIdx].split("-->");
    const text = lines
      .slice(timeIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!text) continue;
    segments.push({
      start: parseSrtTimestamp(rawStart),
      end: parseSrtTimestamp(rawEnd),
      orig: text,
    });
  }
  return segments;
}

const NON_SPEECH_HALLUCINATION_RE =
  /^[\s♪♫♬♩🎵🎶()（）\[\]【】<>《》\-—·.。!！?？,，:：~～*]*(?:音乐|纯音乐|背景音乐|轻音乐|掌声|笑声|静音|空白|无声|music|bgm|applause|laughter|silence|blank_audio|inaudible|no\s+speech)?[\s♪♫♬♩🎵🎶()（）\[\]【】<>《》\-—·.。!！?？,，:：~～*]*$/i;

export function filterHallucinatedAsrSegments(
  segments: Array<{ start: number; end: number; orig: string }>
): Array<{ start: number; end: number; orig: string }> {
  const cleaned = segments
    .map((s) => ({
      ...s,
      orig: s.orig.replace(/\s+/g, " ").trim(),
    }))
    .filter((s) => {
      if (!s.orig) return false;
      if (/^[♪♫♬♩🎵🎶\s]+$/.test(s.orig)) return false;
      if (NON_SPEECH_HALLUCINATION_RE.test(s.orig)) return false;
      return true;
    });

  const result: Array<{ start: number; end: number; orig: string }> = [];
  let repeatCount = 0;
  let lastNorm = "";

  for (const seg of cleaned) {
    const norm = seg.orig.toLowerCase().replace(/[\s.,!?，。！？、]/g, "");
    if (norm && norm === lastNorm) {
      repeatCount += 1;
      if (repeatCount >= 3) continue;
    } else {
      lastNorm = norm;
      repeatCount = 1;
    }
    result.push(seg);
  }
  return result;
}

export function parseWhisperJson(
  rawJson: string
): Array<{ start: number; end: number; orig: string }> {
  const parsed = JSON.parse(rawJson) as {
    transcription?: Array<{
      offsets?: { from: number; to: number };
      text?: string;
    }>;
    segments?: Array<{ start: number; end: number; text?: string }>;
  };

  if (Array.isArray(parsed.transcription)) {
    return filterHallucinatedAsrSegments(
      parsed.transcription.map((item) => ({
        start: Number(((item.offsets?.from ?? 0) / 1000).toFixed(2)),
        end: Number(((item.offsets?.to ?? 0) / 1000).toFixed(2)),
        orig: (item.text ?? "").trim(),
      }))
    );
  }

  if (Array.isArray(parsed.segments)) {
    return filterHallucinatedAsrSegments(
      parsed.segments.map((item) => ({
        start: Number((item.start ?? 0).toFixed(2)),
        end: Number((item.end ?? 0).toFixed(2)),
        orig: (item.text ?? "").trim(),
      }))
    );
  }

  return [];
}

export async function runIsolatedSubprocess(
  command: string,
  args: string[],
  options?: {
    episodeId?: string;
    signal?: AbortSignal;
    onProgress?: (percent: number, line: string) => void;
    cwd?: string;
  }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(new Error("ASR 任务已被用户取消"));
      return;
    }

    const child = spawn(command, args, {
      cwd: options?.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    if (options?.episodeId) {
      activeChildren.set(options.episodeId, child);
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const clearKillTimer = () => {
      if (killTimer !== null) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const cleanup = () => {
      if (options?.episodeId && activeChildren.get(options.episodeId) === child) {
        activeChildren.delete(options.episodeId);
      }
      options?.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (!child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore ESRCH.
        }
      }
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error("ASR 任务已被用户取消"));
      }
      if (killTimer === null && child.exitCode === null && child.signalCode === null) {
        killTimer = setTimeout(() => {
          killTimer = null;
          try {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill("SIGKILL");
            }
          } catch {
            // Ignore ESRCH.
          }
        }, 1500);
        killTimer.unref?.();
      }
    };
    options?.signal?.addEventListener("abort", onAbort);

    const inspectProgress = (chunk: string) => {
      const pctMatch = chunk.match(/(\d{1,3})%/);
      if (pctMatch && options?.onProgress) {
        options.onProgress(Math.min(99, Number(pctMatch[1])), chunk.trim());
      }
    };

    child.stdout?.on("data", (buf: Buffer) => {
      const text = buf.toString("utf8");
      stdout += text;
      inspectProgress(text);
    });

    child.stderr?.on("data", (buf: Buffer) => {
      const text = buf.toString("utf8");
      stderr += text;
      inspectProgress(text);
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`ASR 子进程启动失败（${command}）：${err.message}`));
    });

    child.on("close", (code, sig) => {
      clearKillTimer();
      if (settled) return;
      settled = true;
      cleanup();
      if (options?.signal?.aborted) {
        reject(new Error("ASR 任务已被用户取消"));
        return;
      }
      if (sig) {
        const stderrDetail = stderr
          .replace(/\r/g, "")
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-3)
          .join(" | ")
          .slice(0, 260);
        const detailSuffix = stderrDetail ? `（${stderrDetail}）` : "";
        reject(
          new Error(
            `ASR 子进程异常中断（信号 ${sig}）${detailSuffix}，主程序未受影响，可直接重试`
          )
        );
        return;
      }
      if (code !== 0) {
        reject(
          new Error(
            `ASR 子进程退出码 ${code}：${stderr.trim().slice(-240) || "未知错误"}`
          )
        );
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export interface CloudAsrChunkPlan {
  chunkDurationSec: number;
  format: "wav" | "mp3";
  maxBytesWithoutSplit: number;
  forceTranscode: boolean;
}

export function getCloudAsrChunkPlan(
  provider: CloudAsrProviderId
): CloudAsrChunkPlan {
  switch (provider) {
    case "deepseek-asr":
      // DeepSeek /v1/tools/asr requires 16-bit PCM WAV or Ogg Opus, <= 120s and <= 8 MiB per request.
      return {
        chunkDurationSec: 90,
        format: "wav",
        maxBytesWithoutSplit: 7 * 1024 * 1024,
        forceTranscode: true,
      };
    case "zhipu-asr":
      // Zhipu GLM-ASR synchronous transcription accepts <= 30s per request.
      return {
        chunkDurationSec: 28,
        format: "mp3",
        maxBytesWithoutSplit: 4 * 1024 * 1024,
        forceTranscode: true,
      };
    case "doubao":
      // Volcengine Doubao Flash ASR recommends <= 5 min segments (base64 JSON payload).
      return {
        chunkDurationSec: 300,
        format: "mp3",
        maxBytesWithoutSplit: 12 * 1024 * 1024,
        forceTranscode: false,
      };
    case "siliconflow":
    case "stepfun-asr":
      // Text-only or SSE providers benefit from shorter 3-minute chunks for better timestamp density.
      return {
        chunkDurationSec: 180,
        format: "mp3",
        maxBytesWithoutSplit: 12 * 1024 * 1024,
        forceTranscode: false,
      };
    default:
      return {
        chunkDurationSec: 600,
        format: "mp3",
        maxBytesWithoutSplit: 18 * 1024 * 1024,
        forceTranscode: false,
      };
  }
}

export function resolveCloudAsrTranscriptionUrl(
  rawBaseUrl: string,
  provider: CloudAsrProviderId,
  model?: string
): string {
  const preset = getCloudAsrPreset(provider);
  const trimmed = (rawBaseUrl || preset.endpoint).trim().replace(/\/+$/, "");
  if (!trimmed) return preset.endpoint;

  if (provider === "deepseek-asr") {
    if (/\/tools\/asr$/i.test(trimmed) || /\/(?:audio\/)?transcriptions$/i.test(trimmed)) {
      return trimmed;
    }
    if (/^https?:\/\/api\.deepseek\.com(?:\/|$)/i.test(trimmed)) {
      if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed)) {
        return `${trimmed}/tools/asr`;
      }
      return `${trimmed}/v1/tools/asr`;
    }
  }

  if (provider === "doubao") {
    if (
      /\/auc\/bigmodel\/(?:recognize\/flash|submit|query)$/i.test(trimmed) ||
      /\/(?:audio\/)?transcriptions$/i.test(trimmed)
    ) {
      return trimmed;
    }
    if (/bytedance\.com|volces\.com|bytepluses\.com/i.test(trimmed)) {
      const apiV3Base = /\/api\/v3$/i.test(trimmed)
        ? trimmed
        : `${trimmed}/api/v3`;
      const normalizedModel = (model || "").trim().toLowerCase();
      if (
        normalizedModel.startsWith("volc.") &&
        !normalizedModel.includes("turbo")
      ) {
        return `${apiV3Base}/auc/bigmodel/submit`;
      }
      return `${apiV3Base}/auc/bigmodel/recognize/flash`;
    }
  }

  if (provider === "stepfun-asr") {
    if (/\/audio\/asr\/sse$/i.test(trimmed) || /\/(?:audio\/)?transcriptions$/i.test(trimmed)) {
      return trimmed;
    }
    const effectiveModel = (model || preset.defaultModel).toLowerCase();
    if (
      /api\.stepfun\.(?:com|ai)/i.test(trimmed) &&
      effectiveModel.includes("stepaudio")
    ) {
      return /\/v\d+$/i.test(trimmed)
        ? `${trimmed}/audio/asr/sse`
        : `${trimmed}/v1/audio/asr/sse`;
    }
  }

  if (/\/(?:audio\/)?transcriptions$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed) || /\/openai\/v\d+$/i.test(trimmed)) {
    return `${trimmed}/audio/transcriptions`;
  }
  return `${trimmed}/v1/audio/transcriptions`;
}

function parseDoubaoAsrCredentials(rawKey: string): {
  appKey?: string;
  accessKey?: string;
  apiKey?: string;
} {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as {
        appId?: string;
        app_id?: string;
        appKey?: string;
        app_key?: string;
        accessToken?: string;
        accessKey?: string;
        access_key?: string;
        token?: string;
      };
      const appKey = obj.appKey ?? obj.app_key ?? obj.appId ?? obj.app_id;
      const accessKey =
        obj.accessKey ?? obj.access_key ?? obj.accessToken ?? obj.token;
      if (appKey && accessKey) {
        return { appKey: appKey.trim(), accessKey: accessKey.trim() };
      }
    } catch {
      // Fall through to delimiter parsing.
    }
  }
  const sepIdx = trimmed.search(/[:|]/);
  if (sepIdx > 0 && sepIdx < trimmed.length - 1) {
    const left = trimmed.slice(0, sepIdx).trim();
    const right = trimmed.slice(sepIdx + 1).trim();
    if (/^\d{5,}$/.test(left) && right.length >= 8) {
      return { appKey: left, accessKey: right };
    }
  }
  return { apiKey: trimmed };
}

function formatCloudAsrFetchError(
  label: string,
  endpoint: string,
  err: unknown
): Error {
  if (err instanceof Error && err.name === "AbortError") {
    return new Error("ASR 任务已被用户取消");
  }
  const msg = err instanceof Error ? err.message : String(err);
  const cause =
    err instanceof Error && "cause" in err
      ? (err.cause as { code?: string; message?: string } | undefined)
      : undefined;
  const detail = [cause?.code, cause?.message].filter(Boolean).join(" ");
  return new Error(
    `云端 ASR (${label}) 网络请求失败：${msg}${detail ? ` (${detail})` : ""} [${endpoint}]（请检查「网络与代理」设置或接口地址）`
  );
}

function formatPlainTextToSegments(
  text: string,
  spanSec: number
): Array<{ start: number; end: number; orig: string }> {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const safeSpan = Math.max(2, Number.isFinite(spanSec) && spanSec > 0 ? spanSec : 30);
  const split = splitQwen3TextToTimedSegments(cleaned, 0, safeSpan);
  if (split.length > 0) return split;
  return [{ start: 0, end: Number(safeSpan.toFixed(2)), orig: cleaned }];
}

function parseOpenAiAsrResponseBody(
  rawText: string,
  fallbackSpanSec: number
): Array<{ start: number; end: number; orig: string }> {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.includes("-->")) {
    const parsedSrt = parseSrtOrVtt(trimmed);
    if (parsedSrt.length > 0) return parsedSrt;
  }
  try {
    const data = JSON.parse(trimmed) as {
      text?: string;
      duration?: number;
      duration_ms?: number;
      segments?: Array<{ start: number; end: number; text: string }>;
    };
    if (Array.isArray(data.segments) && data.segments.length > 0) {
      return data.segments
        .map((s) => ({
          start: Number((s.start ?? 0).toFixed(2)),
          end: Number((s.end ?? 0).toFixed(2)),
          orig: (s.text ?? "").trim(),
        }))
        .filter((s) => s.orig.length > 0);
    }
    const text = data.text?.trim();
    if (!text) return [];
    const span =
      typeof data.duration_ms === "number" && data.duration_ms > 0
        ? data.duration_ms / 1000
        : typeof data.duration === "number" && data.duration > 0
          ? data.duration
          : fallbackSpanSec;
    return formatPlainTextToSegments(text, span);
  } catch {
    return formatPlainTextToSegments(trimmed, fallbackSpanSec);
  }
}

export async function transcribeChunkWithCloudApi(
  chunkPath: string,
  options: {
    provider: CloudAsrProviderId;
    baseUrl?: string;
    model?: string;
    apiKey: string;
    language?: string;
    chunkDurationSec?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<Array<{ start: number; end: number; orig: string }>> {
  const preset = getCloudAsrPreset(options.provider);
  const doFetch = options.fetchImpl ?? proxyFetch;
  const audioBytes = fs.readFileSync(chunkPath);
  const ext = (path.extname(chunkPath).slice(1) || "mp3").toLowerCase();
  const mime =
    ext === "wav"
      ? "audio/wav"
      : ext === "ogg" || ext === "opus"
        ? "audio/ogg"
        : ext === "m4a"
          ? "audio/mp4"
          : ext === "flac"
            ? "audio/flac"
            : "audio/mpeg";
  const model = (options.model || preset.defaultModel).trim();
  const endpoint = resolveCloudAsrTranscriptionUrl(
    options.baseUrl || preset.endpoint,
    options.provider,
    model
  );
  const fallbackSpanSec =
    options.chunkDurationSec ?? getCloudAsrChunkPlan(options.provider).chunkDurationSec;

  const safeFetch = async (
    url: string,
    init: RequestInit
  ): Promise<Response> => {
    try {
      return await doFetch(url, init);
    } catch (err) {
      throw formatCloudAsrFetchError(preset.label, url, err);
    }
  };

  // 1. DeepSeek native ASR: POST https://api.deepseek.com/v1/tools/asr (multipart file only)
  if (
    options.provider === "deepseek-asr" &&
    /\/tools\/asr$/i.test(endpoint)
  ) {
    const form = new FormData();
    form.append(
      "file",
      new Blob([audioBytes], { type: mime }),
      path.basename(chunkPath)
    );
    const headers: Record<string, string> = {};
    if (options.apiKey?.trim()) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }
    const res = await safeFetch(endpoint, {
      method: "POST",
      headers,
      body: form,
      signal: options.signal,
    });
    if (!res.ok) {
      const errBody = (await res.text()).slice(0, 260);
      throw new Error(
        `云端 ASR (${preset.label}) 请求失败 (${res.status})：${errBody}`
      );
    }
    return parseOpenAiAsrResponseBody(await res.text(), fallbackSpanSec);
  }

  // 2. Volcengine Doubao V3 ASR (Flash volc.bigasr.auc_turbo + Standard async volc.seedasr.auc / volc.bigasr.auc with auto-fallback)
  if (
    options.provider === "doubao" &&
    /\/auc\/bigmodel\/(?:recognize\/flash|submit)$/i.test(endpoint)
  ) {
    const creds = parseDoubaoAsrCredentials(options.apiKey || "");
    const apiV3Base = endpoint.replace(
      /\/auc\/bigmodel\/(?:recognize\/flash|submit)$/i,
      ""
    );
    const explicitResource = model.startsWith("volc.") ? model : "";
    const candidateResources = Array.from(
      new Set(
        explicitResource
          ? [
              explicitResource,
              "volc.bigasr.auc_turbo",
              "volc.seedasr.auc",
              "volc.bigasr.auc",
            ]
          : ["volc.bigasr.auc_turbo", "volc.seedasr.auc", "volc.bigasr.auc"]
      )
    );

    const buildDoubaoHeaders = (
      resourceId: string,
      requestId: string
    ): Record<string, string> => {
      const h: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Api-Resource-Id": resourceId,
        "X-Api-Request-Id": requestId,
        "X-Api-Sequence": "-1",
      };
      if (creds.appKey && creds.accessKey) {
        h["X-Api-App-Key"] = creds.appKey;
        h["X-Api-Access-Key"] = creds.accessKey;
      } else if (creds.apiKey) {
        h["X-Api-Key"] = creds.apiKey;
      }
      return h;
    };

    const parseDoubaoPayload = (payload: {
      result?: {
        text?: string;
        utterances?: Array<{
          start_time?: number;
          end_time?: number;
          text?: string;
        }>;
      };
      audio_info?: { duration?: number };
    }): Array<{ start: number; end: number; orig: string }> => {
      const utterances = payload.result?.utterances;
      if (Array.isArray(utterances) && utterances.length > 0) {
        return utterances
          .map((u) => ({
            start: Number(((u.start_time ?? 0) / 1000).toFixed(2)),
            end: Number(((u.end_time ?? 0) / 1000).toFixed(2)),
            orig: (u.text ?? "").trim(),
          }))
          .filter((s) => s.orig.length > 0);
      }
      const text = payload.result?.text?.trim() ?? "";
      const durSec =
        typeof payload.audio_info?.duration === "number" &&
        payload.audio_info.duration > 0
          ? payload.audio_info.duration / 1000
          : fallbackSpanSec;
      return formatPlainTextToSegments(text, durSec);
    };

    const audioBase64 = audioBytes.toString("base64");
    const audioFormat = ext === "m4a" ? "mp4" : ext;
    let lastErrMsg = "";

    for (let i = 0; i < candidateResources.length; i++) {
      const resourceId = candidateResources[i];
      const requestId = crypto.randomUUID();
      const headers = buildDoubaoHeaders(resourceId, requestId);
      const isTurbo = resourceId.includes("turbo");
      const targetUrl = isTurbo
        ? `${apiV3Base}/auc/bigmodel/recognize/flash`
        : `${apiV3Base}/auc/bigmodel/submit`;

      const res = await safeFetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          user: { uid: creds.appKey || "arbok-user" },
          audio: isTurbo
            ? { data: audioBase64 }
            : { data: audioBase64, format: audioFormat },
          request: {
            model_name: "bigmodel",
            enable_itn: true,
            enable_punc: true,
            show_utterances: true,
          },
        }),
        signal: options.signal,
      });

      const apiStatusCode = res.headers.get("x-api-status-code");
      const apiStatusMsg = res.headers.get("x-api-message");
      const ok = res.ok && (!apiStatusCode || apiStatusCode === "20000000");

      if (!ok) {
        const bodySnippet = (await res.text()).slice(0, 260);
        lastErrMsg = `云端 ASR (${preset.label}) 请求失败 (${res.status}${apiStatusCode ? ` / ${apiStatusCode}` : ""})：${apiStatusMsg || bodySnippet}`;
        const canRetryResource =
          i < candidateResources.length - 1 &&
          (res.status === 403 ||
            res.status === 400 ||
            apiStatusCode === "45000030" ||
            apiStatusCode === "55000000" ||
            /45000030|55000000|resource not granted|mismatched/i.test(
              `${apiStatusMsg || ""} ${bodySnippet}`
            ));
        if (canRetryResource) {
          continue;
        }
        throw new Error(
          `${lastErrMsg}（提示：请在「偏好设置 → 语音转写」确认已填写豆包语音控制台 API Key（勿用方舟密钥），并在火山引擎控制台开通对应 Resource ID：volc.bigasr.auc_turbo / volc.seedasr.auc）`
        );
      }

      if (isTurbo) {
        const payload = (await res.json()) as {
          result?: {
            text?: string;
            utterances?: Array<{
              start_time?: number;
              end_time?: number;
              text?: string;
            }>;
          };
          audio_info?: { duration?: number };
        };
        return parseDoubaoPayload(payload);
      }

      // Standard async AUC (volc.seedasr.auc / volc.bigasr.auc): poll /auc/bigmodel/query
      const queryUrl = `${apiV3Base}/auc/bigmodel/query`;
      const logId = res.headers.get("x-tt-logid");
      const queryHeaders: Record<string, string> = { ...headers };
      if (logId) {
        queryHeaders["X-Tt-Logid"] = logId;
      }
      const pollIntervalMs = process.env.NODE_ENV === "test" ? 5 : 1500;
      const maxPolls = 90;

      for (let attempt = 0; attempt < maxPolls; attempt++) {
        if (options.signal?.aborted) {
          throw new Error("ASR 任务已被用户取消");
        }
        if (attempt > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, pollIntervalMs);
            options.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(new Error("ASR 任务已被用户取消"));
              },
              { once: true }
            );
          });
        }
        const qRes = await safeFetch(queryUrl, {
          method: "POST",
          headers: queryHeaders,
          body: "{}",
          signal: options.signal,
        });
        const qCode = qRes.headers.get("x-api-status-code");
        const qMsg = qRes.headers.get("x-api-message");
        if (qCode === "20000001" || qCode === "20000002") {
          continue;
        }
        if (!qRes.ok || (qCode && qCode !== "20000000")) {
          const qBody = (await qRes.text()).slice(0, 260);
          throw new Error(
            `云端 ASR (${preset.label} / ${resourceId}) 查询失败 (${qRes.status}${qCode ? ` / ${qCode}` : ""})：${qMsg || qBody}`
          );
        }
        const payload = (await qRes.json()) as {
          result?: {
            text?: string;
            utterances?: Array<{
              start_time?: number;
              end_time?: number;
              text?: string;
            }>;
          };
          audio_info?: { duration?: number };
        };
        return parseDoubaoPayload(payload);
      }

      throw new Error(
        `云端 ASR (${preset.label} / ${resourceId}) 轮询超时，请稍后点击断点重试`
      );
    }

    throw new Error(
      lastErrMsg ||
        `云端 ASR (${preset.label}) 请求失败，请检查豆包语音 API Key 与 Resource ID 权限`
    );
  }

  // 3. StepFun StepAudio SSE ASR: POST /v1/audio/asr/sse with JSON base64 payload
  if (
    options.provider === "stepfun-asr" &&
    /\/audio\/asr\/sse$/i.test(endpoint)
  ) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (options.apiKey?.trim()) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }
    const res = await safeFetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        audio: { data: audioBytes.toString("base64") },
        input: {
          transcription: {
            model,
            language: options.language || undefined,
            enable_itn: true,
          },
          format: { type: ext === "m4a" ? "mp4" : ext },
        },
      }),
      signal: options.signal,
    });

    if (res.ok) {
      const rawSse = await res.text();
      const textParts: string[] = [];
      let finalText = "";
      for (const line of rawSse.split(/\r?\n/)) {
        const cleaned = line.replace(/^data:\s*/, "").trim();
        if (!cleaned || cleaned === "[DONE]") continue;
        try {
          const ev = JSON.parse(cleaned) as {
            type?: string;
            delta?: string;
            text?: string;
            transcript?: string;
          };
          if (typeof ev.delta === "string") textParts.push(ev.delta);
          if (typeof ev.text === "string" && ev.text.trim()) {
            finalText = ev.text.trim();
          } else if (typeof ev.transcript === "string" && ev.transcript.trim()) {
            finalText = ev.transcript.trim();
          }
        } catch {
          // Ignore non-JSON SSE control lines.
        }
      }
      const combined = finalText || textParts.join("").trim();
      return formatPlainTextToSegments(combined, fallbackSpanSec);
    }

    if (res.status !== 404 && res.status !== 405) {
      throw new Error(
        `云端 ASR (${preset.label}) 请求失败 (${res.status})：${(await res.text()).slice(0, 260)}`
      );
    }
    // Fall through to standard OpenAI /audio/transcriptions if SSE route is not supported by custom gateway.
  }

  // 4. OpenAI-compatible multipart /audio/transcriptions (Groq, OpenAI, SiliconFlow, Zhipu, StepFun fallback, Local)
  const transcribeEndpoint = /\/audio\/asr\/sse$/i.test(endpoint)
    ? endpoint.replace(/\/audio\/asr\/sse$/i, "/audio/transcriptions")
    : endpoint;

  const isOpenAiNewTranscribe =
    options.provider === "openai" &&
    /(?:gpt-4o|transcribe)/i.test(model) &&
    !/whisper/i.test(model);
  const omitResponseFormat =
    options.provider === "siliconflow" || options.provider === "zhipu-asr";
  const initialResponseFormat: "verbose_json" | "json" | null =
    omitResponseFormat
      ? null
      : isOpenAiNewTranscribe || options.provider === "stepfun-asr"
        ? "json"
        : "verbose_json";

  const sendMultipart = async (
    responseFormat: "verbose_json" | "json" | null
  ): Promise<Response> => {
    const form = new FormData();
    form.append(
      "file",
      new Blob([audioBytes], { type: mime }),
      path.basename(chunkPath)
    );
    form.append("model", model);
    if (responseFormat) {
      form.append("response_format", responseFormat);
    }
    if (options.provider === "zhipu-asr") {
      form.append("stream", "false");
    }
    if (
      options.language &&
      options.provider !== "siliconflow" &&
      options.provider !== "zhipu-asr"
    ) {
      form.append("language", options.language);
    }

    const headers: Record<string, string> = {};
    if (options.apiKey?.trim()) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }

    return safeFetch(transcribeEndpoint, {
      method: "POST",
      headers,
      body: form,
      signal: options.signal,
    });
  };

  let res = await sendMultipart(initialResponseFormat);
  if (!res.ok && initialResponseFormat === "verbose_json" && (res.status === 400 || res.status === 422)) {
    const firstErr = await res.text();
    if (/response_format|verbose_json|unsupported|invalid/i.test(firstErr)) {
      res = await sendMultipart("json");
    } else {
      throw new Error(
        `云端 ASR (${preset.label}) 请求失败 (${res.status})：${firstErr.slice(0, 260)}`
      );
    }
  }

  if (!res.ok) {
    throw new Error(
      `云端 ASR (${preset.label}) 请求失败 (${res.status})：${(await res.text()).slice(0, 260)}`
    );
  }

  return parseOpenAiAsrResponseBody(await res.text(), fallbackSpanSec);
}

export async function transcribeChunksWithCheckpoint(
  episodeId: string,
  chunkFiles: string[],
  options: {
    chunkDurationSec: number;
    provider: CloudAsrProviderId;
    baseUrl?: string;
    model?: string;
    apiKey: string;
    language?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    ignoreCheckpoint?: boolean;
    onProgress?: (state: AsrJobState) => void;
  }
): Promise<TranscriptSegment[]> {
  const existing = options.ignoreCheckpoint ? null : getAsrJob(episodeId);
  const existingCkpt = existing?.checkpoint as AsrChunkCheckpoint | undefined;
  const completedMap = new Map<
    number,
    Array<{ start: number; end: number; orig: string }>
  >();

  if (
    existingCkpt?.completedSegments &&
    existingCkpt.chunkDurationSec === options.chunkDurationSec &&
    existingCkpt.chunkFiles.length === chunkFiles.length &&
    existingCkpt.chunkFiles.every((f, idx) => f === chunkFiles[idx])
  ) {
    for (const entry of existingCkpt.completedSegments) {
      completedMap.set(entry.chunkIndex, entry.segments);
    }
  }

  const persistCheckpoint = (
    status: AsrJobState["status"],
    message: string,
    error?: string
  ) => {
    const completedChunks = completedMap.size;
    const progress =
      chunkFiles.length > 0
        ? Math.min(99, Math.round((completedChunks / chunkFiles.length) * 100))
        : 0;
    const job: AsrJobState & { checkpoint: AsrChunkCheckpoint } = {
      episodeId,
      engine: "cloud",
      provider: options.provider,
      status,
      progress: status === "completed" ? 100 : progress,
      message,
      completedChunks,
      totalChunks: chunkFiles.length,
      error,
      updatedAt: Date.now(),
      checkpoint: {
        chunkFiles,
        chunkDurationSec: options.chunkDurationSec,
        completedSegments: [...completedMap.entries()].map(
          ([chunkIndex, segments]) => ({ chunkIndex, segments })
        ),
      },
    };
    saveAsrJob(job);
    options.onProgress?.(job);
  };

  for (let idx = 0; idx < chunkFiles.length; idx++) {
    if (options.signal?.aborted) {
      persistCheckpoint("cancelled", "已取消云端转写");
      throw new Error("ASR 任务已被用户取消");
    }
    if (completedMap.has(idx)) {
      continue;
    }

    persistCheckpoint(
      "transcribing",
      `正在转写第 ${idx + 1}/${chunkFiles.length} 段音频…`
    );

    try {
      const rawSegs = await transcribeChunkWithCloudApi(chunkFiles[idx], options);
      const offset = idx * options.chunkDurationSec;
      const adjusted = rawSegs.map((seg) => ({
        start: Number((seg.start + offset).toFixed(2)),
        end: Number((seg.end + offset).toFixed(2)),
        orig: seg.orig,
      }));
      completedMap.set(idx, adjusted);
      const partialMerged = [...completedMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .flatMap(([, segs]) => segs);
      if (partialMerged.length > 0 && chunkFiles.length > 1) {
        persistAlignedTranscript(episodeId, partialMerged, {
          triggerLiveTranslate: true,
        });
      }
      persistCheckpoint(
        "transcribing",
        `已完成 ${completedMap.size}/${chunkFiles.length} 段转写`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "云端转写失败";
      persistCheckpoint("failed", "部分分片转写失败，支持从断点重试", msg);
      throw err;
    }
  }

  const merged = [...completedMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([, segs]) => segs);

  const saved = persistAlignedTranscript(episodeId, merged, { isFinal: true });
  persistCheckpoint("completed", `转写完成，共生成 ${saved.length} 条字幕`);
  return saved;
}

const liveTranslateInFlight = new Set<string>();

async function triggerLiveBackgroundTranslation(
  episodeId: string,
  translationPair: string
): Promise<void> {
  if (liveTranslateInFlight.has(episodeId)) return;
  liveTranslateInFlight.add(episodeId);
  try {
    const { translateEpisodeTranscript } = await import("./llm");
    await translateEpisodeTranscript(episodeId, {
      force: false,
      translationPair: translationPair as Parameters<
        typeof translateEpisodeTranscript
      >[1] extends { translationPair?: infer P }
        ? P
        : never,
      batchSize: 12,
      concurrency: 2,
      timeoutMs: 25_000,
    });
  } catch {
    // Live translation is best-effort and must never fail the active ASR job.
  } finally {
    liveTranslateInFlight.delete(episodeId);
  }
}

function persistAlignedTranscript(
  episodeId: string,
  rawSegments: Array<{ start: number; end: number; orig: string }>,
  options?: { isFinal?: boolean; triggerLiveTranslate?: boolean }
): TranscriptSegment[] {
  const settings = getAppSettings();
  let prepared: Array<{
    start: number;
    end: number;
    orig: string;
    zh?: string;
    words?: TranscriptSegment["words"];
  }> = rawSegments;

  if (
    prepared.length >= 5 &&
    needsSentencing(
      prepared.map((s, idx) => ({
        id: idx + 1,
        start: s.start,
        end: s.end,
        orig: s.orig,
      }))
    )
  ) {
    prepared = smartResegmentTranscript(
      prepared.map((s, idx) => ({
        id: idx + 1,
        start: s.start,
        end: s.end,
        orig: s.orig,
      }))
    );
  }

  if (settings.asrAlign !== false) {
    prepared = attachWordTimingsAndConfidence(prepared);
  }

  const targetKey = settings.translationPair || "auto-zh";
  const tm = loadEpisodeTranslationMemory(episodeId, targetKey);
  const withTm = prepared.map((seg) => {
    const hit = lookupTranslationMemory(tm, seg.orig);
    return hit?.t ? { ...seg, zh: hit.t } : seg;
  });

  const saved = replaceEpisodeTranscript(episodeId, withTm);

  if (
    options?.triggerLiveTranslate &&
    targetKey !== "off" &&
    saved.some((s) => !s.zh?.trim())
  ) {
    void triggerLiveBackgroundTranslation(episodeId, targetKey);
  }

  return saved;
}

function getEpisodeHotwordsPrompt(episodeId: string): {
  hotwords: string[];
  whisperPrompt: string;
  qwenPrompt: string;
} {
  const ep = getEpisodeById(episodeId);
  const about = `${ep?.title ?? ""} ${ep?.channel ?? ""} ${ep?.description ?? ""}`;
  const hotwords = buildAsrHotwords({
    about,
    showGlossary: loadShowGlossary(ep?.subId),
    episodeGlossary: loadEpisodeGlossary(episodeId),
  });
  const whisperPrompt = buildWhisperPromptWithHotwords(ep?.title ?? "", hotwords, 160);
  const qwenPrompt = hotwords.length > 0 ? hotwords.slice(0, 24).join(", ") : " ";
  return { hotwords, whisperPrompt, qwenPrompt };
}

function inferAudioExtension(url: string, contentType: string | null): string {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("wav")) return "wav";
  if (ct.includes("mp4") || ct.includes("m4a") || ct.includes("aac")) return "m4a";
  if (ct.includes("ogg")) return "ogg";
  if (ct.includes("flac")) return "flac";
  if (ct.includes("mpeg") || ct.includes("mp3")) return "mp3";
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const m = pathname.match(/\.(mp3|m4a|wav|ogg|flac|aac)(?:$|\?)/);
    if (m) return m[1] === "aac" ? "m4a" : m[1];
  } catch {
    // Fallback to mp3.
  }
  return "mp3";
}

function buildDirectAudioHeaders(audioUrl: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };
  if (/bilivideo\.com|hdslb\.com|akamaized\.net.*upgcxcode/i.test(audioUrl)) {
    headers.Referer = "https://www.bilibili.com/";
    headers.Origin = "https://www.bilibili.com";
    const cookie = getSecret("auth:bilibili");
    if (cookie) {
      headers.Cookie = cookie.includes("SESSDATA=")
        ? cookie
        : `SESSDATA=${cookie}`;
    }
  } else if (/xiaoyuzhoufm\.com|xyzcdn\.net/i.test(audioUrl)) {
    headers.Referer = "https://www.xiaoyuzhoufm.com/";
  }
  return headers;
}

export async function downloadDirectAudioFile(
  audioUrl: string,
  cacheDir: string,
  signal: AbortSignal,
  onStatus: (msg: string, progress: number) => void,
  fetchImpl: typeof fetch = proxyFetch
): Promise<string> {
  onStatus("正在直连下载音频…", 6);
  const res = await fetchImpl(audioUrl, {
    headers: buildDirectAudioHeaders(audioUrl),
    redirect: "follow",
    signal,
  });
  if (!res.ok || !res.body || /text\/html|application\/json/i.test(res.headers.get("content-type") ?? "")) {
    throw new Error(`音频直链下载失败 (${res.status})：${audioUrl}`);
  }

  const ext = inferAudioExtension(res.url || audioUrl, res.headers.get("content-type"));
  const finalPath = path.join(cacheDir, `source.${ext}`);
  const tempPath = `${finalPath}.part`;
  const totalBytes = Number(res.headers.get("content-length") ?? "0");

  const writer = fs.createWriteStream(tempPath);
  const reader = res.body.getReader();
  let downloadedBytes = 0;
  let lastEmitAt = 0;

  try {
    while (true) {
      if (signal.aborted) {
        throw new Error("ASR 任务已被用户取消");
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        writer.write(Buffer.from(value));
        downloadedBytes += value.byteLength;
        const now = Date.now();
        if (now - lastEmitAt >= 300) {
          lastEmitAt = now;
          const mbDone = (downloadedBytes / (1024 * 1024)).toFixed(1);
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.round((downloadedBytes / totalBytes) * 100));
            const mbTotal = (totalBytes / (1024 * 1024)).toFixed(1);
            onStatus(
              `正在下载播客音频… ${pct}%（${mbDone} / ${mbTotal} MB）`,
              Math.max(6, Math.min(22, Math.round(6 + pct * 0.16)))
            );
          } else {
            onStatus(`正在下载播客音频… 已下载 ${mbDone} MB`, 14);
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      writer.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    if (downloadedBytes < 1024) {
      throw new Error("下载到的音频文件为空或已损坏");
    }
    fs.renameSync(tempPath, finalPath);
    return finalPath;
  } catch (err) {
    writer.destroy();
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true });
    }
    throw err;
  }
}

async function ensureEpisodeAudioFile(
  episodeId: string,
  pageUrl: string,
  audioUrl: string | undefined,
  localFilePath: string | undefined,
  signal: AbortSignal,
  onStatus: (msg: string, progress: number) => void,
  fetchImpl: typeof fetch = proxyFetch,
  options?: { platform?: string; force?: boolean }
): Promise<string> {
  if (localFilePath && fs.existsSync(localFilePath) && fs.statSync(localFilePath).size > 1024) {
    return localFilePath;
  }

  const cacheDir = path.join(getAudioCacheDir(), episodeId);
  if (options?.force && fs.existsSync(cacheDir)) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  const existingAudio = fs
    .readdirSync(cacheDir)
    .find(
      (f) =>
        /\.(wav|mp3|m4a|ogg|flac|webm|mp4|opus)$/i.test(f) &&
        !f.startsWith("chunk_") &&
        !f.endsWith(".part") &&
        fs.statSync(path.join(cacheDir, f)).size > 1024
    );
  if (existingAudio) {
    return path.join(cacheDir, existingAudio);
  }

  const tryDirectDownload = async (url: string): Promise<string | null> => {
    try {
      return await downloadDirectAudioFile(
        url,
        cacheDir,
        signal,
        onStatus,
        fetchImpl
      );
    } catch (err) {
      if (signal.aborted) throw err;
      return null;
    }
  };

  if (audioUrl && /^https?:\/\//i.test(audioUrl)) {
    const direct = await tryDirectDownload(audioUrl);
    if (direct) return direct;

    // Refresh expired Bilibili/YouTube signed audio stream URLs before falling back to yt-dlp.
    if (options?.platform === "bilibili" && pageUrl) {
      try {
        onStatus("音频直链已过期，正在刷新 B站音频流地址…", 8);
        const { resolveBilibiliStream } = await import("./adapters/bilibili");
        const fresh = await resolveBilibiliStream(pageUrl, {
          fetchSubtitles: false,
          fetchImpl,
        });
        if (fresh.audioUrl || fresh.videoUrl) {
          const freshUrl = fresh.audioUrl ?? fresh.videoUrl!;
          updateEpisodeFields(episodeId, {
            audioUrl: fresh.audioUrl,
            videoUrl: fresh.videoUrl,
            streamExpiresAt: fresh.streamExpiresAt,
          });
          const retried = await tryDirectDownload(freshUrl);
          if (retried) return retried;
        }
      } catch {
        // Proceed to yt-dlp fallback below.
      }
    } else if (options?.platform === "youtube" && pageUrl) {
      try {
        onStatus("音频直链已过期，正在刷新 YouTube 音频流地址…", 8);
        const { resolveYouTubeStreamAndSubtitles } = await import(
          "./adapters/youtube"
        );
        const fresh = await resolveYouTubeStreamAndSubtitles(pageUrl, {
          fetchSubtitles: false,
          fetchImpl,
        });
        if (fresh.audioUrl || fresh.videoUrl) {
          const freshUrl = fresh.audioUrl ?? fresh.videoUrl!;
          updateEpisodeFields(episodeId, {
            audioUrl: fresh.audioUrl,
            videoUrl: fresh.videoUrl,
            streamExpiresAt: fresh.streamExpiresAt,
          });
          const retried = await tryDirectDownload(freshUrl);
          if (retried) return retried;
        }
      } catch {
        // Proceed to yt-dlp fallback below.
      }
    }
  }

  if (options?.platform === "youtube") {
    const videoId = extractYouTubeVideoIdFromUrl(pageUrl);
    if (!videoId) throw new Error("无法识别 YouTube 视频链接。");
    const ep = getEpisodeById(episodeId);
    if (ep) {
      const published = await findPublisherEpisode(ep, videoId, fetchImpl, signal);
      if (published?.audioUrl) {
        onStatus("已匹配同一期官方播客，正在下载音频…", 6);
        const file = await tryDirectDownload(published.audioUrl);
        if (file) {
          if (published.durationSec) updateEpisodeFields(episodeId, { durationSec: published.durationSec });
          return file;
        }
      }
    }
    onStatus("正在下载 YouTube 音频…", 12);
    await downloadYouTubeAudio(videoId, episodeId, path.join(cacheDir, "source.%(ext)s"), signal);
    const output = fs.readdirSync(cacheDir).find(name =>
      /^source\.\w+$/.test(name) && !name.endsWith(".part") &&
      fs.statSync(path.join(cacheDir, name)).size > 1024);
    if (!output) throw new Error("未下载到可用的 YouTube 音频。");
    return path.join(cacheDir, output);
  }

  const home = process.env.HOME ?? "";
  const ytdlp = resolveBinary([
    path.join(home, ".local", "bin", "yt-dlp"),
    "/opt/homebrew/bin/yt-dlp",
    "/usr/local/bin/yt-dlp",
    "yt-dlp",
  ]);
  if (!ytdlp) {
    throw new Error("未检测到 yt-dlp，请先安装（brew install yt-dlp）或指定本地音频路径");
  }

  onStatus("正在通过 yt-dlp 拉取单集音频…", 12);
  const outTemplate = path.join(cacheDir, "source.%(ext)s");
  const args = ["-x", "--audio-format", "mp3", "--no-playlist", "-o", outTemplate];

  const ffmpegForYtDlp = resolveBinary([
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg",
  ]);
  if (ffmpegForYtDlp) {
    args.push("--ffmpeg-location", path.dirname(ffmpegForYtDlp));
  }

  if (options?.platform === "bilibili" || /bilibili\.com|b23\.tv/i.test(pageUrl)) {
    args.push("--add-header", "Referer:https://www.bilibili.com/");
    const biliCookie = getSecret("auth:bilibili");
    if (biliCookie) {
      const cookieVal = biliCookie.includes("SESSDATA=")
        ? biliCookie
        : `SESSDATA=${biliCookie}`;
      args.push("--add-header", `Cookie:${cookieVal}`);
    }
  }

  const settings = getAppSettings();
  if (settings.proxyMode === "custom" && settings.proxyUrl) {
    args.push("--proxy", settings.proxyUrl);
  }
  args.push(pageUrl);

  await runIsolatedSubprocess(ytdlp, args, { episodeId, signal });

  const downloaded = fs
    .readdirSync(cacheDir)
    .find((f) => f.startsWith("source.") && !f.endsWith(".part"));
  if (!downloaded) {
    throw new Error("音频下载完成但未找到输出文件");
  }
  const fullPath = path.join(cacheDir, downloaded);
  return fullPath;
}

function buildPcm16MonoWavHeader(dataBytes: number, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

function extractWavDataChunk(wavBuf: Buffer): Buffer | null {
  if (
    wavBuf.length < 44 ||
    wavBuf.toString("ascii", 0, 4) !== "RIFF" ||
    wavBuf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  while (offset + 8 <= wavBuf.length) {
    const chunkId = wavBuf.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(wavBuf.length, dataStart + chunkSize);
    if (chunkId === "data") {
      return wavBuf.subarray(dataStart, dataEnd);
    }
    offset = dataStart + chunkSize + (chunkSize % 2);
  }
  return null;
}

export function canUseMacAfconvert(): boolean {
  return process.platform === "darwin" && fs.existsSync("/usr/bin/afconvert");
}

/**
 * macOS native zero-dependency fallback when ffmpeg is unavailable:
 * uses /usr/bin/afconvert to transcode to 16kHz 16-bit mono PCM WAV and
 * slices the PCM payload in pure Node.js.
 */
async function splitAudioWithAfconvertToWav(
  episodeId: string,
  audioPath: string,
  chunkDir: string,
  chunkDurationSec: number,
  signal: AbortSignal
): Promise<string[]> {
  fs.mkdirSync(/*turbopackIgnore: true*/ chunkDir, { recursive: true });
  const existingChunks = fs
    .readdirSync(/*turbopackIgnore: true*/ chunkDir)
    .filter((f) => f.startsWith("chunk_") && f.endsWith(".wav"))
    .sort()
    .map((f) => path.join(/*turbopackIgnore: true*/ chunkDir, f));
  if (existingChunks.length > 0) {
    return existingChunks;
  }

  const fullWavPath = path.join(chunkDir, "_afconvert_full.wav");
  try {
    await runIsolatedSubprocess(
      "/usr/bin/afconvert",
      ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", audioPath, fullWavPath],
      { episodeId, signal }
    );
    const wavBuf = fs.readFileSync(fullWavPath);
    const pcm = extractWavDataChunk(wavBuf);
    if (!pcm || pcm.length === 0) {
      throw new Error("macOS afconvert 转码输出 WAV 无有效音频数据");
    }

    const bytesPerSec = 16000 * 2;
    const maxChunkBytes = Math.max(bytesPerSec, Math.floor(chunkDurationSec) * bytesPerSec);
    const outFiles: string[] = [];
    for (let idx = 0, pos = 0; pos < pcm.length; idx += 1, pos += maxChunkBytes) {
      const slice = pcm.subarray(pos, Math.min(pcm.length, pos + maxChunkBytes));
      if (slice.length === 0) break;
      const chunkPath = path.join(
        chunkDir,
        `chunk_${String(idx).padStart(3, "0")}.wav`
      );
      fs.writeFileSync(
        chunkPath,
        Buffer.concat([buildPcm16MonoWavHeader(slice.length, 16000), slice])
      );
      outFiles.push(chunkPath);
    }
    return outFiles;
  } finally {
    if (fs.existsSync(fullWavPath)) {
      fs.rmSync(fullWavPath, { force: true });
    }
  }
}

async function splitAudioForCloud(
  episodeId: string,
  audioPath: string,
  plan: CloudAsrChunkPlan,
  signal: AbortSignal
): Promise<string[]> {
  const stat = fs.statSync(audioPath);
  const ext = path.extname(audioPath).slice(1).toLowerCase();
  const formatMatches =
    (plan.format === "wav" && ext === "wav") ||
    (plan.format === "mp3" && ext === "mp3");
  if (!plan.forceTranscode && formatMatches && stat.size <= plan.maxBytesWithoutSplit) {
    return [audioPath];
  }

  const ffmpeg = resolveBinary([
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg",
  ]);
  if (!ffmpeg) {
    if (canUseMacAfconvert()) {
      const fallbackChunkDir = path.join(
        getAudioCacheDir(),
        episodeId,
        `chunks_wav_${plan.chunkDurationSec}`
      );
      return splitAudioWithAfconvertToWav(
        episodeId,
        audioPath,
        fallbackChunkDir,
        plan.chunkDurationSec,
        signal
      );
    }
    if (plan.format === "wav" && ext !== "wav") {
      throw new Error(
        "DeepSeek ASR 仅支持 16-bit PCM WAV / Opus 格式，请先安装 ffmpeg（brew install ffmpeg）以自动转码切分音频。"
      );
    }
    return [audioPath];
  }

  const targetExt = plan.format;
  const chunkDir = path.join(
    getAudioCacheDir(),
    episodeId,
    `chunks_${targetExt}_${plan.chunkDurationSec}`
  );
  fs.mkdirSync(chunkDir, { recursive: true });
  const existingChunks = fs
    .readdirSync(chunkDir)
    .filter((f) => f.startsWith("chunk_") && f.endsWith(`.${targetExt}`))
    .sort()
    .map((f) => path.join(chunkDir, f));
  if (existingChunks.length > 0) {
    return existingChunks;
  }

  const pattern = path.join(chunkDir, `chunk_%03d.${targetExt}`);
  const ffmpegArgs =
    targetExt === "wav"
      ? [
          "-y",
          "-i",
          audioPath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          "-f",
          "segment",
          "-segment_time",
          String(plan.chunkDurationSec),
          pattern,
        ]
      : [
          "-y",
          "-i",
          audioPath,
          "-vn",
          "-f",
          "segment",
          "-segment_time",
          String(plan.chunkDurationSec),
          "-c:a",
          "libmp3lame",
          "-b:a",
          "64k",
          pattern,
        ];

  await runIsolatedSubprocess(ffmpeg, ffmpegArgs, { episodeId, signal });

  return fs
    .readdirSync(chunkDir)
    .filter((f) => f.startsWith("chunk_") && f.endsWith(`.${targetExt}`))
    .sort()
    .map((f) => path.join(chunkDir, f));
}

const LOCAL_WHISPER_CHUNK_SEC = 180;
const LOCAL_QWEN3_CHUNK_SEC = 25;

export function parseQwen3AsrOutput(rawStdout: string): string {
  let text = rawStdout.replace(/\r\n/g, "\n").trim();
  if (!text) return "";

  const asrTagIdx = text.lastIndexOf("<asr_text>");
  if (asrTagIdx !== -1) {
    text = text.slice(asrTagIdx + "<asr_text>".length);
  } else {
    text = text.replace(/^language\s+[A-Za-z][A-Za-z\s-]{0,24}(?:\n|:|\s{2,})/i, "");
  }

  text = text
    .replace(/<\|[^|>]+\|>/g, "")
    .replace(/<\/?(?:think|asr_text|s)>/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!text || NON_SPEECH_HALLUCINATION_RE.test(text)) return "";
  return text;
}

export function splitQwen3TextToTimedSegments(
  text: string,
  offsetSec: number,
  chunkDurationSec: number
): Array<{ start: number; end: number; orig: string }> {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const safeDur = Math.max(1, chunkDurationSec);

  const rawPieces = cleaned
    .split(/(?<=[。？！?!])\s*|(?<=\.)\s+(?=[A-Z0-9\u4e00-\u9fff])/)
    .map((p) => p.trim())
    .filter(Boolean);

  const mergedPieces: string[] = [];
  for (const piece of rawPieces) {
    const prev = mergedPieces[mergedPieces.length - 1];
    if (prev && prev.length < 14 && prev.length + piece.length <= 72) {
      mergedPieces[mergedPieces.length - 1] = `${prev} ${piece}`.trim();
    } else {
      mergedPieces.push(piece);
    }
  }

  const pieces = mergedPieces.length > 0 ? mergedPieces : [cleaned];
  const totalWeight = pieces.reduce((acc, p) => acc + Math.max(1, p.length), 0);
  let cursor = offsetSec;

  const segments = pieces.map((piece, idx) => {
    const share = (Math.max(1, piece.length) / totalWeight) * safeDur;
    const start = Number(cursor.toFixed(2));
    const end =
      idx === pieces.length - 1
        ? Number((offsetSec + safeDur).toFixed(2))
        : Number((cursor + share).toFixed(2));
    cursor += share;
    return { start, end: Math.max(start + 0.4, end), orig: piece };
  });

  return filterHallucinatedAsrSegments(segments);
}

function estimatePcm16kMonoWavDuration(filePath: string, fallbackSec: number): number {
  try {
    if (!filePath.toLowerCase().endsWith(".wav")) return fallbackSec;
    const size = fs.statSync(filePath).size;
    if (size <= 44) return fallbackSec;
    const sec = (size - 44) / 32000;
    return sec > 0.3 && sec < 3600 ? Number(sec.toFixed(2)) : fallbackSec;
  } catch {
    return fallbackSec;
  }
}

async function downloadFileWithMirrorFallback(
  downloadUrl: string,
  targetPath: string,
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (downloadedBytes: number, totalBytes: number, percent: number) => void;
  }
): Promise<number> {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const partPath = `${targetPath}.part`;
  const doFetch = options?.fetchImpl ?? proxyFetch;
  const candidateUrls = [downloadUrl];
  if (downloadUrl.startsWith("https://huggingface.co/")) {
    candidateUrls.push(
      downloadUrl.replace("https://huggingface.co/", "https://hf-mirror.com/")
    );
  }

  let res: Response | null = null;
  let lastError = "";
  for (const url of candidateUrls) {
    try {
      const attempt = await doFetch(url, {
        redirect: "follow",
        signal: options?.signal,
        headers: { "User-Agent": "Arbok/1.0 (macOS)" },
      });
      if (attempt.ok && attempt.body) {
        res = attempt;
        break;
      }
      lastError = `模型下载失败 (${attempt.status})：${url}`;
    } catch (err) {
      if (options?.signal?.aborted) throw new Error("ASR 任务已被用户取消");
      lastError = `模型下载网络异常：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  if (!res || !res.body) {
    throw new Error(lastError || `模型下载失败：${downloadUrl}`);
  }

  const totalBytes = Number(res.headers.get("content-length") || 0);
  const reader = res.body.getReader();
  const writeStream = fs.createWriteStream(partPath);
  let bytes = 0;

  try {
    while (true) {
      if (options?.signal?.aborted) {
        throw new Error("ASR 任务已被用户取消");
      }
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      const percent =
        totalBytes > 0
          ? Math.min(99, Math.round((bytes / totalBytes) * 100))
          : Math.min(95, Math.round((bytes / (100 * 1024 * 1024)) * 100));
      options?.onProgress?.(bytes, totalBytes, percent);
      if (!writeStream.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => writeStream.once("drain", resolve));
      }
    }
    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on("error", reject);
    });
    if (bytes === 0) {
      throw new Error("模型下载完成但文件内容为空");
    }
    fs.renameSync(partPath, targetPath);
    return bytes;
  } catch (err) {
    writeStream.destroy();
    if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    throw err;
  }
}

async function splitAudioForLocalWhisper(
  episodeId: string,
  audioPath: string,
  chunkDurationSec: number,
  signal: AbortSignal,
  subdir = "local_chunks"
): Promise<string[]> {
  const ffmpeg = resolveBinary([
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg",
  ]);
  if (!ffmpeg) {
    if (canUseMacAfconvert()) {
      const fallbackDir = path.join(getAudioCacheDir(), episodeId, subdir);
      return splitAudioWithAfconvertToWav(
        episodeId,
        audioPath,
        fallbackDir,
        chunkDurationSec,
        signal
      );
    }
    return [audioPath];
  }

  const chunkDir = path.join(getAudioCacheDir(), episodeId, subdir);
  fs.mkdirSync(/*turbopackIgnore: true*/ chunkDir, { recursive: true });
  const existingChunks = fs
    .readdirSync(/*turbopackIgnore: true*/ chunkDir)
    .filter((f) => f.startsWith("chunk_") && f.endsWith(".wav"))
    .sort()
    .map((f) => path.join(/*turbopackIgnore: true*/ chunkDir, f));
  if (existingChunks.length > 0) {
    return existingChunks;
  }

  const pattern = path.join(chunkDir, "chunk_%03d.wav");
  await runIsolatedSubprocess(
    ffmpeg,
    [
      "-y",
      "-i",
      audioPath,
      "-f",
      "segment",
      "-segment_time",
      String(chunkDurationSec),
      "-ar",
      "16000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      pattern,
    ],
    { episodeId, signal }
  );

  const created = fs
    .readdirSync(/*turbopackIgnore: true*/ chunkDir)
    .filter((f) => f.startsWith("chunk_") && f.endsWith(".wav"))
    .sort()
    .map((f) => path.join(/*turbopackIgnore: true*/ chunkDir, f));

  return created.length > 0 ? created : [audioPath];
}

export async function runLocalQwen3AsrJob(
  episodeId: string,
  audioPath: string,
  options: {
    modelPath: string;
    mmprojPath: string;
    mmprojDownloadUrl?: string;
    providerLabel?: string;
    binaryOverride?: string;
    signal?: AbortSignal;
    ignoreCheckpoint?: boolean;
    fetchImpl?: typeof fetch;
    onProgress?: (state: AsrJobState) => void;
  }
): Promise<TranscriptSegment[]> {
  const mtmdBin =
    options.binaryOverride ??
    resolveBinary([
      "/opt/homebrew/bin/llama-mtmd-cli",
      "/usr/local/bin/llama-mtmd-cli",
      "llama-mtmd-cli",
    ]);
  if (!mtmdBin) {
    throw new Error("未检测到 llama-mtmd-cli，请执行 brew install llama.cpp 安装 Qwen3-ASR 本地运行引擎");
  }

  const providerLabel = options.providerLabel ?? "Qwen3-ASR 0.6B (llama.cpp)";
  const saveQwenState = (
    status: AsrJobState["status"],
    progress: number,
    message: string,
    completedChunks: number,
    totalChunks: number,
    checkpoint?: AsrChunkCheckpoint,
    error?: string
  ) => {
    const state: AsrJobState & { checkpoint?: AsrChunkCheckpoint } = {
      episodeId,
      engine: "local",
      provider: providerLabel,
      status,
      progress,
      message,
      completedChunks,
      totalChunks,
      error,
      updatedAt: Date.now(),
      checkpoint,
    };
    saveAsrJob(state);
    options.onProgress?.(state);
  };

  const mmprojPath = options.mmprojPath;
  if (!fs.existsSync(mmprojPath) || fs.statSync(mmprojPath).size === 0) {
    const workspaceMirror = path.join(
      process.cwd(),
      "data",
      "models",
      path.basename(mmprojPath)
    );
    if (
      workspaceMirror !== mmprojPath &&
      fs.existsSync(workspaceMirror) &&
      fs.statSync(workspaceMirror).size > 0
    ) {
      fs.mkdirSync(path.dirname(mmprojPath), { recursive: true });
      fs.copyFileSync(workspaceMirror, mmprojPath);
    } else if (options.mmprojDownloadUrl) {
      saveQwenState(
        "downloading",
        16,
        "首次使用 Qwen3-ASR 0.6B，正在自动补充音频编码器组件（mmproj，约 204 MB）…",
        0,
        1
      );
      await downloadFileWithMirrorFallback(options.mmprojDownloadUrl, mmprojPath, {
        fetchImpl: options.fetchImpl,
        signal: options.signal,
        onProgress: (_done, _total, pct) => {
          saveQwenState(
            "downloading",
            Math.max(16, Math.min(22, 16 + Math.round(pct * 0.06))),
            `正在补充 Qwen3-ASR 音频编码器组件（${pct}%）…`,
            0,
            1
          );
        },
      });
    } else {
      throw new Error("缺少 Qwen3-ASR 音频编码器文件（mmproj-Qwen3-ASR-0.6B-Q8_0.gguf），请在设置中重新下载模型");
    }
  }

  const existing = options.ignoreCheckpoint ? null : getAsrJob(episodeId);
  const existingCkpt =
    existing?.engine === "local" && existing.provider === providerLabel
      ? (existing.checkpoint as AsrChunkCheckpoint | undefined)
      : undefined;

  saveQwenState(
    "splitting",
    22,
    "正在使用 Qwen3-ASR 0.6B 切分 16kHz 音频分片（支持边转边看字幕）…",
    existingCkpt?.completedSegments.length ?? 0,
    existingCkpt?.chunkFiles.length ?? 1,
    existingCkpt
  );

  const chunks = await splitAudioForLocalWhisper(
    episodeId,
    audioPath,
    LOCAL_QWEN3_CHUNK_SEC,
    options.signal ?? new AbortController().signal,
    "qwen3_chunks"
  );

  const completedMap = new Map<
    number,
    Array<{ start: number; end: number; orig: string }>
  >();
  if (
    existingCkpt?.chunkDurationSec === LOCAL_QWEN3_CHUNK_SEC &&
    existingCkpt.chunkFiles.length === chunks.length
  ) {
    for (const entry of existingCkpt.completedSegments) {
      completedMap.set(entry.chunkIndex, entry.segments);
    }
  }

  const buildCheckpoint = (): AsrChunkCheckpoint => ({
    chunkFiles: chunks,
    chunkDurationSec: LOCAL_QWEN3_CHUNK_SEC,
    completedSegments: [...completedMap.entries()].map(
      ([chunkIndex, segments]) => ({ chunkIndex, segments })
    ),
  });

  const flushMergedTranscript = (isFinal = false): TranscriptSegment[] => {
    const merged = [...completedMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .flatMap(([, segs]) => segs);
    if (merged.length === 0) return [];
    return persistAlignedTranscript(episodeId, merged, {
      isFinal,
      triggerLiveTranslate: !isFinal && chunks.length > 1,
    });
  };

  try {
    let runningOffset = 0;
    const chunkDurations = chunks.map((file) =>
      estimatePcm16kMonoWavDuration(file, LOCAL_QWEN3_CHUNK_SEC)
    );

    for (let idx = 0; idx < chunks.length; idx++) {
      const chunkDur = chunkDurations[idx] ?? LOCAL_QWEN3_CHUNK_SEC;
      const offset = runningOffset;
      runningOffset += chunkDur;

      if (options.signal?.aborted) {
        saveQwenState(
          "cancelled",
          Math.round((completedMap.size / Math.max(1, chunks.length)) * 100),
          "已取消本地 Qwen3-ASR 转写（已完成分片已保留）",
          completedMap.size,
          chunks.length,
          buildCheckpoint()
        );
        throw new Error("ASR 任务已被用户取消");
      }
      if (completedMap.has(idx)) {
        continue;
      }

      const basePct = 24 + Math.round((completedMap.size / chunks.length) * 74);
      saveQwenState(
        "transcribing",
        Math.min(98, basePct),
        chunks.length > 1
          ? `正在使用 Qwen3-ASR 0.6B 转写第 ${idx + 1}/${chunks.length} 段…`
          : "正在使用 Qwen3-ASR 0.6B 本地转写…",
        completedMap.size,
        chunks.length,
        buildCheckpoint()
      );

      const { qwenPrompt } = getEpisodeHotwordsPrompt(episodeId);
      const args = [
        "-m", options.modelPath, "--mmproj", mmprojPath, "--audio", chunks[idx],
        "-p", qwenPrompt, "--temp", "0", "-n", "1024",
      ];
      const processOptions = { episodeId, signal: options.signal };
      const { stdout } = await runIsolatedSubprocess(mtmdBin, args, processOptions)
        .catch((error) => {
          if (options.signal?.aborted || !/command buffer failure|ggml_metal|MTLCommandBuffer/i.test(String(error))) {
            throw error;
          }
          saveQwenState(
            "transcribing", basePct, `图形处理器运行失败，正在用 CPU 重试第 ${idx + 1}/${chunks.length} 段…`,
            completedMap.size, chunks.length, buildCheckpoint()
          );
          return runIsolatedSubprocess(mtmdBin, [
            ...args, "--no-mmproj-offload", "--gpu-layers", "0",
          ], processOptions);
        });

      const parsedText = parseQwen3AsrOutput(stdout);
      const segs = splitQwen3TextToTimedSegments(parsedText, offset, chunkDur);
      completedMap.set(idx, segs);

      const savedSoFar = flushMergedTranscript();
      const donePct = Math.min(
        99,
        24 + Math.round((completedMap.size / chunks.length) * 75)
      );
      saveQwenState(
        "transcribing",
        donePct,
        chunks.length > 1
          ? `Qwen3-ASR 已完成 ${completedMap.size}/${chunks.length} 段，已生成 ${savedSoFar.length} 句字幕（可边听边看）`
          : `Qwen3-ASR 已生成 ${savedSoFar.length} 句字幕`,
        completedMap.size,
        chunks.length,
        buildCheckpoint()
      );
    }

    const finalSaved = flushMergedTranscript();
    if (finalSaved.length === 0) {
      throw new Error("Qwen3-ASR 运行结束但未识别到有效语音内容");
    }

    saveQwenState(
      "completed",
      100,
      `Qwen3-ASR 0.6B 本地转写完成，共生成 ${finalSaved.length} 条字幕`,
      chunks.length,
      chunks.length,
      buildCheckpoint()
    );
    return finalSaved;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Qwen3-ASR 本地转写失败";
    const cancelled = options.signal?.aborted;
    saveQwenState(
      cancelled ? "cancelled" : "failed",
      Math.round((completedMap.size / Math.max(1, chunks.length)) * 100),
      cancelled
        ? "已取消本地 Qwen3-ASR 转写"
        : "Qwen3-ASR 本地转写失败（支持断点重试）",
      completedMap.size,
      chunks.length,
      buildCheckpoint(),
      cancelled ? undefined : message
    );
    throw err;
  }
}

function resolveWhisperCompatibleModel(explicitModelPath?: string): {
  modelPath: string;
  providerLabel: string;
  fallbackNotice?: string;
} {
  if (explicitModelPath && fs.existsSync(explicitModelPath)) {
    return { modelPath: explicitModelPath, providerLabel: "whisper.cpp" };
  }
  const models = listLocalAsrModels();
  const settings = getAppSettings();
  const preferred = models.find((m) => m.id === settings.localAsrModelId);

  if (preferred?.installed && preferred.engine === "whisper.cpp" && preferred.localPath) {
    return { modelPath: preferred.localPath, providerLabel: preferred.name };
  }

  const whisperInstalled = models.filter(
    (m) => m.engine === "whisper.cpp" && m.installed && Boolean(m.localPath)
  );
  if (whisperInstalled.length > 0) {
    const chosen = whisperInstalled[0];
    const fallbackNotice =
      preferred?.engine === "qwen3-asr"
        ? `本机未检测到 llama-mtmd-cli（请运行 brew install llama.cpp），已自动切换 ${chosen.name}（whisper.cpp）`
        : undefined;
    return {
      modelPath: chosen.localPath!,
      providerLabel: chosen.name,
      fallbackNotice,
    };
  }

  if (preferred?.engine === "qwen3-asr") {
    throw new Error(
      "本机尚未安装 llama-mtmd-cli（运行 Qwen3-ASR 0.6B 需要执行 brew install llama.cpp）；也可在「偏好设置 → 语音转写 (ASR)」中下载 Whisper 模型或切换云端服务。"
    );
  }
  throw new Error("尚未下载本地 Whisper 模型，请在「偏好设置 → 语音转写 (ASR)」中先下载模型");
}

export async function runLocalWhisperJob(
  episodeId: string,
  audioPath: string,
  options?: {
    modelPath?: string;
    language?: string;
    binaryOverride?: string;
    binaryArgsOverride?: string[];
    signal?: AbortSignal;
    ignoreCheckpoint?: boolean;
    onProgress?: (state: AsrJobState) => void;
  }
): Promise<TranscriptSegment[]> {
  if (!options?.binaryArgsOverride && !options?.modelPath) {
    const settings = getAppSettings();
    const models = listLocalAsrModels();
    const preferred = models.find((m) => m.id === settings.localAsrModelId);
    if (preferred?.engine === "qwen3-asr" && preferred.installed && preferred.localPath) {
      const mtmdBin = resolveBinary([
        "/opt/homebrew/bin/llama-mtmd-cli",
        "/usr/local/bin/llama-mtmd-cli",
        "llama-mtmd-cli",
      ]);
      if (mtmdBin) {
        const mmprojFilename =
          preferred.companionFilename ?? "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf";
        const mmprojPath = path.join(
          path.dirname(preferred.localPath),
          mmprojFilename
        );
        return runLocalQwen3AsrJob(episodeId, audioPath, {
          modelPath: preferred.localPath,
          mmprojPath,
          mmprojDownloadUrl: preferred.companionDownloadUrl,
          providerLabel: preferred.name,
          binaryOverride: mtmdBin,
          signal: options?.signal,
          ignoreCheckpoint: options?.ignoreCheckpoint,
          onProgress: options?.onProgress,
        });
      }
    }
  }

  const whisperBin =
    options?.binaryOverride ??
    resolveBinary([
      "/opt/homebrew/bin/whisper-cli",
      "/usr/local/bin/whisper-cli",
      "whisper-cli",
      "whisper-cpp",
    ]);

  if (!whisperBin) {
    const settings = getAppSettings();
    const models = listLocalAsrModels();
    const preferred = models.find((m) => m.id === settings.localAsrModelId);
    if (preferred?.engine === "qwen3-asr") {
      const mtmdBin = resolveBinary([
        "/opt/homebrew/bin/llama-mtmd-cli",
        "/usr/local/bin/llama-mtmd-cli",
        "llama-mtmd-cli",
      ]);
      if (mtmdBin && !preferred.installed) {
        throw new Error(
          `尚未下载本地模型（${preferred.name}），请在「偏好设置 → 语音转写 (ASR)」中下载模型或切换为云端 ASR。`
        );
      }
      if (!mtmdBin) {
        throw new Error(
          "未检测到本地离线 ASR 引擎（llama-mtmd-cli / whisper-cli），请重新安装 Arbok 或执行 brew install llama.cpp whisper-cpp，也可切换为云端 ASR。"
        );
      }
    }
    throw new Error(
      "未检测到 whisper-cli，请重新安装 Arbok 或执行 brew install whisper-cpp 安装本地引擎，也可切换为云端 ASR。"
    );
  }

  let resolvedModel: {
    modelPath: string;
    providerLabel: string;
    fallbackNotice?: string;
  } = { modelPath: "", providerLabel: "whisper.cpp" };

  if (!options?.binaryArgsOverride) {
    resolvedModel = resolveWhisperCompatibleModel(options?.modelPath);
  }

  const outDir = path.join(getAudioCacheDir(), episodeId);
  fs.mkdirSync(outDir, { recursive: true });

  // Direct single-run mode for custom args overrides (used by unit tests).
  if (options?.binaryArgsOverride) {
    const outPrefix = path.join(outDir, "local_asr_output");
    const updateJob = (
      status: AsrJobState["status"],
      progress: number,
      message: string,
      error?: string
    ) => {
      const state: AsrJobState = {
        episodeId,
        engine: "local",
        provider: resolvedModel.providerLabel,
        status,
        progress,
        message,
        completedChunks: status === "completed" ? 1 : 0,
        totalChunks: 1,
        error,
        updatedAt: Date.now(),
      };
      saveAsrJob(state);
      options?.onProgress?.(state);
    };

    updateJob("transcribing", 15, "正在独立子进程中执行本地离线 ASR 转写…");
    try {
      const { stdout } = await runIsolatedSubprocess(
        whisperBin,
        options.binaryArgsOverride,
        {
          episodeId,
          signal: options.signal,
          onProgress: (pct) => {
            updateJob("transcribing", Math.max(15, pct), `本地离线转写进度 ${pct}%`);
          },
        }
      );

      const jsonFile = `${outPrefix}.json`;
      let rawSegments: Array<{ start: number; end: number; orig: string }> = [];
      if (fs.existsSync(jsonFile)) {
        rawSegments = parseWhisperJson(fs.readFileSync(jsonFile, "utf8"));
      } else if (stdout.trim().startsWith("{")) {
        rawSegments = parseWhisperJson(stdout);
      } else if (stdout.includes("-->")) {
        rawSegments = parseSrtOrVtt(stdout);
      }
      if (rawSegments.length === 0) {
        throw new Error("本地 ASR 运行结束但未解析到有效字幕段");
      }
      const saved = replaceEpisodeTranscript(episodeId, rawSegments);
      updateJob("completed", 100, `本地离线转写完成，共生成 ${saved.length} 条字幕`);
      return saved;
    } catch (err) {
      const message = err instanceof Error ? err.message : "本地 ASR 子进程失败";
      const cancelled = options.signal?.aborted;
      updateJob(
        cancelled ? "cancelled" : "failed",
        0,
        cancelled ? "已取消本地离线转写" : "本地离线转写失败（主程序安全运行）",
        cancelled ? undefined : message
      );
      throw err;
    }
  }

  // SubCast-style chunked progressive local transcription with checkpoint & live updates.
  const existing = options?.ignoreCheckpoint ? null : getAsrJob(episodeId);
  const existingCkpt =
    existing?.engine === "local"
      ? (existing.checkpoint as AsrChunkCheckpoint | undefined)
      : undefined;

  const saveLocalState = (
    status: AsrJobState["status"],
    progress: number,
    message: string,
    completedChunks: number,
    totalChunks: number,
    checkpoint?: AsrChunkCheckpoint,
    error?: string
  ) => {
    const state: AsrJobState & { checkpoint?: AsrChunkCheckpoint } = {
      episodeId,
      engine: "local",
      provider: resolvedModel.providerLabel,
      status,
      progress,
      message,
      completedChunks,
      totalChunks,
      error,
      updatedAt: Date.now(),
      checkpoint,
    };
    saveAsrJob(state);
    options?.onProgress?.(state);
  };

  saveLocalState(
    "splitting",
    22,
    resolvedModel.fallbackNotice
      ? `${resolvedModel.fallbackNotice}，正在切分 16kHz 音频分片…`
      : "正在将音频切分为 3 分钟分片（支持边转边看字幕）…",
    0,
    1
  );

  const chunks = await splitAudioForLocalWhisper(
    episodeId,
    audioPath,
    LOCAL_WHISPER_CHUNK_SEC,
    options?.signal ?? new AbortController().signal
  );

  const completedMap = new Map<
    number,
    Array<{ start: number; end: number; orig: string }>
  >();
  if (
    existingCkpt?.chunkDurationSec === LOCAL_WHISPER_CHUNK_SEC &&
    existingCkpt.chunkFiles.length === chunks.length
  ) {
    for (const entry of existingCkpt.completedSegments) {
      completedMap.set(entry.chunkIndex, entry.segments);
    }
  }

  const buildCheckpoint = (): AsrChunkCheckpoint => ({
    chunkFiles: chunks,
    chunkDurationSec: LOCAL_WHISPER_CHUNK_SEC,
    completedSegments: [...completedMap.entries()].map(
      ([chunkIndex, segments]) => ({ chunkIndex, segments })
    ),
  });

  const flushMergedTranscript = (isFinal = false): TranscriptSegment[] => {
    const merged = [...completedMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .flatMap(([, segs]) => segs);
    if (merged.length === 0) return [];
    return persistAlignedTranscript(episodeId, merged, {
      isFinal,
      triggerLiveTranslate: !isFinal && chunks.length > 1,
    });
  };

  try {
    for (let idx = 0; idx < chunks.length; idx++) {
      if (options?.signal?.aborted) {
        saveLocalState(
          "cancelled",
          Math.round((completedMap.size / Math.max(1, chunks.length)) * 100),
          "已取消本地离线转写（已完成分片已保留）",
          completedMap.size,
          chunks.length,
          buildCheckpoint()
        );
        throw new Error("ASR 任务已被用户取消");
      }
      if (completedMap.has(idx)) {
        continue;
      }

      const basePct = 24 + Math.round((completedMap.size / chunks.length) * 74);
      const chunkNote =
        chunks.length > 1
          ? `正在本地转写第 ${idx + 1}/${chunks.length} 段（${resolvedModel.providerLabel}）…`
          : `正在本地转写（${resolvedModel.providerLabel}）…`;
      saveLocalState(
        "transcribing",
        Math.min(98, basePct),
        chunkNote,
        completedMap.size,
        chunks.length,
        buildCheckpoint()
      );

      const chunkOutPrefix = path.join(outDir, `local_chunk_${idx}`);
      const { whisperPrompt } = getEpisodeHotwordsPrompt(episodeId);
      const args = [
        "-m",
        resolvedModel.modelPath,
        "-f",
        chunks[idx],
        "-l",
        options?.language || "auto",
        ...(whisperPrompt ? ["--prompt", whisperPrompt] : []),
        "-sns",
        "-oj",
        "-of",
        chunkOutPrefix,
        "--print-progress",
      ];

      const { stdout } = await runIsolatedSubprocess(whisperBin, args, {
        episodeId,
        signal: options?.signal,
        onProgress: (pct) => {
          const chunkSpan = 74 / Math.max(1, chunks.length);
          const overall = Math.min(
            99,
            Math.round(24 + completedMap.size * chunkSpan + (pct / 100) * chunkSpan)
          );
          saveLocalState(
            "transcribing",
            overall,
            chunks.length > 1
              ? `正在本地转写第 ${idx + 1}/${chunks.length} 段（本段 ${pct}%）`
              : `本地离线转写进度 ${pct}%`,
            completedMap.size,
            chunks.length,
            buildCheckpoint()
          );
        },
      });

      const jsonFile = `${chunkOutPrefix}.json`;
      let rawSegments: Array<{ start: number; end: number; orig: string }> = [];
      if (fs.existsSync(jsonFile)) {
        rawSegments = parseWhisperJson(fs.readFileSync(jsonFile, "utf8"));
      } else if (stdout.trim().startsWith("{")) {
        rawSegments = parseWhisperJson(stdout);
      } else if (stdout.includes("-->")) {
        rawSegments = parseSrtOrVtt(stdout);
      }

      const offset = chunks.length > 1 ? idx * LOCAL_WHISPER_CHUNK_SEC : 0;
      const adjusted = rawSegments.map((seg) => ({
        start: Number((seg.start + offset).toFixed(2)),
        end: Number((seg.end + offset).toFixed(2)),
        orig: seg.orig,
      }));
      completedMap.set(idx, adjusted);

      const savedSoFar = flushMergedTranscript();
      const donePct = Math.min(
        99,
        24 + Math.round((completedMap.size / chunks.length) * 75)
      );
      saveLocalState(
        "transcribing",
        donePct,
        chunks.length > 1
          ? `已完成 ${completedMap.size}/${chunks.length} 段，已生成 ${savedSoFar.length} 句字幕（可边听边看）`
          : `已生成 ${savedSoFar.length} 句字幕`,
        completedMap.size,
        chunks.length,
        buildCheckpoint()
      );
    }

    const finalSaved = flushMergedTranscript();
    if (finalSaved.length === 0) {
      throw new Error("本地 ASR 运行结束但未解析到有效字幕段");
    }

    saveLocalState(
      "completed",
      100,
      `本地离线转写完成，共生成 ${finalSaved.length} 条字幕`,
      chunks.length,
      chunks.length,
      buildCheckpoint()
    );
    return finalSaved;
  } catch (err) {
    const message = err instanceof Error ? err.message : "本地 ASR 子进程失败";
    const cancelled = options?.signal?.aborted;
    saveLocalState(
      cancelled ? "cancelled" : "failed",
      Math.round((completedMap.size / Math.max(1, chunks.length)) * 100),
      cancelled
        ? "已取消本地离线转写"
        : "本地离线转写失败（主程序安全运行，支持断点重试）",
      completedMap.size,
      chunks.length,
      buildCheckpoint(),
      cancelled ? undefined : message
    );
    throw err;
  }
}

function resolveCloudApiKeyForProvider(provider: CloudAsrProviderId): string {
  const fallbackLlmKeyMap: Partial<Record<CloudAsrProviderId, string>> = {
    doubao: "tts:doubao-tts",
    "deepseek-asr": "llm:deepseek",
    siliconflow: "llm:siliconflow",
    openai: "llm:openai",
    "zhipu-asr": "llm:zhipu",
  };
  const fallbackKeyName = fallbackLlmKeyMap[provider];
  return (
    getSecret(`asr:${provider}`) ||
    (fallbackKeyName ? getSecret(fallbackKeyName) : null) ||
    ""
  );
}

export function validateAsrReadiness(
  engine: AsrEngine,
  settings = getAppSettings()
): void {
  if (engine === "cloud") {
    const cloudPreset = getCloudAsrPreset(settings.cloudAsrProvider);
    const cloudKey = resolveCloudApiKeyForProvider(settings.cloudAsrProvider);
    if (cloudPreset.requiresKey !== false && !cloudKey) {
      throw new Error(
        `尚未配置云端 ASR (${cloudPreset.pillLabel}) 的 API Key，请在「偏好设置 → 语音转写」中配置，或切换为本地离线引擎。`
      );
    }
    const chunkPlan = getCloudAsrChunkPlan(settings.cloudAsrProvider);
    if (chunkPlan.format === "wav") {
      const ffmpeg = resolveBinary([
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "ffmpeg",
      ]);
      if (!ffmpeg && !canUseMacAfconvert()) {
        throw new Error(
          `${cloudPreset.pillLabel} 需要转码为 16-bit PCM WAV，当前未检测到 ffmpeg，请安装 ffmpeg（brew install ffmpeg）或重新安装 Arbok。`
        );
      }
    }
    return;
  }

  // Local offline ASR pre-flight check
  const models = listLocalAsrModels();
  const preferred = models.find((m) => m.id === settings.localAsrModelId);
  const mtmdBin = resolveBinary([
    "/opt/homebrew/bin/llama-mtmd-cli",
    "/usr/local/bin/llama-mtmd-cli",
    "llama-mtmd-cli",
  ]);
  const whisperBin = resolveBinary([
    "/opt/homebrew/bin/whisper-cli",
    "/usr/local/bin/whisper-cli",
    "whisper-cli",
    "whisper-cpp",
  ]);
  const hasInstalledWhisper = models.some(
    (m) => m.engine === "whisper.cpp" && m.installed && Boolean(m.localPath)
  );

  if (preferred?.engine === "qwen3-asr") {
    if (preferred.installed && preferred.localPath && mtmdBin) {
      return;
    }
    if (hasInstalledWhisper && whisperBin) {
      return;
    }
    if (!mtmdBin && !whisperBin) {
      throw new Error(
        "未检测到本地离线 ASR 引擎（llama-mtmd-cli / whisper-cli），请重新安装 Arbok 或执行 brew install llama.cpp whisper-cpp，也可切换为云端 ASR。"
      );
    }
    if (!preferred.installed) {
      throw new Error(
        `尚未下载本地语音模型（${preferred.name}），请点击「配置 ASR 引擎」下载模型，或切换为云端 ASR。`
      );
    }
    throw new Error(
      "本机尚未安装 llama-mtmd-cli（运行 Qwen3-ASR 0.6B 需要重新安装 Arbok 或执行 brew install llama.cpp）；也可在「偏好设置 → 语音转写」中下载 Whisper 模型或切换云端服务。"
    );
  }

  if (!whisperBin) {
    throw new Error(
      "未检测到 whisper-cli，请重新安装 Arbok 或执行 brew install whisper-cpp 安装本地引擎，也可切换为云端 ASR。"
    );
  }
  if (!hasInstalledWhisper) {
    throw new Error(
      "尚未下载本地 Whisper 模型，请点击「配置 ASR 引擎」下载模型，或切换为云端 ASR。"
    );
  }
}

export function startAsrJob(
  episodeId: string,
  options?: {
    engine?: AsrEngine;
    localAudioPath?: string;
    demoFallback?: boolean;
    force?: boolean;
  }
): AsrJobState {
  const ep = getEpisodeById(episodeId);
  if (!ep) {
    throw new Error(`未找到单集 ${episodeId}`);
  }

  const settings = getAppSettings();
  const engine = options?.engine ?? settings.asrEngine;

  // Fail fast with clear message BEFORE creating a background job or downloading audio
  validateAsrReadiness(engine, settings);

  cancelAsrJob(episodeId);

  const force = Boolean(options?.force);
  const providerLabel = engine === "cloud" ? settings.cloudAsrProvider
    : listLocalAsrModels().find(model => model.id === settings.localAsrModelId)?.name
      ?? settings.localAsrModelId;
  const previous = !force && !options?.localAudioPath ? getAsrJob(episodeId) : null;
  const resume = previous?.engine === engine && previous.provider === providerLabel &&
    previous.status !== "completed" && previous.checkpoint ? previous : null;

  const controller = new AbortController();
  activeControllers.set(episodeId, controller);

  const initial: AsrJobState = {
    episodeId,
    engine,
    provider: providerLabel,
    status: "downloading",
    progress: 5,
    message: force
      ? "准备从头重新生成字幕（跳过旧断点）…"
      : engine === "cloud"
        ? "准备云端 ASR 任务…"
        : "准备本地离线 ASR 子进程…",
    completedChunks: resume?.completedChunks ?? 0,
    totalChunks: resume?.totalChunks ?? 1,
    updatedAt: Date.now(),
  };
  const preparing = { ...initial, checkpoint: resume?.checkpoint };
  saveAsrJob(preparing);
  updateEpisodeFields(episodeId, { subtitleStatus: "transcribing" });

  void (async () => {
    try {
      const cloudPreset = getCloudAsrPreset(settings.cloudAsrProvider);
      const cloudKey = resolveCloudApiKeyForProvider(settings.cloudAsrProvider);
      const hasRealAudioSource =
        Boolean(options?.localAudioPath && fs.existsSync(options.localAudioPath)) ||
        Boolean(ep.localFilePath && fs.existsSync(ep.localFilePath)) ||
        Boolean(ep.audioUrl && /^https?:\/\//i.test(ep.audioUrl)) ||
        !/arbok/i.test(ep.pageUrl);

      if (engine === "cloud" && cloudPreset.requiresKey !== false && !cloudKey) {
        throw new Error(
          `尚未配置云端 ASR (${cloudPreset.pillLabel}) 的 API Key，请在「偏好设置 → 语音转写」中配置，或切换为本地离线引擎。`
        );
      }

      if (!hasRealAudioSource && options?.demoFallback) {
        throw new Error("当前为演示占位链接，请导入真实的播客/YouTube/B站链接或提供本地音频文件路径进行真实转写。");
      }

      if (!force && ep.platform === "podcast" && ep.subId && !options?.localAudioPath) {
        const sub = listSubscriptions().find((s) => s.id === ep.subId);
        if (sub?.sourceUrl) {
          saveAsrJob({
            ...preparing,
            status: "downloading",
            progress: 4,
            message: "先检查播客 RSS 是否自带官方时间戳字幕…",
            updatedAt: Date.now(),
          });
          const official = await fetchPodcastOfficialTranscriptForEpisode(
            sub.sourceUrl,
            {
              externalId: ep.externalId,
              audioUrl: ep.audioUrl,
              title: ep.title,
            }
          );
          if (official.length > 0) {
            const saved = replaceEpisodeTranscript(episodeId, official);
            saveAsrJob({
              ...initial,
              status: "completed",
              progress: 100,
              completedChunks: 1,
              totalChunks: 1,
              message: `已获取播客 RSS 自带官方字幕，共 ${saved.length} 句`,
              updatedAt: Date.now(),
            });
            return;
          }
        }
      }

      const audioPath = await ensureEpisodeAudioFile(
        episodeId,
        ep.pageUrl,
        ep.audioUrl,
        options?.localAudioPath ?? ep.localFilePath,
        controller.signal,
        (msg, progress) => {
          saveAsrJob({
            ...preparing,
            status: "downloading",
            progress,
            message: msg,
            updatedAt: Date.now(),
          });
        },
        proxyFetch,
        { platform: ep.platform, force }
      );

      if (engine === "local") {
        await runLocalWhisperJob(episodeId, audioPath, {
          language: ep.language,
          signal: controller.signal,
          ignoreCheckpoint: force,
        });
      } else {
        const chunkPlan = getCloudAsrChunkPlan(settings.cloudAsrProvider);
        saveAsrJob({
          ...preparing,
          status: "splitting",
          progress: 25,
          message:
            chunkPlan.format === "wav"
              ? `正在转码为 16kHz WAV 并按 ${chunkPlan.chunkDurationSec} 秒切分音频…`
              : "正在检查音频体积并切分片段…",
          updatedAt: Date.now(),
        });
        const chunks = await splitAudioForCloud(
          episodeId,
          audioPath,
          chunkPlan,
          controller.signal
        );
        await transcribeChunksWithCheckpoint(episodeId, chunks, {
          chunkDurationSec: chunkPlan.chunkDurationSec,
          provider: settings.cloudAsrProvider,
          baseUrl: settings.cloudAsrBaseUrl,
          model: settings.cloudAsrModel,
          apiKey: cloudKey,
          language: ep.language,
          signal: controller.signal,
          ignoreCheckpoint: force,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ASR 转写失败";
      const existing = getAsrJob(episodeId);
      if (existing?.status !== "failed" && existing?.status !== "cancelled") {
        saveAsrJob({
          episodeId,
          engine,
          provider: providerLabel,
          status: controller.signal.aborted ? "cancelled" : "failed",
          progress: existing?.progress ?? 0,
          message: controller.signal.aborted ? "已取消转写" : "转写失败，可点击断点重试",
          completedChunks: existing?.completedChunks ?? 0,
          totalChunks: existing?.totalChunks ?? 1,
          error: controller.signal.aborted ? undefined : msg,
          updatedAt: Date.now(),
          checkpoint: existing?.checkpoint,
        });
      }
      updateEpisodeFields(episodeId, { subtitleStatus: "failed" });
    } finally {
      activeControllers.delete(episodeId);
    }
  })();

  return initial;
}

export function cancelAsrJob(episodeId: string): boolean {
  const controller = activeControllers.get(episodeId);
  const child = activeChildren.get(episodeId);
  if (!controller && !child) return false;
  controller?.abort();
  if (child && !child.killed) {
    child.kill("SIGTERM");
  }
  activeControllers.delete(episodeId);
  activeChildren.delete(episodeId);
  return true;
}

export function listLocalAsrDownloadStates(): Record<
  string,
  LocalModelDownloadState
> {
  const out: Record<string, LocalModelDownloadState> = {};
  for (const [id, state] of modelDownloadStates.entries()) {
    out[id] = state;
  }
  return out;
}

export function startLocalAsrModelDownload(
  modelId: string,
  fetchImpl?: typeof fetch
): LocalModelDownloadState {
  const existing = modelDownloadStates.get(modelId);
  if (existing && existing.status === "downloading") {
    return existing;
  }
  const model = listLocalAsrModels().find((m) => m.id === modelId);
  if (!model) {
    throw new Error(`未知的本地模型：${modelId}`);
  }
  const initial: LocalModelDownloadState = {
    modelId,
    status: "downloading",
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    updatedAt: Date.now(),
  };
  modelDownloadStates.set(modelId, initial);
  void downloadLocalAsrModel(modelId, fetchImpl).catch(() => {});
  return initial;
}

export async function downloadLocalAsrModel(
  modelId: string,
  fetchImpl?: typeof fetch
): Promise<{ modelId: string; localPath: string; bytes: number }> {
  const inflight = activeModelDownloadPromises.get(modelId);
  if (inflight) return inflight;

  const task = (async () => {
    const model = listLocalAsrModels().find((m) => m.id === modelId);
    if (!model) {
      throw new Error(`未知的本地模型：${modelId}`);
    }

    const dir = getModelsDir();
    fs.mkdirSync(dir, { recursive: true });
    const targetPath = path.join(/*turbopackIgnore: true*/ dir, model.filename);
    const partPath = `${targetPath}.part`;

    modelDownloadStates.set(modelId, {
      modelId,
      status: "downloading",
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      updatedAt: Date.now(),
    });

    const doFetch = fetchImpl ?? proxyFetch;
    const candidateUrls = [model.downloadUrl];
    if (model.downloadUrl.startsWith("https://huggingface.co/")) {
      candidateUrls.push(
        model.downloadUrl.replace(
          "https://huggingface.co/",
          "https://hf-mirror.com/"
        )
      );
    }

    let res: Response | null = null;
    let lastError = "";
    for (const url of candidateUrls) {
      try {
        const attempt = await doFetch(url, {
          redirect: "follow",
          headers: {
            "User-Agent": "Arbok/1.0 (macOS)",
          },
        });
        if (attempt.ok && attempt.body) {
          res = attempt;
          break;
        }
        lastError = `模型下载失败 (${attempt.status})：${url}`;
      } catch (err) {
        lastError = `模型下载网络异常：${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (!res || !res.body) {
      const errMsg = lastError || `模型下载失败：${model.downloadUrl}`;
      modelDownloadStates.set(modelId, {
        modelId,
        status: "failed",
        progress: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: errMsg,
        updatedAt: Date.now(),
      });
      throw new Error(errMsg);
    }

    const totalBytes = Number(res.headers.get("content-length") || 0);
    modelDownloadStates.set(modelId, {
      modelId,
      status: "downloading",
      progress: 0,
      downloadedBytes: 0,
      totalBytes,
      updatedAt: Date.now(),
    });

    const reader = res.body.getReader();
    const writeStream = fs.createWriteStream(partPath);
    let bytes = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        const progress =
          totalBytes > 0
            ? Math.min(99, Math.round((bytes / totalBytes) * 100))
            : Math.min(95, Math.round((bytes / (100 * 1024 * 1024)) * 100));
        modelDownloadStates.set(modelId, {
          modelId,
          status: "downloading",
          progress,
          downloadedBytes: bytes,
          totalBytes,
          updatedAt: Date.now(),
        });
        if (!writeStream.write(Buffer.from(value))) {
          await new Promise<void>((resolve) =>
            writeStream.once("drain", resolve)
          );
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.on("error", reject);
      });
      if (bytes === 0) {
        throw new Error("模型下载完成但文件内容为空");
      }
      fs.renameSync(partPath, targetPath);

      let totalDownloaded = bytes;
      if (model.companionFilename && model.companionDownloadUrl) {
        const companionPath = path.join(
          /*turbopackIgnore: true*/ dir,
          model.companionFilename
        );
        if (
          !fs.existsSync(/*turbopackIgnore: true*/ companionPath) ||
          fs.statSync(/*turbopackIgnore: true*/ companionPath).size === 0
        ) {
          modelDownloadStates.set(modelId, {
            modelId,
            status: "downloading",
            progress: 92,
            downloadedBytes: bytes,
            totalBytes: totalBytes || bytes,
            updatedAt: Date.now(),
          });
          const compBytes = await downloadFileWithMirrorFallback(
            model.companionDownloadUrl,
            companionPath,
            {
              fetchImpl,
              onProgress: (compDone, compTotal, compPct) => {
                modelDownloadStates.set(modelId, {
                  modelId,
                  status: "downloading",
                  progress: Math.min(99, 92 + Math.round(compPct * 0.07)),
                  downloadedBytes: bytes + compDone,
                  totalBytes: (totalBytes || bytes) + compTotal,
                  updatedAt: Date.now(),
                });
              },
            }
          );
          totalDownloaded += compBytes;
        }
      }

      modelDownloadStates.set(modelId, {
        modelId,
        status: "completed",
        progress: 100,
        downloadedBytes: totalDownloaded,
        totalBytes: totalDownloaded,
        updatedAt: Date.now(),
      });
      return { modelId, localPath: targetPath, bytes: totalDownloaded };
    } catch (err) {
      writeStream.destroy();
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      const errMsg = err instanceof Error ? err.message : "模型下载失败";
      modelDownloadStates.set(modelId, {
        modelId,
        status: "failed",
        progress: 0,
        downloadedBytes: bytes,
        totalBytes,
        error: errMsg,
        updatedAt: Date.now(),
      });
      throw err;
    } finally {
      activeModelDownloadPromises.delete(modelId);
    }
  })();

  activeModelDownloadPromises.set(modelId, task);
  return task;
}

export function deleteLocalAsrModel(modelId: string): boolean {
  modelDownloadStates.delete(modelId);
  const model = listLocalAsrModels().find((m) => m.id === modelId);
  if (!model?.localPath || !fs.existsSync(model.localPath)) return false;
  fs.unlinkSync(model.localPath);
  if (model.companionFilename) {
    const companionPath = path.join(
      path.dirname(model.localPath),
      model.companionFilename
    );
    if (fs.existsSync(companionPath)) {
      fs.unlinkSync(companionPath);
    }
  }
  return true;
}

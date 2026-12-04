import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ForcedAlignerStatus,
  LocalAsrModel,
  WordTiming,
} from "@/components/arbok/types";
import { getAppSettings } from "./db";
import { getModelsDir } from "./env";
import { proxyFetch } from "./proxy";

export const QWEN3_ALIGNER_SPEC = {
  id: "qwen3-forced-aligner-0.6b",
  name: "Qwen3-ForcedAligner-0.6B",
  filename: "qwen3-forced-aligner-0.6b-q4_k.gguf",
  sizeBytes: 529_001_216,
  sizeLabel: "504 MB",
  sha256: "a7bb4cbeacc6414f11a5d23dc7661a51a941a71e6d559dc7b408b52473f2ae84",
  urls: [
    "https://hf-mirror.com/cstr/qwen3-forced-aligner-0.6b-GGUF/resolve/main/qwen3-forced-aligner-0.6b-q4_k.gguf",
    "https://huggingface.co/cstr/qwen3-forced-aligner-0.6b-GGUF/resolve/main/qwen3-forced-aligner-0.6b-q4_k.gguf",
  ],
};

interface AlignerDownloadRuntime {
  status: "idle" | "downloading" | "ready" | "error";
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
}

const alignerRuntime: AlignerDownloadRuntime = {
  status: "idle",
  progress: 0,
  downloadedBytes: 0,
  totalBytes: QWEN3_ALIGNER_SPEC.sizeBytes,
};

let activeAlignerDownload: Promise<ForcedAlignerStatus> | null = null;

export function getForcedAlignerModelPath(): string {
  return path.join(getModelsDir(), QWEN3_ALIGNER_SPEC.filename);
}

export function isForcedAlignerInstalled(): boolean {
  const modelPath = getForcedAlignerModelPath();
  try {
    return (
      fs.existsSync(/*turbopackIgnore: true*/ modelPath) &&
      fs.statSync(/*turbopackIgnore: true*/ modelPath).size > 10 * 1024 * 1024
    );
  } catch {
    return false;
  }
}

export function getForcedAlignerStatus(): ForcedAlignerStatus {
  const settings = getAppSettings();
  const enabled = settings.asrAlign !== false;
  const installed = isForcedAlignerInstalled();
  const modelPath = getForcedAlignerModelPath();

  if (installed) {
    return {
      enabled,
      installed: true,
      status: "ready",
      progress: 100,
      downloadedBytes: fs.statSync(/*turbopackIgnore: true*/ modelPath).size,
      totalBytes: QWEN3_ALIGNER_SPEC.sizeBytes,
      modelName: QWEN3_ALIGNER_SPEC.name,
      sizeLabel: QWEN3_ALIGNER_SPEC.sizeLabel,
      localPath: modelPath,
    };
  }

  return {
    enabled,
    installed: false,
    status: alignerRuntime.status,
    progress: alignerRuntime.progress,
    downloadedBytes: alignerRuntime.downloadedBytes,
    totalBytes: alignerRuntime.totalBytes,
    modelName: QWEN3_ALIGNER_SPEC.name,
    sizeLabel: QWEN3_ALIGNER_SPEC.sizeLabel,
    ...(alignerRuntime.error ? { error: alignerRuntime.error } : {}),
  };
}

export function startForcedAlignerBackgroundDownload(): ForcedAlignerStatus {
  if (isForcedAlignerInstalled()) {
    return getForcedAlignerStatus();
  }
  if (!activeAlignerDownload) {
    alignerRuntime.status = "downloading";
    alignerRuntime.progress = 0;
    alignerRuntime.downloadedBytes = 0;
    alignerRuntime.totalBytes = QWEN3_ALIGNER_SPEC.sizeBytes;
    alignerRuntime.error = undefined;

    activeAlignerDownload = downloadForcedAlignerModel().finally(() => {
      activeAlignerDownload = null;
    });
  }
  return getForcedAlignerStatus();
}

async function downloadForcedAlignerModel(): Promise<ForcedAlignerStatus> {
  const targetPath = getForcedAlignerModelPath();
  const tmpPath = `${targetPath}.tmp`;
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  let lastError = "下载 Qwen3 强制对齐模型失败";

  for (const url of QWEN3_ALIGNER_SPEC.urls) {
    try {
      const res = await proxyFetch(url, { redirect: "follow" });
      if (!res.ok || !res.body) {
        lastError = `下载失败（HTTP ${res.status}）`;
        continue;
      }

      const contentLen = Number.parseInt(
        res.headers.get("content-length") ?? "0",
        10
      );
      alignerRuntime.totalBytes =
        contentLen > 0 ? contentLen : QWEN3_ALIGNER_SPEC.sizeBytes;
      alignerRuntime.downloadedBytes = 0;

      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(tmpPath);
      const reader = res.body.getReader();

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          hash.update(buf);
          out.write(buf);
          alignerRuntime.downloadedBytes += buf.length;
          alignerRuntime.progress = Math.min(
            99,
            Math.round(
              (alignerRuntime.downloadedBytes /
                Math.max(1, alignerRuntime.totalBytes)) *
                100
            )
          );
        }
      } finally {
        await new Promise<void>((resolve) => out.end(resolve));
      }

      const digest = hash.digest("hex");
      if (digest !== QWEN3_ALIGNER_SPEC.sha256) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        lastError = "强制对齐模型 SHA-256 校验失败，将尝试备用源";
        continue;
      }

      fs.renameSync(tmpPath, targetPath);
      alignerRuntime.status = "ready";
      alignerRuntime.progress = 100;
      return getForcedAlignerStatus();
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      lastError = err instanceof Error ? err.message : lastError;
    }
  }

  alignerRuntime.status = "error";
  alignerRuntime.error = lastError;
  return getForcedAlignerStatus();
}

/**
 * Generates word-level timestamps and confidence scores for segments lacking native word timings.
 * Keeps existing aligner/whisper word timings intact when already present.
 */
export function attachWordTimingsAndConfidence(
  segments: Array<{
    start: number;
    end: number;
    orig: string;
    zh?: string;
    words?: WordTiming[];
  }>,
  baseConfidence = 0.88
): Array<{
  start: number;
  end: number;
  orig: string;
  zh?: string;
  words?: WordTiming[];
}> {
  return segments.map((seg) => {
    if (Array.isArray(seg.words) && seg.words.length > 0) {
      return {
        ...seg,
        words: seg.words.map((w) => ({
          ...w,
          score: typeof w.score === "number" ? w.score : baseConfidence,
        })),
      };
    }

    const text = seg.orig.trim();
    if (!text) return seg;
    const tokens = /[\u4e00-\u9fff]/.test(text)
      ? text.match(/[\u4e00-\u9fff]|[A-Za-z0-9''-]+/g) ?? [text]
      : text.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return seg;

    const totalWeight = Math.max(
      1,
      tokens.reduce((sum, tok) => sum + Math.max(1, tok.length), 0)
    );
    const dur = Math.max(0.2, seg.end - seg.start);
    let cursor = seg.start;
    const words: WordTiming[] = tokens.map((w, idx) => {
      const share = (Math.max(1, w.length) / totalWeight) * dur;
      const s = Number(cursor.toFixed(2));
      cursor += share;
      const e = idx === tokens.length - 1 ? seg.end : Number(cursor.toFixed(2));
      return { s, e, w, score: baseConfidence };
    });

    return { ...seg, words };
  });
}

function formatGbOrMb(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function walkModelFiles(
  dir: string,
  maxDepth: number,
  out: Array<{ fullPath: string; size: number }>
): void {
  if (maxDepth < 0) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkModelFiles(fullPath, maxDepth - 1, out);
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (lower.startsWith("mmproj-") || lower.includes("forced-aligner")) continue;
      const isQwenAsr = /qwen3-asr.*\.gguf$/i.test(entry.name);
      const isWhisperBin = /^ggml-.*\.(bin|gguf)$/i.test(entry.name);
      if (!isQwenAsr && !isWhisperBin) continue;
      try {
        const st = fs.statSync(/*turbopackIgnore: true*/ fullPath);
        if (st.size >= 40 * 1024 * 1024) {
          out.push({ fullPath, size: st.size });
        }
      } catch {
        // ignore unreadable file
      }
    }
  }
}

export function scanExternalLocalAsrModels(
  dismissedIds: string[] = []
): LocalAsrModel[] {
  const home = os.homedir();
  const ownModelsDir = path.resolve(getModelsDir());
  const dismissed = new Set(dismissedIds);

  const roots: Array<{ dir: string; source: string }> = [
    { dir: path.join(home, "Library", "Application Support", "Voconly"), source: "来自 Voconly" },
    { dir: path.join(home, "Library", "Application Support", "com.voconly.app"), source: "来自 Voconly" },
    { dir: path.join(home, "Library", "Application Support", "Subcast"), source: "来自 Subcast" },
    { dir: path.join(home, "Library", "Application Support", "com.subcast.app"), source: "来自 Subcast" },
    { dir: path.join(home, "Library", "Application Support", "Whisper"), source: "来自本机缓存" },
    { dir: path.join(home, ".cache", "whisper"), source: "来自本机缓存" },
    { dir: path.join(home, ".cache", "qwen3-asr"), source: "来自本机缓存" },
  ];

  const found: LocalAsrModel[] = [];
  const seenPaths = new Set<string>();

  for (const root of roots) {
    if (!fs.existsSync(/*turbopackIgnore: true*/ root.dir)) continue;
    const files: Array<{ fullPath: string; size: number }> = [];
    walkModelFiles(root.dir, 3, files);

    for (const f of files) {
      const resolved = path.resolve(f.fullPath);
      if (resolved.startsWith(ownModelsDir) || seenPaths.has(resolved)) continue;
      seenPaths.add(resolved);

      const base = path.basename(resolved);
      const stem = base.replace(/\.(gguf|bin)$/i, "");
      const isQwen = /qwen3-asr/i.test(base);
      const id = `ext:${crypto
        .createHash("sha1")
        .update(resolved)
        .digest("hex")
        .slice(0, 12)}`;
      if (dismissed.has(id)) continue;

      found.push({
        id,
        name: isQwen ? `Qwen3-ASR (${stem})` : `Whisper (${stem})`,
        engine: isQwen ? "qwen3-asr" : "whisper.cpp",
        sizeLabel: formatGbOrMb(f.size),
        filename: base,
        downloadUrl: "",
        installed: true,
        localPath: resolved,
        isExternal: true,
        externalSource: root.source,
      });
    }
  }

  return found;
}

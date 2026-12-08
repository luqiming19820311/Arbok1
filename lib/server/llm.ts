import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatTime } from "@/components/arbok/mock-data";
import type {
  AiGuide,
  AppSettings,
  ChatMessage,
  Episode,
  EpisodeChapter,
  GuideTemplateId,
  LlmProviderId,
  TranscriptSegment,
  TranslationPairId,
} from "@/components/arbok/types";
import {
  GUIDE_TEMPLATE_PRESETS,
  getLlmPreset,
  getTranslationPairPreset,
  isLocalAiProviderId,
} from "@/lib/arbok/providers";
import {
  appendChatMessage,
  getAppSettings,
  getEpisodeById,
  saveAiGuide,
  saveSegmentTranslations,
  updateEpisodeChapters,
} from "./db";
import {
  PIECE_MARK,
  buildSentenceGroups,
  formatCharBudgets,
  splitPieces,
} from "./cue-split";
import { resolveBinary } from "./env";
import {
  extractCandidateTerms,
  formatGlossaryPromptLines,
  loadEpisodeGlossary,
  loadShowGlossary,
  mergeIntoShowGlossary,
  saveEpisodeGlossary,
} from "./glossary";
import { getSecret } from "./keychain";
import { proofreadEpisodeProperNouns } from "./proofread";
import { proxyFetch } from "./proxy";
import { buildPlayheadPriorityChunks } from "./translate-queue";
import {
  loadEpisodeTranslationMemory,
  lookupTranslationMemory,
  recordTranslationMemory,
} from "./translation-memory";

export interface LlmRuntimeConfig {
  provider: LlmProviderId;
  model: string;
  baseUrl: string;
  apiKey: string | null;
  protocol: "openai" | "gemini" | "claude" | "cli";
  requiresKey: boolean;
}

export interface LlmChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export class MissingApiKeyError extends Error {
  readonly code = "MISSING_API_KEY";
  constructor(provider: string) {
    super(
      `尚未配置 ${provider} 的 API Key，请在「偏好设置 → AI 翻译」中填写，或切换至本机 AI（Claude Code / Codex / Antigravity）。`
    );
    this.name = "MissingApiKeyError";
  }
}

export function resolveLlmConfig(
  overrides?: Partial<{
    provider: LlmProviderId;
    model: string;
    baseUrl: string;
    apiKey: string;
  }>,
  settings?: AppSettings
): LlmRuntimeConfig {
  const current = settings ?? getAppSettings();
  const provider = overrides?.provider ?? current.llmProvider;
  const preset = getLlmPreset(provider);
  const cliModelMode = isLocalAiProviderId(provider)
    ? current.localAiConfigs?.[provider]?.modelMode
    : undefined;
  const model =
    overrides?.model?.trim() ||
    cliModelMode ||
    (provider === current.llmProvider ? current.llmModel : preset.defaultModel) ||
    preset.defaultModel;
  const baseUrl = (
    overrides?.baseUrl?.trim() ||
    (provider === current.llmProvider ? current.llmBaseUrl : preset.baseUrl) ||
    preset.baseUrl
  ).replace(/\/+$/, "");
  const apiKey = overrides?.apiKey?.trim() || getSecret(`llm:${provider}`);

  return {
    provider,
    model,
    baseUrl,
    apiKey,
    protocol: preset.protocol,
    requiresKey: preset.requiresKey,
  };
}

export type LlmTaskKey = "chat" | "notes" | "guide" | "chapters" | "translate";

export function resolveTaskLlmConfig(
  task: LlmTaskKey,
  settings?: AppSettings,
  overrides?: Partial<{
    provider: LlmProviderId;
    model: string;
    baseUrl: string;
    apiKey: string;
  }>
): LlmRuntimeConfig {
  const current = settings ?? getAppSettings();
  const taskProviderMap: Record<LlmTaskKey, LlmProviderId | "default" | undefined> = {
    chat: current.llmChatProvider,
    notes: current.llmNotesProvider,
    guide: current.llmGuideProvider,
    chapters: current.llmChaptersProvider,
    translate: current.llmTranslateProvider,
  };
  const taskModelMap: Record<LlmTaskKey, string | undefined> = {
    chat: current.llmChatModel,
    notes: current.llmNotesModel,
    guide: current.llmGuideModel,
    chapters: current.llmChaptersModel,
    translate: current.llmTranslateModel,
  };

  const configuredProvider = taskProviderMap[task];
  const provider: LlmProviderId =
    overrides?.provider ??
    (configuredProvider && configuredProvider !== "default"
      ? configuredProvider
      : current.llmProvider);
  const configuredModel = taskModelMap[task]?.trim() || undefined;
  const model = overrides?.model?.trim() || configuredModel;

  return resolveLlmConfig(
    {
      ...overrides,
      provider,
      ...(model ? { model } : {}),
    },
    current
  );
}

export function assertKeyPresent(cfg: LlmRuntimeConfig): void {
  if (cfg.requiresKey && !cfg.apiKey) {
    throw new MissingApiKeyError(cfg.provider);
  }
}

function resolveLocalCliBinary(provider: LlmProviderId): string | null {
  const home = process.env.HOME ?? "";
  if (provider === "claude-code") {
    return resolveBinary([
      path.join(home, ".local", "bin", "claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
      "claude",
    ]);
  }
  if (provider === "codex") {
    return resolveBinary([
      path.join(home, ".local", "bin", "codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      "codex",
    ]);
  }
  if (provider === "antigravity") {
    return resolveBinary([
      path.join(home, ".local", "bin", "agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
      "agy",
      "antigravity",
    ]);
  }
  return null;
}

async function runLocalCliLlm(
  cfg: LlmRuntimeConfig,
  messages: LlmChatMessage[],
  signal?: AbortSignal,
  timeoutMs = 120_000
): Promise<string> {
  const preset = getLlmPreset(cfg.provider);
  const bin = resolveLocalCliBinary(cfg.provider);
  if (!bin) {
    throw new Error(
      `未检测到本机 ${preset.shortName} CLI，请先安装并登录对应客户端。`
    );
  }
  const prompt = messages
    .map((m) =>
      m.role === "system"
        ? `[System]\n${m.content}`
        : m.role === "assistant"
          ? `[Assistant]\n${m.content}`
          : m.content
    )
    .join("\n\n");

  const explicitModel = cfg.model && cfg.model !== "auto" ? cfg.model : "";

  const args =
    cfg.provider === "claude-code"
      ? ["-p", "--tools", "", ...(explicitModel ? ["--model", explicitModel] : []), prompt]
      : cfg.provider === "codex"
        ? [
            "exec",
            "--sandbox",
            "read-only",
            "--skip-git-repo-check",
            ...(explicitModel ? ["-m", explicitModel] : []),
            prompt,
          ]
        : ["ask", ...(explicitModel ? ["--model", explicitModel] : []), prompt];

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-cli-sandbox-"));
  const cleanup = () => {
    try {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
  };

  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        cwd: sandboxDir,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        signal,
      },
      (err, stdout, stderr) => {
        cleanup();
        if (err) {
          const detail = stderr?.trim() || err.message;
          reject(new Error(`${preset.shortName} 调用失败：${detail.slice(0, 220)}`));
          return;
        }
        resolve(stdout.trim());
      }
    );
    child.stdin?.end();
  });
}

function createTimedAbortSignal(
  parentSignal?: AbortSignal,
  timeoutMs?: number
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timer =
    typeof timeoutMs === "number" && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`LLM request timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function completeLlm(
  cfg: LlmRuntimeConfig,
  messages: LlmChatMessage[],
  options?: {
    temperature?: number;
    jsonMode?: boolean;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<string> {
  assertKeyPresent(cfg);
  const timeoutMs = options?.timeoutMs ?? 90_000;
  if (cfg.protocol === "cli" && !/^https?:\/\//i.test(cfg.baseUrl)) {
    return runLocalCliLlm(cfg, messages, options?.signal, timeoutMs);
  }
  const doFetch = options?.fetchImpl ?? proxyFetch;
  const timed = createTimedAbortSignal(options?.signal, timeoutMs);

  const fetchWithTimeout = async (
    url: string,
    init: RequestInit
  ): Promise<Response> => {
    try {
      return await doFetch(url, { ...init, signal: timed.signal });
    } catch (err) {
      if (timed.didTimeout() && !options?.signal?.aborted) {
        throw new Error(`${cfg.provider} 请求超时（>${Math.round(timeoutMs / 1000)}s），正在重试`);
      }
      throw err;
    }
  };

  try {
    if (cfg.protocol === "gemini") {
      const systemMsg = messages.find((m) => m.role === "system")?.content;
      const contents = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        }));
      const url = `${cfg.baseUrl}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey ?? "")}`;
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(systemMsg
            ? { systemInstruction: { parts: [{ text: systemMsg }] } }
            : {}),
          contents,
          generationConfig: {
            temperature: options?.temperature ?? 0.3,
            ...(options?.jsonMode
              ? { responseMimeType: "application/json" }
              : {}),
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`Gemini 请求失败 (${res.status}): ${(await res.text()).slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return (
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? "")
          .join("") ?? ""
      );
    }

    if (cfg.protocol === "claude") {
      const systemMsg = messages.find((m) => m.role === "system")?.content;
      const chatMsgs = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role, content: m.content }));
      const res = await fetchWithTimeout(`${cfg.baseUrl}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.apiKey ?? "",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: 4096,
          temperature: options?.temperature ?? 0.3,
          ...(systemMsg ? { system: systemMsg } : {}),
          messages: chatMsgs,
        }),
      });
      if (!res.ok) {
        throw new Error(`Claude 请求失败 (${res.status}): ${(await res.text()).slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
      };
      return (
        data.content
          ?.filter((block) => block.type === "text")
          .map((block) => block.text ?? "")
          .join("") ?? ""
      );
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (cfg.apiKey) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }
    const bodyPayload: Record<string, unknown> = {
      model: cfg.model,
      temperature: options?.temperature ?? 0.3,
      messages,
    };
    if (options?.jsonMode) {
      bodyPayload.response_format = { type: "json_object" };
    }
    if (cfg.provider === "zhipu" && options?.jsonMode) {
      bodyPayload.thinking = { type: "disabled" };
    }

    let res = await fetchWithTimeout(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyPayload),
    });
    if (!res.ok && res.status === 400 && (bodyPayload.response_format || bodyPayload.thinking)) {
      delete bodyPayload.response_format;
      delete bodyPayload.thinking;
      res = await fetchWithTimeout(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
      });
    }
    if (!res.ok) {
      throw new Error(`${cfg.provider} 请求失败 (${res.status}): ${(await res.text()).slice(0, 220)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    };
    return (
      data.choices?.[0]?.message?.content?.trim() ||
      data.choices?.[0]?.message?.reasoning_content?.trim() ||
      ""
    );
  } finally {
    timed.cleanup();
  }
}

export async function streamLlm(
  cfg: LlmRuntimeConfig,
  messages: LlmChatMessage[],
  onDelta: (chunk: string) => void,
  options?: {
    temperature?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<string> {
  assertKeyPresent(cfg);
  const doFetch = options?.fetchImpl ?? proxyFetch;

  if (
    cfg.protocol === "gemini" ||
    (cfg.protocol === "cli" && !/^https?:\/\//i.test(cfg.baseUrl))
  ) {
    const full = await completeLlm(cfg, messages, options);
    for (let i = 0; i < full.length; i += 24) {
      onDelta(full.slice(i, i + 24));
    }
    return full;
  }

  if (cfg.protocol === "claude") {
    const systemMsg = messages.find((m) => m.role === "system")?.content;
    const chatMsgs = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));
    const res = await doFetch(`${cfg.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": cfg.apiKey ?? "",
        "anthropic-version": "2023-06-01",
      },
      signal: options?.signal,
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 4096,
        stream: true,
        temperature: options?.temperature ?? 0.4,
        ...(systemMsg ? { system: systemMsg } : {}),
        messages: chatMsgs,
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error(`Claude 流式请求失败 (${res.status})`);
    }
    return consumeSseStream(res.body, (json) => {
      const ev = json as { type?: string; delta?: { text?: string } };
      return ev.type === "content_block_delta" ? ev.delta?.text ?? "" : "";
    }, onDelta);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const res = await doFetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    signal: options?.signal,
    body: JSON.stringify({
      model: cfg.model,
      stream: true,
      temperature: options?.temperature ?? 0.4,
      messages,
    }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`${cfg.provider} 流式请求失败 (${res.status})`);
  }

  return consumeSseStream(res.body, (json) => {
    const chunk = json as {
      choices?: Array<{ delta?: { content?: string } }>;
    };
    return chunk.choices?.[0]?.delta?.content ?? "";
  }, onDelta);
}

async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  extractText: (parsed: unknown) => string,
  onDelta: (chunk: string) => void
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = JSON.parse(payload);
        const delta = extractText(parsed);
        if (delta) {
          full += delta;
          onDelta(delta);
        }
      } catch {
        // Ignore partial SSE keepalive payloads.
      }
    }
  }
  return full;
}

export async function testLlmConnection(
  overrides?: Partial<{
    provider: LlmProviderId;
    model: string;
    baseUrl: string;
    apiKey: string;
  }>,
  fetchImpl?: typeof fetch
): Promise<{ ok: boolean; latencyMs: number; model: string; message: string }> {
  const cfg = resolveLlmConfig(overrides);
  const start = Date.now();
  try {
    const reply = await completeLlm(
      cfg,
      [
        { role: "system", content: "Reply with OK only." },
        { role: "user", content: "ping" },
      ],
      { temperature: 0, fetchImpl }
    );
    const latencyMs = Math.max(1, Date.now() - start);
    return {
      ok: true,
      latencyMs,
      model: cfg.model,
      message: `连接成功（${cfg.model}，延迟 ${latencyMs}ms，回复：${reply.trim().slice(0, 24) || "OK"}）`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      model: cfg.model,
      message: err instanceof Error ? err.message : "连接测试失败",
    };
  }
}

export function extractJsonObject<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const startIdx = cleaned.indexOf("{");
  const endIdx = cleaned.lastIndexOf("}");
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error("模型未返回有效 JSON 结构");
  }
  return JSON.parse(cleaned.slice(startIdx, endIdx + 1)) as T;
}

export interface TranslationBatchEvent {
  segments: Array<{ id: number; zh: string }>;
  completed: number;
  total: number;
  fromCache: boolean;
}

function isUntranslatedEcho(
  orig: string,
  translated: string,
  targetIsChinese: boolean
): boolean {
  if (!targetIsChinese) return false;
  const cleanOrig = orig.trim();
  const cleanZh = translated.trim();
  if (!cleanZh) return true;
  const hasCjk = /[\u4e00-\u9fff]/.test(cleanZh);
  const origLetters = (cleanOrig.match(/[A-Za-zÀ-ÿ\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  if (!hasCjk && origLetters >= 8 && cleanZh.toLowerCase() === cleanOrig.toLowerCase()) {
    return true;
  }
  return false;
}

function extractLooseTranslationObjects(
  raw: string
): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const pairRe =
    /"id"\s*:\s*"?(\d+)"?\s*,\s*"(?:zh|translation|translated|text|target)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pairRe.exec(raw)) !== null) {
    try {
      const zh = JSON.parse(`"${match[2]}"`) as string;
      results.push({ id: Number(match[1]), zh });
    } catch {
      results.push({ id: Number(match[1]), zh: match[2] });
    }
  }
  return results;
}

function parseTranslationItems(
  raw: string,
  targets: Array<{ id: number; text: string }>,
  targetIdSet: Set<number>,
  origById: Map<number, string>,
  targetIsChinese: boolean,
  allowEchoFallback = false
): Array<{ id: number; zh: string }> {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");

  let rawList: Array<Record<string, unknown>> = [];
  try {
    if (cleaned.startsWith("[")) {
      const arr = JSON.parse(cleaned) as unknown;
      if (Array.isArray(arr)) {
        rawList = arr as Array<Record<string, unknown>>;
      }
    } else {
      const obj = extractJsonObject<{
        translations?: Array<Record<string, unknown>>;
        items?: Array<Record<string, unknown>>;
        results?: Array<Record<string, unknown>>;
      }>(cleaned);
      rawList = obj.translations ?? obj.items ?? obj.results ?? [];
    }
  } catch {
    rawList = extractLooseTranslationObjects(cleaned);
  }

  const dedup = new Map<number, string>();
  const unmatchedTexts: string[] = [];

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rawText =
      item.zh ?? item.translation ?? item.translated ?? item.text ?? item.target;
    if (typeof rawText !== "string") continue;
    const zh = rawText.trim();
    if (!zh) continue;

    const id = Number(item.id);
    if (Number.isFinite(id) && targetIdSet.has(id)) {
      const orig = origById.get(id) ?? "";
      if (!allowEchoFallback && isUntranslatedEcho(orig, zh, targetIsChinese)) {
        continue;
      }
      dedup.set(id, zh);
    } else {
      unmatchedTexts.push(zh);
    }
  }

  // Fallback when LLM returned exact 1-to-1 items in order but renumbered IDs (e.g. 1..N instead of DB IDs).
  if (
    dedup.size === 0 &&
    rawList.length === targets.length &&
    unmatchedTexts.length === targets.length
  ) {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const zh = unmatchedTexts[i];
      if (allowEchoFallback || !isUntranslatedEcho(target.text, zh, targetIsChinese)) {
        dedup.set(target.id, zh);
      }
    }
  }

  return [...dedup.entries()].map(([id, zh]) => ({ id, zh }));
}

export async function translateEpisodeTranscript(
  episodeId: string,
  options?: {
    force?: boolean;
    translationPair?: TranslationPairId;
    playheadSec?: number;
    enableLlmProofread?: boolean;
    batchSize?: number;
    contextWindow?: number;
    concurrency?: number;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    onBatch?: (event: TranslationBatchEvent) => void;
    signal?: AbortSignal;
  }
): Promise<{
  total: number;
  translatedNow: number;
  cachedCount: number;
  missingCount: number;
  segments: TranscriptSegment[];
}> {
  const ep = getEpisodeById(episodeId);
  if (!ep) throw new Error(`未找到单集 ${episodeId}`);
  if (ep.transcript.length === 0) {
    throw new Error("该单集尚无字幕，请先获取或转写字幕");
  }

  const settings = getAppSettings();
  const pairPreset = getTranslationPairPreset(
    options?.translationPair ?? settings.translationPair
  );

  let all = ep.transcript;
  if (pairPreset.id === "off") {
    const cached = all.filter((s) => Boolean(s.zh?.trim())).length;
    return {
      total: all.length,
      translatedNow: 0,
      cachedCount: cached,
      missingCount: all.length - cached,
      segments: all,
    };
  }

  // Load show-level & episode-level glossaries and extract candidate terms
  const showGlossary = loadShowGlossary(ep.subId);
  let episodeGlossary = loadEpisodeGlossary(episodeId);
  const candidateTerms = extractCandidateTerms(all);
  if (!episodeGlossary && candidateTerms.length > 0) {
    episodeGlossary = {
      v: 1,
      terms: candidateTerms.map((src) => ({ src })),
      speakers: [],
    };
    saveEpisodeGlossary(episodeId, episodeGlossary);
    if (ep.subId) {
      mergeIntoShowGlossary(ep.subId, episodeId, episodeGlossary.terms);
    }
  }

  // Deterministic 257-term AI lexicon proper-noun correction before translation
  const proofreadRes = await proofreadEpisodeProperNouns({
    episodeId,
    title: ep.title,
    segments: all,
    showGlossary,
    episodeGlossary,
    signal: options?.signal,
  });
  if (proofreadRes.changedIds.length > 0) {
    all = proofreadRes.updatedSegments;
  }

  const force = options?.force ?? false;
  const targetLangKey = pairPreset.id;
  const tm = force ? {} : loadEpisodeTranslationMemory(episodeId, targetLangKey);
  const pendingIndices: number[] = [];
  const translatedIdsSet = new Set<number>();
  const tmRecovered: Array<{ id: number; zh: string }> = [];

  all.forEach((seg, idx) => {
    if (!force && seg.zh?.trim()) {
      translatedIdsSet.add(seg.id);
    } else if (!force) {
      const hit = lookupTranslationMemory(tm, seg.orig);
      if (hit?.t?.trim()) {
        translatedIdsSet.add(seg.id);
        tmRecovered.push({ id: seg.id, zh: hit.t.trim() });
        seg.zh = hit.t.trim();
      } else {
        pendingIndices.push(idx);
      }
    } else {
      pendingIndices.push(idx);
    }
  });

  if (tmRecovered.length > 0) {
    saveSegmentTranslations(episodeId, tmRecovered);
    options?.onBatch?.({
      segments: tmRecovered,
      completed: Math.min(all.length, translatedIdsSet.size),
      total: all.length,
      fromCache: true,
    });
  }

  const cachedCount = translatedIdsSet.size;

  if (pendingIndices.length === 0) {
    options?.onBatch?.({
      segments: all.map((s) => ({ id: s.id, zh: s.zh ?? "" })),
      completed: all.length,
      total: all.length,
      fromCache: true,
    });
    return {
      total: all.length,
      translatedNow: 0,
      cachedCount,
      missingCount: 0,
      segments: all,
    };
  }

  const cfg = resolveTaskLlmConfig("translate", settings);
  assertKeyPresent(cfg);

  // Optional LLM proper-noun proofreading pass for machine ASR transcripts
  if (options?.enableLlmProofread && all.length >= 8 && !options?.signal?.aborted) {
    const llmProof = await proofreadEpisodeProperNouns({
      episodeId,
      title: ep.title,
      segments: all,
      showGlossary,
      episodeGlossary,
      signal: options?.signal,
      callLlm: (system, user) =>
        completeLlm(
          cfg,
          [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          {
            temperature: 0.1,
            timeoutMs: 25_000,
            fetchImpl: options?.fetchImpl,
            signal: options?.signal,
          }
        ),
    });
    if (llmProof.changedIds.length > 0) {
      all = llmProof.updatedSegments;
    }
  }

  const glossaryBlock = formatGlossaryPromptLines(
    showGlossary,
    episodeGlossary,
    `${ep.title} ${ep.channel} ${ep.description ?? ""}`
  );
  const batchSize = options?.batchSize ?? 12;
  const contextWindow = options?.contextWindow ?? 2;
  const concurrency = Math.max(1, Math.min(4, options?.concurrency ?? 3));
  const batchTimeoutMs = options?.timeoutMs ?? 30_000;

  let translatedNow = 0;
  let lastBatchError: Error | null = null;

  async function translateChunk(
    indices: number[],
    backfillAttempt: number,
    maxAttempts: number,
    allowEchoFallback: boolean
  ): Promise<void> {
    if (indices.length === 0 || options?.signal?.aborted) return;

    const firstIdx = indices[0];
    const lastIdx = indices[indices.length - 1];
    const prevContext = all
      .slice(Math.max(0, firstIdx - contextWindow), firstIdx)
      .map((s) => s.orig);
    const nextContext = all
      .slice(lastIdx + 1, Math.min(all.length, lastIdx + 1 + contextWindow))
      .map((s) => s.orig);

    // Full-sentence merging on pass 1; line-by-line on backfill passes
    const groups =
      backfillAttempt === 0
        ? buildSentenceGroups(all, indices)
        : indices.map((idx) => ({
            primaryId: all[idx].id,
            indices: [idx],
            ids: [all[idx].id],
            sources: [all[idx].orig.trim()],
            joinedSource: all[idx].orig.trim(),
            startSec: all[idx].start,
            endSec: all[idx].end,
          }));

    const hasMergedGroup = groups.some((g) => g.ids.length > 1);
    const targets = groups.map((g) => ({
      id: g.primaryId,
      text: g.joinedSource,
    }));
    const groupByPrimaryId = new Map(groups.map((g) => [g.primaryId, g]));
    const targetIdSet = new Set(targets.map((t) => t.id));
    const origById = new Map(targets.map((t) => [t.id, t.text]));
    const budgetLine = formatCharBudgets(groups);

    const strictNote =
      backfillAttempt > 0
        ? `【补漏要求】以下 ${targets.length} 条是上一轮遗漏的句子，必须 100% 逐条翻译，返回恰好 ${targets.length} 条记录，绝不可跳过任何一条 id。`
        : `必须严格一对一返回 targets 中全部 ${targets.length} 条 id，不可合并、不可跳过或遗漏任何一条。`;

    const promptParts = [
      `你是专业播客与技术视频字幕译者。请将 targets 数组中的每句原文（源语言：${pairPreset.sourceLabel}）翻译为${pairPreset.targetLabel}。`,
      "必须参考 prevContext 和 nextContext 保持代词指代、口语断句和专业术语连贯，但只翻译 targets 中的句子。",
      ...(hasMergedGroup
        ? [
            `若某条 text 内含分隔符「${PIECE_MARK}」，请先按完整一句自然通顺地翻译，再在自然停顿处保留完全相同数量的「${PIECE_MARK}」分隔，以便准确拆回各行字幕。`,
          ]
        : []),
      ...(budgetLine
        ? [
            `快语速字数预算（${budgetLine}）：对列出的 id 请尽量控制在对应中文字数内，表达精炼但不丢失事实。`,
          ]
        : []),
      ...(glossaryBlock ? [`节目与 AI 领域术语表（请保持译名一致）：\n${glossaryBlock}`] : []),
      strictNote,
      '仅返回严格 JSON：{"translations":[{"id":数字,"zh":"译文"}]}，不要包含额外解释。',
      JSON.stringify({ prevContext, targets, nextContext }),
    ];
    const prompt = promptParts.join("\n\n");

    let validGroups: Array<{ id: number; zh: string }> = [];
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (options?.signal?.aborted) return;
      try {
        const raw = await completeLlm(
          cfg,
          [
            {
              role: "system",
              content:
                "你是严谨的双语字幕翻译引擎，严格逐条对齐每个 id，绝不漏翻，只输出严格 JSON。",
            },
            { role: "user", content: prompt },
          ],
          {
            temperature: 0.2,
            jsonMode: true,
            timeoutMs: batchTimeoutMs,
            fetchImpl: options?.fetchImpl,
            signal: options?.signal,
          }
        );
        validGroups = parseTranslationItems(
          raw,
          targets,
          targetIdSet,
          origById,
          pairPreset.targetIsChinese,
          allowEchoFallback
        );
        if (validGroups.length > 0) break;
        if (attempt < maxAttempts - 1 && !options?.signal?.aborted) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch (err) {
        lastBatchError =
          err instanceof Error ? err : new Error("批次翻译请求失败");
        if (attempt < maxAttempts - 1 && !options?.signal?.aborted) {
          const isRateLimit =
            /429|rate|limit|too many/i.test(lastBatchError.message);
          const delayMs = isRateLimit
            ? 1200 * (attempt + 1)
            : 450 * (attempt + 1);
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    }

    if (validGroups.length > 0) {
      const expanded: Array<{ id: number; zh: string; orig: string }> = [];
      for (const item of validGroups) {
        const grp = groupByPrimaryId.get(item.id);
        if (!grp) continue;
        const pieces = splitPieces(item.zh, grp.sources);
        grp.ids.forEach((segId, idx) => {
          const piece = (pieces[idx] ?? "").trim();
          if (piece) {
            expanded.push({
              id: segId,
              zh: piece,
              orig: grp.sources[idx] ?? "",
            });
          }
        });
      }

      if (expanded.length > 0) {
        saveSegmentTranslations(
          episodeId,
          expanded.map((e) => ({ id: e.id, zh: e.zh }))
        );
        recordTranslationMemory(
          episodeId,
          targetLangKey,
          expanded.map((e) => ({ orig: e.orig, zh: e.zh, quality: "fast" }))
        );
        for (const item of expanded) {
          if (!translatedIdsSet.has(item.id)) {
            translatedIdsSet.add(item.id);
            translatedNow += 1;
          }
        }
        options?.onBatch?.({
          segments: expanded.map((e) => ({ id: e.id, zh: e.zh })),
          completed: Math.min(all.length, translatedIdsSet.size),
          total: all.length,
          fromCache: false,
        });
      }
    }
  }

  async function runChunkPass(
    indices: number[],
    chunkSize: number,
    workerLimit: number,
    backfillAttempt: number,
    maxAttempts: number,
    allowEchoFallback: boolean
  ): Promise<void> {
    if (indices.length === 0 || options?.signal?.aborted) return;
    const chunks = buildPlayheadPriorityChunks(
      all,
      indices,
      chunkSize,
      backfillAttempt === 0 ? options?.playheadSec : undefined
    );
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(workerLimit, chunks.length));
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < chunks.length) {
          if (options?.signal?.aborted) break;
          const idx = cursor++;
          await translateChunk(
            chunks[idx],
            backfillAttempt,
            maxAttempts,
            allowEchoFallback
          );
        }
      })
    );
  }

  // Pass 1: playhead-prioritized concurrent batches with full-sentence grouping
  await runChunkPass(pendingIndices, batchSize, concurrency, 0, 3, false);

  // Pass 2: concurrently backfill any lines skipped or echoed in pass 1.
  if (!options?.signal?.aborted) {
    const missingPass2 = pendingIndices.filter(
      (idx) => !translatedIdsSet.has(all[idx].id)
    );
    await runChunkPass(
      missingPass2,
      Math.min(6, batchSize),
      concurrency,
      1,
      2,
      false
    );
  }

  // Pass 3: final small-chunk pass; allow proper nouns / verbatim terms that LLM intentionally keeps.
  if (!options?.signal?.aborted) {
    const missingPass3 = pendingIndices.filter(
      (idx) => !translatedIdsSet.has(all[idx].id)
    );
    await runChunkPass(
      missingPass3,
      Math.min(3, batchSize),
      Math.min(2, concurrency),
      2,
      2,
      true
    );
  }

  if (translatedNow === 0 && lastBatchError) {
    throw lastBatchError;
  }

  const updated = getEpisodeById(episodeId);
  const finalSegments = updated?.transcript ?? all;
  const missingCount = finalSegments.filter((s) => !s.zh?.trim()).length;
  return {
    total: all.length,
    translatedNow,
    cachedCount,
    missingCount,
    segments: finalSegments,
  };
}

export function formatCompactTranscript(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${formatTime(s.start)}] ${s.orig}${s.zh ? ` (${s.zh})` : ""}`)
    .join("\n");
}

function formatSingleLangTranscript(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${formatTime(s.start)}] ${s.zh?.trim() || s.orig}`)
    .join("\n");
}

function parseTimestampSec(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/^\[|\]$/g, "");
    if (/^\d+(\.\d+)?$/.test(cleaned)) {
      return Math.max(0, Math.round(Number(cleaned)));
    }
    const parts = cleaned.split(":").map((p) => Number(p));
    if (parts.length === 2 && parts.every(Number.isFinite)) {
      return Math.max(0, Math.round(parts[0] * 60 + parts[1]));
    }
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return Math.max(
        0,
        Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2])
      );
    }
  }
  return 0;
}

const MAX_DIRECT_TRANSCRIPT_CHARS = 48_000;

export async function generateEpisodeGuide(
  episodeId: string,
  options?: {
    templateId?: GuideTemplateId;
    customPrompt?: string;
    force?: boolean;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<{ guide: AiGuide; fromCache: boolean }> {
  const ep = getEpisodeById(episodeId);
  if (!ep) throw new Error(`未找到单集 ${episodeId}`);
  if (ep.transcript.length === 0) {
    throw new Error("该单集尚无字幕，请先获取或转写字幕后再生成导读");
  }

  const settings = getAppSettings();
  const templateId = options?.templateId ?? settings.guideTemplate ?? "deep";
  if (!options?.force && ep.guide && ep.guide.templateId === templateId) {
    return { guide: ep.guide, fromCache: true };
  }

  const cfg = resolveTaskLlmConfig("guide", settings);
  assertKeyPresent(cfg);

  const preset = GUIDE_TEMPLATE_PRESETS.find((t) => t.id === templateId);
  const templateInstruction =
    templateId === "custom"
      ? options?.customPrompt?.trim() ||
        settings.customGuidePrompt?.trim() ||
        GUIDE_TEMPLATE_PRESETS[0].instruction
      : preset?.instruction ?? GUIDE_TEMPLATE_PRESETS[0].instruction;

  let transcriptContext = formatSingleLangTranscript(ep.transcript);

  if (transcriptContext.length > MAX_DIRECT_TRANSCRIPT_CHARS) {
    const chunkCount = Math.min(
      4,
      Math.max(2, Math.ceil(transcriptContext.length / MAX_DIRECT_TRANSCRIPT_CHARS))
    );
    const chunkSize = Math.ceil(ep.transcript.length / chunkCount);
    const slices: TranscriptSegment[][] = [];
    for (let i = 0; i < ep.transcript.length; i += chunkSize) {
      slices.push(ep.transcript.slice(i, i + chunkSize));
    }
    const sectionSummaries = await Promise.all(
      slices.map((slice) =>
        completeLlm(
          cfg,
          [
            {
              role: "system",
              content:
                "你是长播客分段提炼助手。请保留关键时间戳 [MM:SS]，用简洁的简体中文要点提炼该分段的核心讨论内容、论点与数据（400字以内）。",
            },
            {
              role: "user",
              content: formatSingleLangTranscript(slice),
            },
          ],
          {
            temperature: 0.2,
            fetchImpl: options?.fetchImpl,
            signal: options?.signal,
          }
        )
      )
    );
    transcriptContext = sectionSummaries.join("\n\n---\n\n");
  }

  const prompt = [
    `单集标题：${ep.title}`,
    `频道：${ep.channel}`,
    `总时长：${formatTime(ep.durationSec)}`,
    `导读风格要求：${templateInstruction}`,
    "",
    "请严格基于以下带时间戳的字幕文稿，输出简体中文 JSON：",
    "{",
    '  "tldr": "一句话高密度总结（60-120字）",',
    '  "timeline": [{ "start": 秒数(整数), "title": "章节标题", "summary": "1-2句要点" }],',
    '  "takeaways": ["核心观点1", "核心观点2", "核心观点3"],',
    '  "highlights": [{ "start": 开始秒数, "end": 结束秒数, "reason": "推荐先听这一段的理由" }]',
    "}",
    "",
    "文稿内容：",
    transcriptContext,
  ].join("\n");

  const raw = await completeLlm(
    cfg,
    [
      {
        role: "system",
        content:
          "你是 Arbok AI 导读引擎。严格依据提供的字幕文稿与时间戳提炼结构化导读，绝不编造不存在的内容，只输出有效 JSON。",
      },
      { role: "user", content: prompt },
    ],
    {
      temperature: 0.3,
      jsonMode: true,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
    }
  );

  const parsed = extractJsonObject<{
    tldr?: string;
    timeline?: Array<{ start: unknown; title?: string; summary?: string }>;
    takeaways?: unknown[];
    highlights?: Array<{ start: unknown; end: unknown; reason?: string }>;
  }>(raw);

  const guide: AiGuide = {
    modelName: cfg.model,
    templateId,
    tldr: parsed.tldr?.trim() || `围绕《${ep.title}》生成的结构化导读。`,
    timeline: Array.isArray(parsed.timeline)
      ? parsed.timeline
          .map((item) => ({
            start: parseTimestampSec(item.start),
            title: String(item.title ?? "").trim(),
            summary: String(item.summary ?? "").trim(),
          }))
          .filter((item) => item.title.length > 0)
      : [],
    takeaways: Array.isArray(parsed.takeaways)
      ? parsed.takeaways.map((t) => String(t ?? "").trim()).filter(Boolean)
      : [],
    highlights: Array.isArray(parsed.highlights)
      ? parsed.highlights
          .map((h) => {
            const start = parseTimestampSec(h.start);
            const rawEnd = parseTimestampSec(h.end);
            return {
              start,
              end: rawEnd > start ? rawEnd : start + 45,
              reason: String(h.reason ?? "").trim(),
            };
          })
          .filter((h) => h.reason.length > 0)
      : [],
  };

  saveAiGuide(episodeId, guide);
  return { guide, fromCache: false };
}

export function selectTranscriptContextForQuestion(
  ep: Episode,
  question: string,
  maxChars = MAX_DIRECT_TRANSCRIPT_CHARS
): string {
  const full = formatCompactTranscript(ep.transcript);
  if (full.length <= maxChars) return full;

  const keywords = question
    .toLowerCase()
    .split(/[\s,，。？！?!、;；:：]+/)
    .filter((w) => w.length >= 2);

  const formattedLines = ep.transcript.map(
    (s) => `[${formatTime(s.start)}] ${s.orig}${s.zh ? ` (${s.zh})` : ""}`
  );

  const scored = ep.transcript
    .map((seg, idx) => {
      const haystack = `${seg.orig} ${seg.zh ?? ""}`.toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (haystack.includes(kw)) score += 3;
      }
      return { idx, score };
    })
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const picked = new Set<number>();
  let usedChars = 0;

  const tryAdd = (idx: number): boolean => {
    if (idx < 0 || idx >= ep.transcript.length || picked.has(idx)) return false;
    const len = formattedLines[idx].length + 1;
    if (picked.size > 0 && usedChars + len > maxChars) return false;
    picked.add(idx);
    usedChars += len;
    return true;
  };

  for (const { idx } of scored) {
    if (usedChars >= maxChars) break;
    const added = tryAdd(idx);
    if (added) {
      tryAdd(idx - 1);
      tryAdd(idx + 1);
    }
  }

  return [...picked]
    .sort((a, b) => a - b)
    .map((idx) => formattedLines[idx])
    .join("\n")
    .slice(0, maxChars);
}

export async function streamEpisodeChat(
  episodeId: string,
  question: string,
  onDelta: (delta: string) => void,
  options?: {
    provider?: LlmProviderId;
    model?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }> {
  const ep = getEpisodeById(episodeId);
  if (!ep) throw new Error(`未找到单集 ${episodeId}`);
  if (ep.transcript.length === 0) {
    throw new Error("该单集尚无字幕，请先获取或转写字幕后再向 AI 提问");
  }

  const settings = getAppSettings();
  const cfg = resolveTaskLlmConfig("chat", settings, {
    ...(options?.provider ? { provider: options.provider } : {}),
    ...(options?.model ? { model: options.model } : {}),
  });
  assertKeyPresent(cfg);

  const contextText = selectTranscriptContextForQuestion(ep, question);
  const systemPrompt = [
    "你是 Arbok 单集问答助手。请严格基于下方提供的带时间戳字幕回答用户问题。",
    "规则：",
    "1. 回答必须使用简体中文，清晰、简洁、有条理。",
    "2. 凡引用文稿观点、数据或原话处，必须在正文中用 [MM:SS] 格式标注对应时间戳（例如 [01:45]），方便用户点击跳转原声核对。",
    "3. 若文稿未提及，请明确说明「本期文稿中未提及此细节」。",
    "4. 排版要求：先用 1-2 句给出核心结论，随后分点阐述时必须「每一点单独换一行」（使用 1. / 2. / 3. 有序列表或 - 无序列表，每条之间单独换行），重点词可用 **加粗** 突出，严禁将多个编号要点挤在同一段落里。",
    "",
    `单集：${ep.title}（${ep.channel}）`,
    "字幕文稿：",
    contextText,
  ].join("\n");

  const history: LlmChatMessage[] = ep.chat.slice(-10).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const userMessage: ChatMessage = {
    id: `u-${Date.now()}`,
    role: "user",
    content: question,
  };
  appendChatMessage(episodeId, userMessage);

  const replyText = await streamLlm(
    cfg,
    [
      { role: "system", content: systemPrompt },
      ...history,
      { role: "user", content: question },
    ],
    onDelta,
    {
      temperature: 0.35,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
    }
  );

  const assistantMessage: ChatMessage = {
    id: `a-${Date.now() + 1}`,
    role: "assistant",
    content: replyText.trim(),
  };
  appendChatMessage(episodeId, assistantMessage);

  return { userMessage, assistantMessage };
}

export async function generateEpisodeChapters(
  episodeId: string,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal }
): Promise<EpisodeChapter[]> {
  const ep = getEpisodeById(episodeId);
  if (!ep) throw new Error(`未找到单集 ${episodeId}`);
  if (ep.transcript.length === 0) {
    throw new Error("该单集尚无字幕，请先获取或转写字幕后再划分章节");
  }

  const settings = getAppSettings();
  const cfg = resolveTaskLlmConfig("chapters", settings);
  assertKeyPresent(cfg);

  const lines = ep.transcript
    .map((s) => `[${Math.floor(s.start)}s] ${s.zh?.trim() || s.orig}`)
    .join("\n")
    .slice(0, 100_000);

  const raw = await completeLlm(
    cfg,
    [
      {
        role: "system",
        content:
          "你是播客与视频章节划分助手。按话题转折划分 5–12 个精炼中文章节，标题不超过 18 个字、不要加序号，返回严格 JSON：{\"chapters\":[{\"start\":整数秒,\"title\":\"章节标题\"}]}。",
      },
      {
        role: "user",
        content: `节目标题：${ep.title}\n总时长：${ep.durationSec} 秒\n\n带时间戳文稿：\n${lines}`,
      },
    ],
    {
      temperature: 0.2,
      jsonMode: true,
      timeoutMs: 45_000,
      fetchImpl: options?.fetchImpl,
      signal: options?.signal,
    }
  );

  const parsed = extractJsonObject(raw) as {
    chapters?: Array<{ start?: number | string; title?: string }>;
  };
  const rawList = Array.isArray(parsed?.chapters) ? parsed.chapters : [];
  const chapters: EpisodeChapter[] = rawList
    .map((item) => ({
      start: Math.max(0, Math.round(parseTimestampSec(item.start))),
      title: String(item.title ?? "").trim().slice(0, 60),
      source: "ai" as const,
    }))
    .filter((c) => c.title.length > 0 && (ep.durationSec <= 0 || c.start < ep.durationSec))
    .sort((a, b) => a.start - b.start);

  const deduped: EpisodeChapter[] = [];
  for (const ch of chapters) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(ch.start - prev.start) < 5) continue;
    deduped.push(ch);
  }
  if (deduped.length === 0) {
    throw new Error("AI 未能解析出有效章节，请重试");
  }
  if (deduped[0].start > 5) {
    deduped[0] = { ...deduped[0], start: 0 };
  }

  updateEpisodeChapters(episodeId, deduped);
  return deduped;
}

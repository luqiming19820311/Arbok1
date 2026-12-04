import type { RefineJobState, TranscriptSegment } from "@/components/arbok/types";
import { getAppSettings, getEpisodeById, saveSegmentTranslations } from "./db";
import {
  formatGlossaryPromptLines,
  loadEpisodeGlossary,
  loadShowGlossary,
} from "./glossary";
import { assertKeyPresent, completeLlm, resolveLlmConfig } from "./llm";
import { recordTranslationMemory } from "./translation-memory";

const SCENE_MIN_S = 120;
const SCENE_MAX_S = 300;
const SCENE_MAX_LINES = 80;
const SCENE_PAUSE_S = 1.5;
const MAX_CPS = 9;
const REFINE_VERSION = "refine-v1";

export interface RefineScene {
  index: number;
  segments: TranscriptSegment[];
  startSec: number;
  endSec: number;
}

export function groupSegmentsIntoScenes(segments: TranscriptSegment[]): RefineScene[] {
  const translated = segments.filter((s) => Boolean(s.zh?.trim()));
  if (translated.length === 0) return [];

  const scenes: RefineScene[] = [];
  let bucket: TranscriptSegment[] = [];

  for (let i = 0; i < translated.length; i++) {
    const seg = translated[i];
    if (bucket.length === 0) {
      bucket.push(seg);
      continue;
    }
    const startSec = bucket[0].start;
    const dur = seg.end - startSec;
    const prev = bucket[bucket.length - 1];
    const gap = Math.max(0, seg.start - prev.end);
    const shouldSplit =
      bucket.length >= SCENE_MAX_LINES ||
      dur >= SCENE_MAX_S ||
      (dur >= SCENE_MIN_S && gap >= SCENE_PAUSE_S);

    if (shouldSplit) {
      scenes.push({
        index: scenes.length,
        segments: bucket,
        startSec: bucket[0].start,
        endSec: bucket[bucket.length - 1].end,
      });
      bucket = [seg];
    } else {
      bucket.push(seg);
    }
  }
  if (bucket.length > 0) {
    scenes.push({
      index: scenes.length,
      segments: bucket,
      startSec: bucket[0].start,
      endSec: bucket[bucket.length - 1].end,
    });
  }
  return scenes;
}

export function orderScenesFromPlayhead(
  scenes: RefineScene[],
  playheadSec: number
): RefineScene[] {
  if (scenes.length <= 1 || playheadSec <= 0) return scenes;
  let pivot = scenes.findIndex((sc) => sc.endSec >= playheadSec);
  if (pivot < 0) pivot = 0;
  return [...scenes.slice(pivot), ...scenes.slice(0, pivot)];
}

export function checkRefineCandidate(
  originalDraft: string,
  candidate: string
): boolean {
  const base = originalDraft.trim();
  const next = candidate.trim();
  if (!next || next === base) return false;
  if (/^(OK|NONE|ORIG:|DRAFT:|\d+\|)/i.test(next)) return false;

  // Preserve numeric facts
  const baseNums = base.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const num of baseNums) {
    if (!next.includes(num)) return false;
  }

  // Length sanity guard
  if (base.length >= 6) {
    const ratio = next.length / base.length;
    if (ratio < 0.4 || ratio > 2.0) return false;
  }

  // Avoid introducing excessive extra Latin words
  const baseLatin = (base.match(/[A-Za-z]+/g) ?? []).length;
  const nextLatin = (next.match(/[A-Za-z]+/g) ?? []).length;
  if (nextLatin > baseLatin + 3) return false;

  return true;
}

function parsePipeOutput(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of raw.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s*\|\s*(.+)$/);
    if (!m) continue;
    const id = Number.parseInt(m[1], 10);
    const val = m[2].trim();
    if (Number.isFinite(id) && val) {
      out.set(id, val);
    }
  }
  return out;
}

interface ActiveRefineRunner {
  state: RefineJobState;
  abortController: AbortController;
  paused: boolean;
  resumeResolvers: Array<() => void>;
}

const activeRefineJobs = new Map<string, ActiveRefineRunner>();

export function getRefineJobState(episodeId: string): RefineJobState | null {
  return activeRefineJobs.get(episodeId)?.state ?? null;
}

export function pauseRefineJob(episodeId: string): RefineJobState | null {
  const runner = activeRefineJobs.get(episodeId);
  if (!runner || runner.state.status !== "running") return runner?.state ?? null;
  runner.paused = true;
  runner.state = { ...runner.state, status: "paused", updatedAt: Date.now() };
  return runner.state;
}

export function resumeRefineJob(episodeId: string): RefineJobState | null {
  const runner = activeRefineJobs.get(episodeId);
  if (!runner) return null;
  if (runner.paused) {
    runner.paused = false;
    runner.state = { ...runner.state, status: "running", updatedAt: Date.now() };
    const resolvers = runner.resumeResolvers.splice(0);
    for (const r of resolvers) r();
  }
  return runner.state;
}

export function cancelRefineJob(episodeId: string): void {
  const runner = activeRefineJobs.get(episodeId);
  if (!runner) return;
  runner.abortController.abort();
  const resolvers = runner.resumeResolvers.splice(0);
  for (const r of resolvers) r();
  activeRefineJobs.delete(episodeId);
}

async function waitIfPaused(runner: ActiveRefineRunner): Promise<void> {
  if (!runner.paused) return;
  await new Promise<void>((resolve) => {
    runner.resumeResolvers.push(resolve);
  });
}

export function startRefineJob(
  episodeId: string,
  options?: { playheadSec?: number; fetchImpl?: typeof fetch }
): RefineJobState {
  const existing = activeRefineJobs.get(episodeId);
  if (existing && existing.state.status === "running") {
    return existing.state;
  }
  if (existing && existing.state.status === "paused") {
    return resumeRefineJob(episodeId) ?? existing.state;
  }

  const ep = getEpisodeById(episodeId);
  if (!ep) {
    throw new Error(`未找到单集 ${episodeId}`);
  }
  const scenes = orderScenesFromPlayhead(
    groupSegmentsIntoScenes(ep.transcript),
    options?.playheadSec ?? ep.positionSec ?? 0
  );
  if (scenes.length === 0) {
    const idleState: RefineJobState = {
      episodeId,
      status: "done",
      completedScenes: 0,
      totalScenes: 0,
      percent: 100,
      refinedLines: 0,
      updatedAt: Date.now(),
    };
    return idleState;
  }

  const abortController = new AbortController();
  const runner: ActiveRefineRunner = {
    state: {
      episodeId,
      status: "running",
      completedScenes: 0,
      totalScenes: scenes.length,
      percent: 0,
      refinedLines: 0,
      stage: "rewrite",
      updatedAt: Date.now(),
    },
    abortController,
    paused: false,
    resumeResolvers: [],
  };
  activeRefineJobs.set(episodeId, runner);

  void runRefinePipeline(runner, ep.title, ep.subId, scenes, options?.fetchImpl);
  return runner.state;
}

async function runRefinePipeline(
  runner: ActiveRefineRunner,
  title: string,
  subId: string | null,
  scenes: RefineScene[],
  fetchImpl?: typeof fetch
): Promise<void> {
  const { episodeId } = runner.state;
  const settings = getAppSettings();
  const provider =
    settings.llmTranslateProvider && settings.llmTranslateProvider !== "default"
      ? settings.llmTranslateProvider
      : settings.llmProvider;
  const cfg = resolveLlmConfig(
    provider !== settings.llmProvider ? { provider } : undefined,
    settings
  );

  try {
    assertKeyPresent(cfg);
  } catch (err) {
    runner.state = {
      ...runner.state,
      status: "error",
      error: err instanceof Error ? err.message : "缺少 API Key",
      updatedAt: Date.now(),
    };
    return;
  }

  const glossaryBlock = formatGlossaryPromptLines(
    loadShowGlossary(subId),
    loadEpisodeGlossary(episodeId),
    title
  );
  const targetKey = settings.translationPair || "auto-zh";

  try {
    for (let sIdx = 0; sIdx < scenes.length; sIdx++) {
      if (runner.abortController.signal.aborted) return;
      await waitIfPaused(runner);
      if (runner.abortController.signal.aborted) return;

      const scene = scenes[sIdx];
      const working = new Map<number, string>(
        scene.segments.map((s) => [s.id, s.zh ?? ""])
      );

      // Pass 1: Rewrite (spoken Chinese, strip translationese)
      runner.state = { ...runner.state, stage: "rewrite", updatedAt: Date.now() };
      const rewriteInput = scene.segments
        .map((s) => `${s.id}|ORIG: ${s.orig} || DRAFT: ${s.zh ?? ""}`)
        .join("\n");
      const rewriteRaw = await completeLlm(
        cfg,
        [
          {
            role: "system",
            content: [
              "你是专业播客字幕精修译者（重写阶段）。结合整段语境把初稿润色为自然流畅的中文口语字幕，消除翻译腔，保留全部事实与数字，保持术语统一。",
              "每行输出 `id|精修后译文`，严禁合并或漏行。",
              glossaryBlock ? `术语表：\n${glossaryBlock}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          },
          { role: "user", content: rewriteInput },
        ],
        {
          temperature: 0.25,
          timeoutMs: 45_000,
          fetchImpl,
          signal: runner.abortController.signal,
        }
      );
      const rewritten = parsePipeOutput(rewriteRaw);
      for (const seg of scene.segments) {
        const cand = rewritten.get(seg.id);
        if (cand && checkRefineCandidate(working.get(seg.id) ?? "", cand)) {
          working.set(seg.id, cand);
        }
      }

      if (runner.abortController.signal.aborted) return;
      await waitIfPaused(runner);

      // Pass 2: Review (MQM Critic)
      runner.state = { ...runner.state, stage: "review", updatedAt: Date.now() };
      const reviewInput = scene.segments
        .map((s) => `${s.id}|ORIG: ${s.orig} || ZH: ${working.get(s.id) ?? ""}`)
        .join("\n");
      const reviewRaw = await completeLlm(
        cfg,
        [
          {
            role: "system",
            content:
              "你是严谨的字幕质量评审员（MQM Critic）。检查漏译、误译、术语不一致、严重翻译腔或超长语速（>9字/秒）。仅输出有问题的行：`id|accuracy/terminology/fluency/style|简短修改建议（<=30字）`。若全部合格，仅输出 `OK`。",
          },
          { role: "user", content: reviewInput },
        ],
        {
          temperature: 0.1,
          timeoutMs: 35_000,
          fetchImpl,
          signal: runner.abortController.signal,
        }
      );

      // Pass 3: Revise flagged lines + fast-speech budget
      const flaggedIssues: string[] = [];
      if (reviewRaw.trim().toUpperCase() !== "OK") {
        for (const line of reviewRaw.split(/\r?\n/)) {
          if (/^\d+\s*\|/.test(line.trim())) flaggedIssues.push(line.trim());
        }
      }
      // Also flag overly dense lines (> 9 chars/s)
      for (const seg of scene.segments) {
        const zh = working.get(seg.id) ?? "";
        const dur = Math.max(0.6, seg.end - seg.start);
        const maxBudget = Math.max(8, Math.floor(dur * MAX_CPS));
        if (zh.length > maxBudget * 1.35) {
          flaggedIssues.push(`${seg.id}|style|语速偏快请精简至${maxBudget}字内不丢事实`);
        }
      }

      if (flaggedIssues.length > 0 && !runner.abortController.signal.aborted) {
        runner.state = { ...runner.state, stage: "revise", updatedAt: Date.now() };
        const flaggedIds = new Set(
          flaggedIssues.map((l) => Number.parseInt(l.split("|")[0], 10))
        );
        const revisePayload = scene.segments
          .filter((s) => flaggedIds.has(s.id))
          .map((s) => `${s.id}|ORIG: ${s.orig} || CURRENT: ${working.get(s.id) ?? ""}`)
          .join("\n");
        const reviseRaw = await completeLlm(
          cfg,
          [
            {
              role: "system",
              content:
                "你是字幕修订译者。根据评审意见修订对应句子，每行输出 `id|修订后译文`，保留数字与事实。",
            },
            {
              role: "user",
              content: `评审意见：\n${flaggedIssues.join("\n")}\n\n待修订句子：\n${revisePayload}`,
            },
          ],
          {
            temperature: 0.2,
            timeoutMs: 35_000,
            fetchImpl,
            signal: runner.abortController.signal,
          }
        );
        const revised = parsePipeOutput(reviseRaw);
        for (const seg of scene.segments) {
          const cand = revised.get(seg.id);
          if (cand && checkRefineCandidate(working.get(seg.id) ?? "", cand)) {
            working.set(seg.id, cand);
          }
        }
      }

      // Persist refined translations to SQLite + Translation Memory
      const changedRows: Array<{ id: number; zh: string; orig: string }> = [];
      for (const seg of scene.segments) {
        const nextZh = working.get(seg.id)?.trim();
        if (nextZh && nextZh !== (seg.zh ?? "").trim()) {
          changedRows.push({ id: seg.id, zh: nextZh, orig: seg.orig });
        }
      }
      if (changedRows.length > 0) {
        saveSegmentTranslations(
          episodeId,
          changedRows.map((r) => ({ id: r.id, zh: r.zh }))
        );
        recordTranslationMemory(
          episodeId,
          targetKey,
          changedRows.map((r) => ({
            orig: r.orig,
            zh: r.zh,
            quality: "refined",
            version: REFINE_VERSION,
          }))
        );
      }

      const completedScenes = sIdx + 1;
      runner.state = {
        ...runner.state,
        completedScenes,
        percent: Math.round((completedScenes / scenes.length) * 100),
        refinedLines: runner.state.refinedLines + changedRows.length,
        updatedAt: Date.now(),
      };
    }

    if (!runner.abortController.signal.aborted) {
      runner.state = {
        ...runner.state,
        status: "done",
        completedScenes: scenes.length,
        percent: 100,
        updatedAt: Date.now(),
      };
    }
  } catch (err) {
    if (runner.abortController.signal.aborted) return;
    runner.state = {
      ...runner.state,
      status: "error",
      error: err instanceof Error ? err.message : "后台精修失败",
      updatedAt: Date.now(),
    };
  }
}

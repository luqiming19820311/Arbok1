import type { TranscriptSegment, WordTiming } from "@/components/arbok/types";
import { getBlob, setBlob, updateSegmentOriginals } from "./db";
import {
  AI_LEXICON_TERMS,
  formatAiLexiconForPrompt,
  type EpisodeGlossary,
  type ShowGlossary,
} from "./glossary";
import { hashSourceText } from "./translation-memory";

const PROOFREAD_PROMPT_VERSION = "pf-v1";
const WINDOW_LINES = 80;
const WINDOW_CHARS = 5000;

function stripPunctAndCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "")
    .trim();
}

function lcsLength(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  // Cap DP size for safety on unusually long lines
  if (m * n > 250_000) return Math.min(m, n);
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      if (chA === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] > curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    prev.set(curr);
    curr.fill(0);
  }
  return prev[n];
}

export function acceptCorrection(original: string, corrected: string): boolean {
  const orig = original.trim();
  const next = corrected.trim();
  if (!orig || !next || orig === next) return false;

  // Reject punctuation/whitespace/case-only changes
  if (stripPunctAndCase(orig) === stripPunctAndCase(next)) {
    return false;
  }

  const isCjk =
    (orig.match(/[\u4e00-\u9fff]/g) ?? []).length >= orig.length * 0.25;
  const minSim = isCjk ? 0.75 : 0.7;
  const maxLen = Math.max(orig.length, next.length);
  const sim = lcsLength(orig.toLowerCase(), next.toLowerCase()) / Math.max(1, maxLen);
  if (sim < minSim) return false;

  const origTokens = orig.split(/\s+/).filter(Boolean);
  const nextTokens = next.split(/\s+/).filter(Boolean);
  const tokenCount = Math.max(1, origTokens.length);
  let diffTokens = Math.abs(origTokens.length - nextTokens.length);
  const minToks = Math.min(origTokens.length, nextTokens.length);
  for (let i = 0; i < minToks; i++) {
    if (origTokens[i].toLowerCase() !== nextTokens[i].toLowerCase()) {
      diffTokens += 1;
    }
  }
  const maxAllowedDiff = Math.max(2, Math.ceil(tokenCount * 0.3));
  return diffTokens <= maxAllowedDiff;
}

export function rebindWordTimings(
  original: string,
  corrected: string,
  words?: WordTiming[]
): WordTiming[] | undefined {
  if (!Array.isArray(words) || words.length === 0) return words;
  const nextTokens = corrected.trim().split(/\s+/).filter(Boolean);
  if (nextTokens.length === 0) return words;

  const spanStart = words[0].s;
  const spanEnd = words[words.length - 1].e;
  if (nextTokens.length === words.length) {
    return nextTokens.map((w, i) => ({
      ...words[i],
      w,
    }));
  }

  const totalChars = Math.max(
    1,
    nextTokens.reduce((acc, t) => acc + t.length, 0)
  );
  const dur = Math.max(0.2, spanEnd - spanStart);
  let cursor = spanStart;
  return nextTokens.map((w, idx) => {
    const share = (w.length / totalChars) * dur;
    const s = Number(cursor.toFixed(2));
    cursor += share;
    const e = idx === nextTokens.length - 1 ? spanEnd : Number(cursor.toFixed(2));
    return { s, e, w };
  });
}

/**
 * Fast deterministic pass using the built-in 257-term AI lexicon variant table.
 * Fixes high-confidence ASR mishearings (e.g. "cloud code" -> "Claude Code") with zero LLM cost.
 */
export function applyDeterministicLexiconCorrections(
  segments: TranscriptSegment[]
): Array<{ id: number; orig: string; words?: WordTiming[] }> {
  const variantPairs: Array<{ pattern: RegExp; canonical: string; len: number }> = [];
  for (const entry of AI_LEXICON_TERMS) {
    if (!entry.v || entry.v.length === 0) continue;
    for (const variant of entry.v) {
      const v = variant.trim();
      if (v.length < 3) continue;
      const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = /[\u4e00-\u9fff]/.test(v)
        ? new RegExp(escaped, "gi")
        : new RegExp(`\\b${escaped}\\b`, "gi");
      variantPairs.push({ pattern: re, canonical: entry.t, len: v.length });
    }
  }
  // Match longest multi-word phrases first (e.g. "cloud code" -> "Claude Code" before "cloud" -> "Claude")
  variantPairs.sort((a, b) => b.len - a.len);

  const updates: Array<{ id: number; orig: string; words?: WordTiming[] }> = [];
  for (const seg of segments) {
    let nextText = seg.orig;
    for (const { pattern, canonical } of variantPairs) {
      nextText = nextText.replace(pattern, canonical);
    }
    if (nextText !== seg.orig && acceptCorrection(seg.orig, nextText)) {
      updates.push({
        id: seg.id,
        orig: nextText,
        words: rebindWordTimings(seg.orig, nextText, seg.words),
      });
    }
  }
  return updates;
}

export async function proofreadEpisodeProperNouns(options: {
  episodeId: string;
  title: string;
  segments: TranscriptSegment[];
  showGlossary?: ShowGlossary | null;
  episodeGlossary?: EpisodeGlossary | null;
  callLlm?: (system: string, user: string) => Promise<string>;
  signal?: AbortSignal;
}): Promise<{ changedIds: number[]; updatedSegments: TranscriptSegment[] }> {
  const { episodeId, segments } = options;
  if (segments.length === 0) {
    return { changedIds: [], updatedSegments: segments };
  }

  const fingerprint = hashSourceText(
    `${PROOFREAD_PROMPT_VERSION}|${segments.map((s) => s.orig).join("\n")}`
  );
  const cached = getBlob<{ fp: string }>(`pf:${episodeId}`, "proofread");
  if (cached?.fp === fingerprint) {
    return { changedIds: [], updatedSegments: segments };
  }

  const working = segments.map((s) => ({ ...s }));
  const changedMap = new Map<number, { id: number; orig: string; words?: WordTiming[] }>();

  // Step 1: Deterministic 257-term AI lexicon variant correction
  const deterministic = applyDeterministicLexiconCorrections(working);
  for (const u of deterministic) {
    changedMap.set(u.id, u);
    const seg = working.find((s) => s.id === u.id);
    if (seg) {
      seg.orig = u.orig;
      if (u.words) seg.words = u.words;
    }
  }

  // Step 2: Optional LLM proper-noun pass for remaining phonetic ASR mishearings
  if (options.callLlm && !options.signal?.aborted) {
    const lexiconPrompt = formatAiLexiconForPrompt();
    const systemPrompt = [
      "你是语音转写（ASR）专有名词纠错器。只修复明显听错的人名、公司名、产品名、AI 技术术语，严禁改写语法、标点或大小写。",
      "输出格式：每行仅输出有修改的行 `id|修正后的完整原句`；若整批无需修改，只输出 `NONE`。",
      `内置 257 条 AI 领域术语词表（标准写法 <- 常见误听）：${lexiconPrompt}`,
    ].join("\n");

    const glossaryHints = [
      ...(options.episodeGlossary?.terms ?? []).map((t) => t.src),
      ...(options.showGlossary?.terms ?? []).map((t) => t.src),
    ]
      .slice(0, 40)
      .join(", ");

    let cursor = 0;
    while (cursor < working.length && !options.signal?.aborted) {
      const windowSlice: TranscriptSegment[] = [];
      let chars = 0;
      while (
        cursor < working.length &&
        windowSlice.length < WINDOW_LINES &&
        chars + working[cursor].orig.length <= WINDOW_CHARS
      ) {
        windowSlice.push(working[cursor]);
        chars += working[cursor].orig.length + 12;
        cursor += 1;
      }
      if (windowSlice.length === 0) break;

      const userPrompt = [
        `节目标题：${options.title}`,
        glossaryHints ? `已知术语：${glossaryHints}` : "",
        windowSlice.map((s) => `${s.id}|${s.orig}`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n");

      try {
        const raw = await options.callLlm(systemPrompt, userPrompt);
        if (!raw || raw.trim().toUpperCase() === "NONE") continue;
        const byId = new Map(windowSlice.map((s) => [s.id, s]));
        for (const line of raw.split(/\r?\n/)) {
          const m = line.trim().match(/^(\d+)\s*\|\s*(.+)$/);
          if (!m) continue;
          const id = Number.parseInt(m[1], 10);
          const candidate = m[2].trim();
          const targetSeg = byId.get(id);
          if (!targetSeg) continue;
          if (!acceptCorrection(targetSeg.orig, candidate)) continue;
          const reboundWords = rebindWordTimings(
            targetSeg.orig,
            candidate,
            targetSeg.words
          );
          targetSeg.orig = candidate;
          if (reboundWords) targetSeg.words = reboundWords;
          changedMap.set(id, { id, orig: candidate, words: reboundWords });
        }
      } catch {
        // Proofreading is best-effort and must never block translation.
      }
    }
  }

  const updates = Array.from(changedMap.values());
  if (updates.length > 0) {
    updateSegmentOriginals(episodeId, updates);
  }

  const nextFp = hashSourceText(
    `${PROOFREAD_PROMPT_VERSION}|${working.map((s) => s.orig).join("\n")}`
  );
  setBlob(`pf:${episodeId}`, "proofread", { fp: nextFp, updatedAt: Date.now() });

  return {
    changedIds: updates.map((u) => u.id),
    updatedSegments: working,
  };
}

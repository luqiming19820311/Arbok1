import type { TranscriptSegment } from "@/components/arbok/types";

export const PIECE_MARK = "‖";

const TERMINAL_RE = /[.?!。？！…]$/;
const SOFT_BREAK_RE = /[，。、；：？！…,;:!?\s]/;
const GLUE_HEAD_RE = /^[的了吗呢吧着过地得么嘛啊呀哦，。、；：？！…）」』”’》]+/;

const MAX_GROUP_CUES = 4;
const MAX_GROUP_CHARS = 360;
const MAX_GROUP_GAP_S = 1.0;
const ZH_CPS = 9;
const ZH_PER_WORD = 1.6;

export interface SentenceGroup {
  primaryId: number;
  indices: number[];
  ids: number[];
  sources: string[];
  joinedSource: string;
  startSec: number;
  endSec: number;
  maxCharsBudget?: number;
}

function cueWeight(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.replace(/[\u4e00-\u9fff]/g, " ").match(/[A-Za-z0-9']+/g) ?? []).length;
  return Math.max(1, latin + cjk / 2);
}

export function buildSentenceGroups(
  allSegments: TranscriptSegment[],
  indices: number[]
): SentenceGroup[] {
  const groups: SentenceGroup[] = [];
  let i = 0;

  while (i < indices.length) {
    const startIdx = indices[i];
    const groupIndices = [startIdx];
    const groupIds = [allSegments[startIdx].id];
    const groupSources = [allSegments[startIdx].orig.trim()];
    let charLen = groupSources[0].length;

    while (
      i + 1 < indices.length &&
      groupIndices.length < MAX_GROUP_CUES
    ) {
      const prevIdx = indices[i];
      const nextIdx = indices[i + 1];
      if (nextIdx !== prevIdx + 1) break;
      const prevSeg = allSegments[prevIdx];
      const nextSeg = allSegments[nextIdx];
      if (TERMINAL_RE.test(prevSeg.orig.trim())) break;
      const gap = Math.max(0, nextSeg.start - prevSeg.end);
      if (gap > MAX_GROUP_GAP_S) break;
      const nextText = nextSeg.orig.trim();
      if (charLen + nextText.length + 3 > MAX_GROUP_CHARS) break;

      groupIndices.push(nextIdx);
      groupIds.push(nextSeg.id);
      groupSources.push(nextText);
      charLen += nextText.length + 3;
      i += 1;
    }

    const firstSeg = allSegments[groupIndices[0]];
    const lastSeg = allSegments[groupIndices[groupIndices.length - 1]];
    const dur = Math.max(0.5, lastSeg.end - firstSeg.start);
    const latinWords = groupSources
      .join(" ")
      .split(/\s+/)
      .filter((w) => /[A-Za-z]/.test(w)).length;
    const budget = Math.max(4, Math.floor(dur * ZH_CPS));
    const maxCharsBudget =
      latinWords * ZH_PER_WORD > budget * 1.15 ? budget : undefined;

    groups.push({
      primaryId: groupIds[0],
      indices: groupIndices,
      ids: groupIds,
      sources: groupSources,
      joinedSource: groupSources.join(` ${PIECE_MARK} `),
      startSec: firstSeg.start,
      endSec: lastSeg.end,
      ...(maxCharsBudget !== undefined ? { maxCharsBudget } : {}),
    });

    i += 1;
  }

  return groups;
}

export function formatCharBudgets(groups: SentenceGroup[]): string {
  const entries = groups
    .filter((g) => typeof g.maxCharsBudget === "number")
    .map((g) => `${g.primaryId}:${g.maxCharsBudget}`);
  return entries.length > 0 ? `MAX_CHARS: ${entries.join(", ")}` : "";
}

function fixGlue(pieces: string[]): string[] {
  const out = pieces.map((p) => p.trim());
  for (let i = 1; i < out.length; i++) {
    const m = out[i].match(GLUE_HEAD_RE);
    if (m && m[0].length < out[i].length) {
      out[i - 1] = `${out[i - 1]}${m[0]}`.trim();
      out[i] = out[i].slice(m[0].length).trim();
    }
  }
  return out;
}

function isLatinWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function proportionalSplit(text: string, sources: string[]): string[] {
  const clean = text.replaceAll(PIECE_MARK, "").replace(/\s+/g, " ").trim();
  const n = sources.length;
  if (n <= 1) return [clean];
  if (!clean) return sources.map(() => "");

  const weights = sources.map(cueWeight);
  const totalW = weights.reduce((a, b) => a + b, 0);
  const cuts: number[] = [];
  let accW = 0;

  for (let k = 0; k < n - 1; k++) {
    accW += weights[k];
    const ideal = Math.round((accW / totalW) * clean.length);
    const prevCut = cuts[cuts.length - 1] ?? 0;
    const windowRadius = Math.max(2, Math.round(clean.length / n / 3));
    const minPos = Math.max(prevCut + 1, ideal - windowRadius);
    const maxPos = Math.min(clean.length - (n - 1 - k), ideal + windowRadius);

    let chosen = Math.max(minPos, Math.min(maxPos, ideal));
    let bestDist = Infinity;
    for (let pos = minPos; pos <= maxPos; pos++) {
      if (SOFT_BREAK_RE.test(clean[pos - 1] ?? "")) {
        const dist = Math.abs(pos - ideal);
        if (dist < bestDist) {
          bestDist = dist;
          chosen = pos;
        }
      }
    }

    // Never split inside an alphanumeric Latin word
    if (isLatinWordChar(clean[chosen - 1]) && isLatinWordChar(clean[chosen])) {
      let shifted = chosen;
      while (shifted < maxPos && isLatinWordChar(clean[shifted])) shifted += 1;
      if (!isLatinWordChar(clean[shifted])) {
        chosen = shifted;
      } else {
        shifted = chosen;
        while (shifted > minPos && isLatinWordChar(clean[shifted - 1])) shifted -= 1;
        if (!isLatinWordChar(clean[shifted - 1])) chosen = shifted;
      }
    }

    cuts.push(chosen);
  }

  const pieces: string[] = [];
  let start = 0;
  for (const cut of cuts) {
    pieces.push(clean.slice(start, cut).trim());
    start = cut;
  }
  pieces.push(clean.slice(start).trim());
  return fixGlue(pieces);
}

export function splitPieces(translatedText: string, sources: string[]): string[] {
  if (sources.length <= 1) {
    return [translatedText.replaceAll(PIECE_MARK, "").trim()];
  }
  const rawParts = translatedText.split(PIECE_MARK).map((p) => p.trim());
  if (rawParts.length === sources.length && rawParts.every((p) => p.length > 0)) {
    return fixGlue(rawParts);
  }
  return proportionalSplit(translatedText, sources);
}

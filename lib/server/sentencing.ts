import type { TranscriptSegment, WordTiming } from "@/components/arbok/types";

const TERMINAL_PUNCT_RE = /[.?!。？！…]$/;
const CLAUSE_PUNCT_RE = /[,;:，、；：]$/;
const DANGLING_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "so", "for", "nor", "yet",
  "to", "of", "in", "on", "at", "by", "with", "from", "into", "about",
  "that", "which", "who", "whom", "whose", "where", "when", "while",
  "if", "as", "than", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "can", "could", "will", "would",
  "should", "may", "might", "must", "not", "my", "your", "our", "their", "its",
]);

const HARD_SILENCE_S = 1.0;
const MIN_GROUP_S = 1.0;
const MAX_UNIT_SIZE = 15; // 15 Latin words or 30 CJK chars

export function measureCueSize(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9']+/g) ?? []).length;
  return latin + cjk / 2;
}

export function endsOnDanglingWord(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || TERMINAL_PUNCT_RE.test(trimmed)) return false;
  const words = trimmed.split(/\s+/);
  const last = (words[words.length - 1] ?? "").replace(/[^A-Za-z']/g, "").toLowerCase();
  return DANGLING_WORDS.has(last);
}

export function needsSentencing(segments: TranscriptSegment[]): boolean {
  if (segments.length < 5) return false;

  let terminalCount = 0;
  let danglingCount = 0;
  let latinTotal = 0;
  let upperTotal = 0;

  for (const seg of segments) {
    const t = seg.orig.trim();
    if (TERMINAL_PUNCT_RE.test(t)) terminalCount += 1;
    if (endsOnDanglingWord(t)) danglingCount += 1;
    for (const ch of t) {
      if (ch >= "A" && ch <= "Z") {
        latinTotal += 1;
        upperTotal += 1;
      } else if (ch >= "a" && ch <= "z") {
        latinTotal += 1;
      }
    }
  }

  if (terminalCount / segments.length < 0.3) return true;
  if (latinTotal > 200 && upperTotal / latinTotal < 0.02) return true;
  if (danglingCount / segments.length > 0.2) return true;
  return false;
}

interface TokenUnit {
  w: string;
  s: number;
  e: number;
  score?: number;
}

function segmentToUnits(seg: TranscriptSegment): TokenUnit[] {
  if (Array.isArray(seg.words) && seg.words.length > 0) {
    return seg.words.map((w) => ({
      w: w.w,
      s: w.s,
      e: w.e,
      score: w.score,
    }));
  }
  const text = seg.orig.trim();
  if (!text) return [];
  const rawTokens = /[\u4e00-\u9fff]/.test(text)
    ? text.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|[A-Za-z0-9''-]+[^\s\u4e00-\u9fff]*|\S+/g) ?? [text]
    : text.split(/\s+/).filter(Boolean);
  const totalChars = Math.max(1, rawTokens.reduce((acc, t) => acc + t.length, 0));
  const dur = Math.max(0.2, seg.end - seg.start);
  let cursor = seg.start;

  return rawTokens.map((tok, i) => {
    const share = (tok.length / totalChars) * dur;
    const s = Number(cursor.toFixed(2));
    cursor += share;
    const e = i === rawTokens.length - 1 ? seg.end : Number(cursor.toFixed(2));
    return { w: tok, s, e };
  });
}

function joinUnitsText(units: TokenUnit[]): string {
  let out = "";
  for (const u of units) {
    if (!out) {
      out = u.w;
      continue;
    }
    const prevIsCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(out);
    const nextIsCjk = /^[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef,.;:!?]/.test(u.w);
    out += prevIsCjk && nextIsCjk ? u.w : ` ${u.w}`;
  }
  return out.trim();
}

function splitLongSpan(units: TokenUnit[]): TokenUnit[][] {
  if (units.length <= 2) return [units];
  const text = joinUnitsText(units);
  if (measureCueSize(text) <= MAX_UNIT_SIZE) return [units];

  const totalDur = units[units.length - 1].e - units[0].s;
  const mid = units.length / 2;
  let bestIdx = -1;
  let bestScore = -Infinity;

  for (let i = 1; i < units.length; i++) {
    const leftDur = units[i - 1].e - units[0].s;
    const rightDur = units[units.length - 1].e - units[i].s;
    if (totalDur >= 2.2 && (leftDur < MIN_GROUP_S || rightDur < MIN_GROUP_S)) {
      continue;
    }
    const prevW = units[i - 1].w;
    const pause = Math.max(0, units[i].s - units[i - 1].e);
    let score = -Math.abs(i - mid) / Math.max(1, mid);
    if (TERMINAL_PUNCT_RE.test(prevW)) score += 6;
    else if (CLAUSE_PUNCT_RE.test(prevW)) score += 3;
    if (pause >= 0.4) score += Math.min(4, pause * 3);
    const cleaned = prevW.replace(/[^A-Za-z']/g, "").toLowerCase();
    if (DANGLING_WORDS.has(cleaned)) score -= 4;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx <= 0 || bestIdx >= units.length) {
    bestIdx = Math.floor(units.length / 2);
  }
  return [
    ...splitLongSpan(units.slice(0, bestIdx)),
    ...splitLongSpan(units.slice(bestIdx)),
  ];
}

export function smartResegmentTranscript(
  segments: TranscriptSegment[]
): Array<{ start: number; end: number; orig: string; zh?: string; words?: WordTiming[] }> {
  if (segments.length < 2) {
    return segments.map((s) => ({
      start: s.start,
      end: s.end,
      orig: s.orig,
      zh: s.zh,
      words: s.words,
    }));
  }

  const hasWords = segments.some((s) => Array.isArray(s.words) && s.words.length > 0);
  const allUnits: TokenUnit[] = [];
  for (const seg of segments) {
    allUnits.push(...segmentToUnits(seg));
  }
  if (allUnits.length === 0) return [];

  // 1. Split at hard silence (>= 1.0s) or terminal punctuation after reasonable length
  const groups: TokenUnit[][] = [];
  let current: TokenUnit[] = [];

  for (let i = 0; i < allUnits.length; i++) {
    const unit = allUnits[i];
    const prev = current[current.length - 1];
    const gap = prev ? Math.max(0, unit.s - prev.e) : 0;

    if (prev && gap >= HARD_SILENCE_S) {
      groups.push(current);
      current = [unit];
      continue;
    }

    current.push(unit);
    const curText = joinUnitsText(current);
    const curDur = unit.e - current[0].s;
    const isTerminal = TERMINAL_PUNCT_RE.test(unit.w);

    if (isTerminal && curDur >= MIN_GROUP_S) {
      groups.push(current);
      current = [];
    } else if (measureCueSize(curText) >= MAX_UNIT_SIZE + 4 && !endsOnDanglingWord(curText)) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);

  // 2. Recursively split overly long groups
  const splitGroups: TokenUnit[][] = [];
  for (const g of groups) {
    splitGroups.push(...splitLongSpan(g));
  }

  // 3. Merge tiny (< 1.0s) fragments into adjacent group without crossing hard silence
  const merged: TokenUnit[][] = [];
  for (const g of splitGroups) {
    const dur = g[g.length - 1].e - g[0].s;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      dur < MIN_GROUP_S &&
      g[0].s - prev[prev.length - 1].e < HARD_SILENCE_S &&
      measureCueSize(joinUnitsText([...prev, ...g])) <= MAX_UNIT_SIZE + 3
    ) {
      merged[merged.length - 1] = [...prev, ...g];
    } else {
      merged.push(g);
    }
  }

  return merged.map((g) => ({
    start: Number(g[0].s.toFixed(2)),
    end: Number(Math.max(g[0].s + 0.3, g[g.length - 1].e).toFixed(2)),
    orig: joinUnitsText(g),
    ...(hasWords
      ? {
          words: g.map((u) => ({
            s: u.s,
            e: u.e,
            w: u.w,
            ...(u.score !== undefined ? { score: u.score } : {}),
          })),
        }
      : {}),
  }));
}

import type { TranscriptSegment } from "@/components/arbok/types";
import aiLexiconData from "./ai-lexicon.json";
import { getBlob, setBlob } from "./db";

export interface LexiconEntry {
  t: string;
  v?: string[];
  core?: boolean;
}

export interface GlossaryTerm {
  src: string;
  zh?: string;
  variants?: string[];
  user?: boolean;
  n?: number;
}

export interface GlossarySpeaker {
  name: string;
  zh?: string;
  n?: number;
}

export interface ShowGlossary {
  v: 1;
  terms: GlossaryTerm[];
  speakers: GlossarySpeaker[];
  episodes: string[];
}

export interface EpisodeGlossary {
  v: 1;
  summary?: string;
  terms: GlossaryTerm[];
  speakers: GlossarySpeaker[];
}

const TERM_CAP = 60;
const SPEAKER_CAP = 20;
const EPISODE_CAP = 200;
const HOTWORD_CAP = 60;

const AI_TOPIC_RE =
  /\b(ai|llm|gpt|claude|gemini|deepseek|qwen|openai|anthropic|agent|model|transformer|token|gpu|nvidia|coding|vibe|benchmark|fine-?tun|inference|rag|mcp|rlhf|multimodal|whisper|diffusion|startup|silicon|tech|大模型|人工智能|智能体|算力|模型|编程)\b/i;

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "what", "when",
  "where", "which", "about", "there", "their", "would", "could", "should",
  "really", "going", "think", "because", "people", "thing", "things", "just",
  "like", "know", "very", "more", "some", "into", "over", "also", "then",
  "than", "them", "they", "were", "been", "being", "will", "your", "ours",
  "yeah", "okay", "right", "well", "actually", "basically", "kind", "sort",
]);

export const AI_LEXICON_TERMS: LexiconEntry[] = Array.isArray(
  (aiLexiconData as { terms?: LexiconEntry[] }).terms
)
  ? (aiLexiconData as { terms: LexiconEntry[] }).terms
  : [];

export function formatAiLexiconForPrompt(): string {
  return AI_LEXICON_TERMS.map((entry) =>
    entry.v && entry.v.length > 0
      ? `${entry.t} <- ${entry.v.join(" / ")}`
      : entry.t
  ).join("; ");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchAiLexiconHotwords(aboutText: string): string[] {
  const lower = aboutText.toLowerCase();
  const matched: string[] = [];
  const seen = new Set<string>();

  for (const entry of AI_LEXICON_TERMS) {
    const term = entry.t.trim();
    if (term.length < 2) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    const re = /[\u4e00-\u9fff]/.test(term)
      ? new RegExp(escapeRegExp(term), "i")
      : new RegExp(`\\b${escapeRegExp(term)}\\b`, "i");
    if (re.test(aboutText) || entry.v?.some((v) => lower.includes(v.toLowerCase()))) {
      seen.add(key);
      matched.push(term);
    }
  }

  if (AI_TOPIC_RE.test(aboutText)) {
    for (const entry of AI_LEXICON_TERMS) {
      if (!entry.core) continue;
      const key = entry.t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      matched.push(entry.t);
    }
  }
  return matched;
}

export function buildAsrHotwords(options: {
  about: string;
  showGlossary?: ShowGlossary | null;
  episodeGlossary?: EpisodeGlossary | null;
  cap?: number;
}): string[] {
  const cap = options.cap ?? HOTWORD_CAP;
  const out: string[] = [];
  const seen = new Set<string>();

  const push = (raw?: string) => {
    if (!raw) return;
    const clean = raw.replace(/,/g, " ").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const t of options.episodeGlossary?.terms ?? []) {
    if (t.user) push(t.src);
  }
  for (const t of options.episodeGlossary?.terms ?? []) push(t.src);
  for (const s of options.episodeGlossary?.speakers ?? []) push(s.name);
  for (const t of options.showGlossary?.terms ?? []) push(t.src);
  for (const s of options.showGlossary?.speakers ?? []) push(s.name);
  for (const t of matchAiLexiconHotwords(options.about)) push(t);

  return out.slice(0, cap);
}

export function buildWhisperPromptWithHotwords(
  title: string,
  hotwords: string[],
  budgetChars = 160
): string {
  const cleanTitle = title.trim();
  const hwText = hotwords.slice(0, 18).join(", ");
  if (!hwText) return cleanTitle.slice(0, budgetChars);
  const titleReserve = Math.min(cleanTitle.length, Math.floor(budgetChars * 0.45));
  const hwBudget = Math.max(20, budgetChars - titleReserve - 4);
  const clippedHw = hwText.slice(0, hwBudget).replace(/,\s*[^,]*$/, "");
  return `${clippedHw}. ${cleanTitle}`.slice(0, budgetChars).trim();
}

export function extractCandidateTerms(segments: TranscriptSegment[]): string[] {
  const counts = new Map<string, number>();
  const capRe = /\b(?:[A-Z]{2,}[0-9]*|[A-Z][a-z]+(?:\s+[A-Z][a-z0-9]+){1,2}|[A-Z][a-z]+[A-Z][A-Za-z0-9]*)\b/g;

  for (const seg of segments) {
    const text = seg.orig;
    const matches = text.match(capRe) ?? [];
    for (const m of matches) {
      const clean = m.trim();
      if (clean.length < 2 || STOP_WORDS.has(clean.toLowerCase())) continue;
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([term]) => term);
}

export function loadShowGlossary(showId: string | null | undefined): ShowGlossary | null {
  if (!showId) return null;
  return getBlob<ShowGlossary>(`show:${showId}`, "show-ctx");
}

export function loadEpisodeGlossary(episodeId: string): EpisodeGlossary | null {
  return getBlob<EpisodeGlossary>(episodeId, "ctx");
}

export function saveEpisodeGlossary(
  episodeId: string,
  glossary: EpisodeGlossary
): void {
  setBlob(episodeId, "ctx", glossary);
}

export function mergeIntoShowGlossary(
  showId: string,
  episodeId: string,
  incomingTerms: GlossaryTerm[],
  incomingSpeakers: GlossarySpeaker[] = []
): ShowGlossary {
  const existing = loadShowGlossary(showId) ?? {
    v: 1 as const,
    terms: [],
    speakers: [],
    episodes: [],
  };
  const alreadyRecorded = existing.episodes.includes(episodeId);

  const termMap = new Map<string, GlossaryTerm>();
  for (const t of existing.terms) {
    termMap.set(t.src.toLowerCase(), { ...t });
  }
  for (const t of incomingTerms) {
    const key = t.src.trim().toLowerCase();
    if (!key) continue;
    const prev = termMap.get(key);
    if (prev) {
      termMap.set(key, {
        ...prev,
        zh: prev.user ? prev.zh : t.zh || prev.zh,
        variants: Array.from(new Set([...(prev.variants ?? []), ...(t.variants ?? [])])),
        user: prev.user || t.user,
        n: (prev.n ?? 1) + (alreadyRecorded ? 0 : 1),
      });
    } else {
      termMap.set(key, { ...t, src: t.src.trim(), n: 1 });
    }
  }

  const speakerMap = new Map<string, GlossarySpeaker>();
  for (const s of existing.speakers) {
    speakerMap.set(s.name.toLowerCase(), { ...s });
  }
  for (const s of incomingSpeakers) {
    const key = s.name.trim().toLowerCase();
    if (!key) continue;
    const prev = speakerMap.get(key);
    if (prev) {
      speakerMap.set(key, {
        ...prev,
        zh: s.zh || prev.zh,
        n: (prev.n ?? 1) + (alreadyRecorded ? 0 : 1),
      });
    } else {
      speakerMap.set(key, { ...s, name: s.name.trim(), n: 1 });
    }
  }

  const mergedTerms = Array.from(termMap.values())
    .sort((a, b) => Number(Boolean(b.user)) - Number(Boolean(a.user)) || (b.n ?? 1) - (a.n ?? 1))
    .slice(0, TERM_CAP);

  const mergedSpeakers = Array.from(speakerMap.values())
    .sort((a, b) => (b.n ?? 1) - (a.n ?? 1))
    .slice(0, SPEAKER_CAP);

  const episodes = alreadyRecorded
    ? existing.episodes
    : [...existing.episodes, episodeId].slice(-EPISODE_CAP);

  const next: ShowGlossary = {
    v: 1,
    terms: mergedTerms,
    speakers: mergedSpeakers,
    episodes,
  };
  setBlob(`show:${showId}`, "show-ctx", next);
  return next;
}

export function formatGlossaryPromptLines(
  showGlossary?: ShowGlossary | null,
  episodeGlossary?: EpisodeGlossary | null,
  aboutText = ""
): string {
  const seen = new Set<string>();
  const lines: string[] = [];

  const pushTerm = (src: string, zh?: string) => {
    const key = src.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    lines.push(zh?.trim() ? `${src.trim()} -> ${zh.trim()}` : `${src.trim()}（保留原文）`);
  };

  for (const t of episodeGlossary?.terms ?? []) pushTerm(t.src, t.zh);
  for (const t of showGlossary?.terms ?? []) pushTerm(t.src, t.zh);
  for (const hw of matchAiLexiconHotwords(aboutText).slice(0, 20)) {
    pushTerm(hw);
  }
  return lines.slice(0, 40).join("\n");
}

import { getBlob, setBlob } from "./db";

export interface TmEntry {
  t: string;
  q?: "fast" | "refined";
  v?: string;
  u?: number;
}

export type EpisodeTmMap = Record<string, TmEntry>;

export function normalizeSourceText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, "");
}

export function hashSourceText(text: string): string {
  const normalized = normalizeSourceText(text);
  let hash = BigInt("0xcbf29ce484222325");
  const prime = BigInt("0x100000001b3");
  const mask = BigInt("0xffffffffffffffff");
  for (let i = 0; i < normalized.length; i++) {
    hash ^= BigInt(normalized.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function loadEpisodeTranslationMemory(
  episodeId: string,
  targetLangKey: string
): EpisodeTmMap {
  return getBlob<EpisodeTmMap>(`tm:${episodeId}`, targetLangKey) ?? {};
}

export function saveEpisodeTranslationMemory(
  episodeId: string,
  targetLangKey: string,
  tm: EpisodeTmMap
): void {
  setBlob(`tm:${episodeId}`, targetLangKey, tm);
}

export function lookupTranslationMemory(
  tm: EpisodeTmMap,
  sourceText: string
): TmEntry | null {
  const key = hashSourceText(sourceText);
  return tm[key] ?? null;
}

export function recordTranslationMemory(
  episodeId: string,
  targetLangKey: string,
  entries: Array<{ orig: string; zh: string; quality?: "fast" | "refined"; version?: string }>
): EpisodeTmMap {
  const tm = loadEpisodeTranslationMemory(episodeId, targetLangKey);
  const now = Date.now();
  let changed = false;

  for (const item of entries) {
    const zh = item.zh.trim();
    if (!zh) continue;
    const key = hashSourceText(item.orig);
    const existing = tm[key];
    // Never downgrade refined entry back to fast
    if (existing?.q === "refined" && item.quality === "fast") continue;
    tm[key] = {
      t: zh,
      q: item.quality ?? existing?.q ?? "fast",
      v: item.version ?? existing?.v,
      u: now,
    };
    changed = true;
  }

  if (changed) {
    saveEpisodeTranslationMemory(episodeId, targetLangKey, tm);
  }
  return tm;
}

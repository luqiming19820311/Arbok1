// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  buildChapterTimelineSpans,
  parseChaptersFromNotes,
} from "@/lib/arbok/chapters";
import { resolveShowDisplayName } from "@/lib/arbok/zh-helpers";
import {
  QWEN3_ALIGNER_SPEC,
  attachWordTimingsAndConfidence,
} from "./aligner";
import {
  PIECE_MARK,
  buildSentenceGroups,
  formatCharBudgets,
  splitPieces,
} from "./cue-split";
import { closeDbForTests } from "./db";
import {
  AI_LEXICON_TERMS,
  buildAsrHotwords,
  buildWhisperPromptWithHotwords,
  loadShowGlossary,
  mergeIntoShowGlossary,
} from "./glossary";
import {
  acceptCorrection,
  applyDeterministicLexiconCorrections,
  rebindWordTimings,
} from "./proofread";
import {
  checkRefineCandidate,
  groupSegmentsIntoScenes,
  orderScenesFromPlayhead,
} from "./refine";
import { needsSentencing, smartResegmentTranscript } from "./sentencing";
import {
  buildPlayheadPriorityChunks,
  computeBatchPlayheadCost,
} from "./translate-queue";
import {
  loadEpisodeTranslationMemory,
  lookupTranslationMemory,
  recordTranslationMemory,
} from "./translation-memory";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-feat09-"));
  process.env.ARBOK_DB_PATH = path.join(tmpDir, "arbok.db");
  closeDbForTests();
});

afterEach(() => {
  closeDbForTests();
  delete process.env.ARBOK_DB_PATH;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("built-in 257-term AI lexicon powers ASR hotwords, show glossary, and deterministic proper-noun correction", () => {
  expect(AI_LEXICON_TERMS.length).toBe(257);

  mergeIntoShowGlossary("show-ai", "ep-1", [
    { src: "Subcast", zh: "Subcast", user: true },
    { src: "Andrej Karpathy" },
  ]);
  const showGlossary = loadShowGlossary("show-ai");
  expect(showGlossary?.terms.some((t) => t.src === "Subcast")).toBe(true);

  const hotwords = buildAsrHotwords({
    about: "Building AI agents with Claude Code and DeepSeek",
    showGlossary,
  });
  expect(hotwords[0]).toBe("Subcast");
  expect(hotwords).toContain("Claude Code");
  expect(hotwords).toContain("DeepSeek");
  expect(hotwords.length).toBeLessThanOrEqual(60);

  const whisperPrompt = buildWhisperPromptWithHotwords("AI Agents Episode", hotwords);
  expect(whisperPrompt.length).toBeLessThanOrEqual(160);
  expect(whisperPrompt).toContain("AI Agents Episode");

  const corrections = applyDeterministicLexiconCorrections([
    {
      id: 1,
      start: 0,
      end: 5,
      orig: "Today we used cloud code to build an agent",
      words: [
        { s: 0, e: 1, w: "Today" },
        { s: 1, e: 1.5, w: "we" },
        { s: 1.5, e: 2, w: "used" },
        { s: 2, e: 2.5, w: "cloud" },
        { s: 2.5, e: 3, w: "code" },
        { s: 3, e: 3.5, w: "to" },
        { s: 3.5, e: 4, w: "build" },
        { s: 4, e: 4.5, w: "an" },
        { s: 4.5, e: 5, w: "agent" },
      ],
    },
  ]);
  expect(corrections.length).toBe(1);
  expect(corrections[0].orig).toContain("Claude Code");
  expect(corrections[0].words?.length).toBe(9);

  // LCS gatekeeper rejects punctuation/case-only changes and wild rewrites
  expect(acceptCorrection("hello world", "Hello, world!")).toBe(false);
  expect(acceptCorrection("hello world", "completely different unrelated sentence")).toBe(false);
  expect(acceptCorrection("using cloud code today", "using Claude Code today")).toBe(true);

  const rebound = rebindWordTimings(
    "using cloud code",
    "using Claude Code",
    [
      { s: 0, e: 1, w: "using" },
      { s: 1, e: 2, w: "cloud" },
      { s: 2, e: 3, w: "code" },
    ]
  );
  expect(rebound?.map((w) => w.w)).toEqual(["using", "Claude", "Code"]);
});

test("smart sentencing, full-sentence grouping with fast-speech budget, and glue-safe splitting", () => {
  const unpunctuated = [
    { id: 1, start: 0, end: 1.2, orig: "this is a long run on" },
    { id: 2, start: 1.25, end: 2.4, orig: "sentence without punctuation and" },
    { id: 3, start: 2.45, end: 3.6, orig: "it keeps going on and on" },
    { id: 4, start: 5.0, end: 6.2, orig: "then after a pause we start" },
    { id: 5, start: 6.25, end: 7.4, orig: "another new thought right here" },
  ];
  expect(needsSentencing(unpunctuated)).toBe(true);
  const reseg = smartResegmentTranscript(unpunctuated);
  expect(reseg.length).toBeGreaterThanOrEqual(2);

  // Full-sentence translation grouping with ‖ delimiter & fast-speech budget
  const fastSegs = [
    { id: 10, start: 0, end: 1.1, orig: "When you build an autonomous coding agent that runs locally" },
    { id: 11, start: 1.2, end: 2.2, orig: "you really want fast feedback loops and clean context." },
  ];
  const groups = buildSentenceGroups(fastSegs, [0, 1]);
  expect(groups.length).toBe(1);
  expect(groups[0].joinedSource).toContain(PIECE_MARK);
  expect(groups[0].maxCharsBudget).toBeDefined();
  expect(formatCharBudgets(groups)).toContain("MAX_CHARS: 10:");

  const splitExact = splitPieces("当你构建本地自主编程智能体 ‖ 你需要极速反馈与清晰上下文", fastSegs.map((s) => s.orig));
  expect(splitExact).toEqual([
    "当你构建本地自主编程智能体",
    "你需要极速反馈与清晰上下文",
  ]);

  // Fallback proportional split & sticky-particle glue fix
  const splitFallback = splitPieces(
    "当你构建本地自主编程智能体，你需要极速反馈与清晰上下文",
    fastSegs.map((s) => s.orig)
  );
  expect(splitFallback.length).toBe(2);
  expect(splitFallback[0].length).toBeGreaterThan(0);
  expect(splitFallback[1].length).toBeGreaterThan(0);
});

test("episode translation memory survives re-segmentation and never downgrades refined lines", () => {
  recordTranslationMemory("ep-tm", "auto-zh", [
    { orig: "Hello, World!", zh: "你好，世界（精修版）", quality: "refined" },
  ]);
  // Attempt to overwrite with fast tier should be ignored
  recordTranslationMemory("ep-tm", "auto-zh", [
    { orig: "hello world", zh: "你好世界（初稿）", quality: "fast" },
  ]);

  const tm = loadEpisodeTranslationMemory("ep-tm", "auto-zh");
  const hit = lookupTranslationMemory(tm, "  Hello, world! ");
  expect(hit?.t).toBe("你好，世界（精修版）");
  expect(hit?.q).toBe("refined");
});

test("playhead-priority queue puts upcoming playhead batch first and penalizes behind-playhead 2x", () => {
  expect(computeBatchPlayheadCost(100, 120, 110)).toBe(0);
  expect(computeBatchPlayheadCost(130, 150, 110)).toBe(20);
  expect(computeBatchPlayheadCost(80, 100, 110)).toBe(20); // 10s behind * 2 = 20

  const segs = Array.from({ length: 36 }, (_, i) => ({
    id: i + 1,
    start: i * 10,
    end: i * 10 + 9,
    orig: `Line ${i + 1}.`,
  }));
  const chunks = buildPlayheadPriorityChunks(
    segs,
    segs.map((_, i) => i),
    12,
    205
  );
  // First chunk should contain playhead (around index 20, t=200..210)
  expect(chunks[0]).toContain(20);
});

test("listen-while-polishing scene grouping, playhead order, candidate gatekeeper, aligner spec, chapters, and show names", () => {
  const segs = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1,
    start: i * 20,
    end: i * 20 + 18,
    orig: `Orig line ${i + 1}`,
    zh: `中文译文 ${i + 1}`,
  }));
  const scenes = groupSegmentsIntoScenes(segs);
  expect(scenes.length).toBeGreaterThanOrEqual(2);
  const ordered = orderScenesFromPlayhead(scenes, 350);
  expect(ordered[0].endSec).toBeGreaterThanOrEqual(350);

  expect(checkRefineCandidate("模型性能提升了 1000 倍", "模型性能提升了一千倍")).toBe(false); // dropped digit 1000
  expect(checkRefineCandidate("模型性能提升了 1000 倍", "模型推理性能足足提升了 1000 倍")).toBe(true);

  expect(QWEN3_ALIGNER_SPEC.filename).toBe("qwen3-forced-aligner-0.6b-q4_k.gguf");
  const aligned = attachWordTimingsAndConfidence([
    { start: 0, end: 2, orig: "Hello AI world" },
  ]);
  expect(aligned[0].words?.length).toBe(3);
  expect(aligned[0].words?.[0].score).toBeGreaterThan(0.5);

  const parsedChapters = parseChaptersFromNotes(
    "0:00 Intro\n3:52 Fine-Tuning 1000x Cheaper\n8:14 Why It Matters",
    900
  );
  expect(parsedChapters.length).toBe(3);
  const spans = buildChapterTimelineSpans(parsedChapters, 900);
  expect(spans.length).toBe(3);

  expect(
    resolveShowDisplayName("Lenny's Podcast", { keepOriginal: true })
  ).toBe("Lenny's Podcast");
  expect(
    resolveShowDisplayName("Lenny's Podcast", { keepOriginal: false })
  ).toBe("Lenny 的产品播客");
  expect(
    resolveShowDisplayName("Lenny's Podcast", {
      keepOriginal: false,
      userRenamed: true,
    })
  ).toBe("Lenny's Podcast");
});

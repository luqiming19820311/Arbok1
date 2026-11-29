// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  deleteLocalAsrModel,
  downloadDirectAudioFile,
  downloadLocalAsrModel,
  getCloudAsrChunkPlan,
  parseQwen3AsrOutput,
  parseSrtOrVtt,
  parseWhisperJson,
  resolveCloudAsrTranscriptionUrl,
  runLocalQwen3AsrJob,
  runLocalWhisperJob,
  splitQwen3TextToTimedSegments,
  startAsrJob,
  transcribeChunkWithCloudApi,
  transcribeChunksWithCheckpoint,
  validateAsrReadiness,
} from "./asr";
import { refreshSubscriptions } from "./adapters";
import {
  DEFAULT_APP_SETTINGS,
  migrateLegacyCloudAsrSettings,
} from "@/lib/arbok/providers";
import { parseRssFeed } from "./adapters/podcast";
import {
  closeDbForTests,
  getAsrJob,
  getEpisodeById,
  listEpisodes,
  upsertEpisodeByExternalId,
  upsertSubscription,
} from "./db";
import { listLocalAsrModels, resolveBinary } from "./env";
import { resetMemoryKeychain } from "./keychain";

let tmpDir = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-asr-test-"));
  process.env.ARBOK_DB_PATH = path.join(tmpDir, "arbok.db");
  process.env.ARBOK_CACHE_DIR = path.join(tmpDir, "cache");
  process.env.ARBOK_MODELS_DIR = path.join(tmpDir, "models");
  process.env.ARBOK_KEYCHAIN_MODE = "memory";
  closeDbForTests();
  resetMemoryKeychain();
});

afterEach(() => {
  closeDbForTests();
  delete process.env.ARBOK_DB_PATH;
  delete process.env.ARBOK_CACHE_DIR;
  delete process.env.ARBOK_MODELS_DIR;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("parses SRT/VTT and whisper.cpp JSON formats with accurate timestamps", () => {
  const srt = `1
00:00:01,500 --> 00:00:04,250
Hello world

2
00:01:02,000 --> 00:01:05,500
Second line`;

  const parsedSrt = parseSrtOrVtt(srt);
  expect(parsedSrt).toEqual([
    { start: 1.5, end: 4.25, orig: "Hello world" },
    { start: 62, end: 65.5, orig: "Second line" },
  ]);

  const whisperJson = JSON.stringify({
    transcription: [
      { offsets: { from: 0, to: 1000 }, text: "♪ 音乐 ♪" },
      { offsets: { from: 1000, to: 1200 }, text: "[音乐]" },
      { offsets: { from: 1200, to: 4800 }, text: " 本地离线识别成功 " },
    ],
  });
  expect(parseWhisperJson(whisperJson)).toEqual([
    { start: 1.2, end: 4.8, orig: "本地离线识别成功" },
  ]);
});

test("cloud ASR checkpoints completed chunks, offsets timestamps, and resumes failed chunk without re-uploading completed ones", async () => {
  const chunk0 = path.join(tmpDir, "chunk_000.mp3");
  const chunk1 = path.join(tmpDir, "chunk_001.mp3");
  fs.writeFileSync(chunk0, Buffer.from("fake-mp3-0"));
  fs.writeFileSync(chunk1, Buffer.from("fake-mp3-1"));

  let callCount = 0;
  let shouldFailChunk1 = true;

  const mockFetch = (async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response(
        JSON.stringify({
          segments: [{ start: 1.5, end: 6.0, text: "第一段开头内容" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (shouldFailChunk1) {
      return new Response("upstream timeout", { status: 503 });
    }
    return new Response(
      JSON.stringify({
        segments: [{ start: 2.0, end: 8.5, text: "第二段续传内容" }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  await expect(
    transcribeChunksWithCheckpoint("ep-bili-2", [chunk0, chunk1], {
      chunkDurationSec: 600,
      provider: "siliconflow",
      apiKey: "sf-test",
      fetchImpl: mockFetch,
    })
  ).rejects.toThrow(/503/);

  const failedJob = getAsrJob("ep-bili-2");
  expect(failedJob?.status).toBe("failed");
  expect(failedJob?.completedChunks).toBe(1);
  expect(callCount).toBe(2);

  shouldFailChunk1 = false;
  const segments = await transcribeChunksWithCheckpoint(
    "ep-bili-2",
    [chunk0, chunk1],
    {
      chunkDurationSec: 600,
      provider: "siliconflow",
      apiKey: "sf-test",
      fetchImpl: mockFetch,
    }
  );

  expect(callCount).toBe(3);
  expect(segments).toHaveLength(2);
  expect(segments[0].start).toBe(1.5);
  expect(segments[1].start).toBe(602);
  expect(segments[1].orig).toBe("第二段续传内容");
  expect(getEpisodeById("ep-bili-2")?.transcript).toHaveLength(2);
});

test("local ASR runs in isolated subprocess and main app survives subprocess SIGKILL crash", async () => {
  const fakeAudio = path.join(tmpDir, "offline.wav");
  fs.writeFileSync(fakeAudio, Buffer.from("RIFF"));

  const okScript = `
    console.error("whisper_print_progress_callback: progress = 50%");
    console.log(JSON.stringify({
      transcription: [
        { offsets: { from: 0, to: 3500 }, text: "离线 Metal 模型识别第一句" },
        { offsets: { from: 3500, to: 8000 }, text: "音频全程未离开本机" }
      ]
    }));
  `;

  const saved = await runLocalWhisperJob("ep-bili-2", fakeAudio, {
    binaryOverride: process.execPath,
    binaryArgsOverride: ["-e", okScript],
  });
  expect(saved).toHaveLength(2);
  expect(saved[0].orig).toBe("离线 Metal 模型识别第一句");
  expect(getAsrJob("ep-bili-2")?.status).toBe("completed");

  const crashScript = `process.kill(process.pid, "SIGKILL");`;
  await expect(
    runLocalWhisperJob("ep-bili-2", fakeAudio, {
      binaryOverride: process.execPath,
      binaryArgsOverride: ["-e", crashScript],
    })
  ).rejects.toThrow(/SIGKILL/);

  const crashedJob = getAsrJob("ep-bili-2");
  expect(crashedJob?.status).toBe("failed");
  expect(crashedJob?.error).toContain("SIGKILL");
});

test("local ASR model manager downloads atomically, lists installed state, and deletes cleanly", async () => {
  const mockFetch = (async () =>
    new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
      status: 200,
    })) as typeof fetch;

  const dl = await downloadLocalAsrModel("whisper-tiny", mockFetch);
  expect(dl.bytes).toBe(8);
  expect(fs.existsSync(dl.localPath)).toBe(true);

  const afterDownload = listLocalAsrModels().find((m) => m.id === "whisper-tiny");
  expect(afterDownload?.installed).toBe(true);

  expect(deleteLocalAsrModel("whisper-tiny")).toBe(true);
  const afterDelete = listLocalAsrModels().find((m) => m.id === "whisper-tiny");
  expect(afterDelete?.installed).toBe(false);
});

test("podcast RSS transcript picker prefers timestamped VTT over untimestamped TXT and direct HTTP audio download succeeds", async () => {
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0">
    <channel>
      <title>Acquired Test</title>
      <item>
        <title>The Home Depot</title>
        <guid>ep-hd-1</guid>
        <link>https://www.acquired.fm/episodes/the-home-depot</link>
        <enclosure url="https://cdn.example.com/audio/home-depot.mp3" type="audio/mpeg" />
        <podcast:transcript url="https://cdn.example.com/hd.txt" type="text/plain" />
        <podcast:transcript url="https://cdn.example.com/hd.vtt" type="text/vtt" rel="captions" />
      </item>
    </channel>
  </rss>`;

  const vttBody = `WEBVTT

00:00:01.000 --> 00:00:04.500
Welcome to Acquired!

00:00:04.500 --> 00:00:09.000
Today we are covering The Home Depot.`;

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/feed.xml")) {
      return new Response(rssXml, { status: 200 });
    }
    if (url.endsWith("/hd.vtt")) {
      return new Response(vttBody, { status: 200, headers: { "Content-Type": "text/vtt" } });
    }
    if (url.endsWith("/home-depot.mp3")) {
      return new Response(new Uint8Array(2048).fill(7), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg", "Content-Length": "2048" },
      });
    }
    return new Response("Untimestamped raw text", { status: 200 });
  }) as typeof fetch;

  const parsed = await parseRssFeed("https://cdn.example.com/feed.xml", {
    fetchImpl: mockFetch,
  });
  expect(parsed.episodes).toHaveLength(1);
  expect(parsed.episodes[0].hasOfficialSub).toBe(true);
  expect(parsed.episodes[0].transcript).toHaveLength(2);
  expect(parsed.episodes[0].transcript[0].orig).toBe("Welcome to Acquired!");

  const cacheDir = path.join(tmpDir, "direct-audio");
  fs.mkdirSync(cacheDir, { recursive: true });
  const audioFile = await downloadDirectAudioFile(
    "https://cdn.example.com/audio/home-depot.mp3",
    cacheDir,
    new AbortController().signal,
    () => {},
    mockFetch
  );
  expect(audioFile.endsWith("source.mp3")).toBe(true);
  expect(fs.statSync(audioFile).size).toBe(2048);

  // Verify Bilibili CDN download attaches Referer header to prevent 403
  let seenBiliReferer = "";
  const biliDir = path.join(tmpDir, "bili-audio");
  fs.mkdirSync(biliDir, { recursive: true });
  await downloadDirectAudioFile(
    "https://upos-sz-estgcos.bilivideo.com/upgcxcode/demo.m4s",
    biliDir,
    new AbortController().signal,
    () => {},
    (async (_url: string | URL | Request, init?: RequestInit) => {
      seenBiliReferer = new Headers(init?.headers).get("referer") ?? "";
      return new Response(new Uint8Array(2048).fill(3), {
        status: 200,
        headers: { "Content-Type": "audio/mp4" },
      });
    }) as typeof fetch
  );
  expect(seenBiliReferer).toBe("https://www.bilibili.com/");
});

test("Qwen3-ASR local engine parses llama-mtmd-cli output, splits timed segments, and runs locally without whisper fallback", async () => {
  const cleaned = parseQwen3AsrOutput(
    "language Chinese<asr_text>你好，这是本地语音转写测试。欢迎收听今天的科技播客！"
  );
  expect(cleaned).toBe("你好，这是本地语音转写测试。欢迎收听今天的科技播客！");

  const timed = splitQwen3TextToTimedSegments(cleaned, 25, 20);
  expect(timed.length).toBe(2);
  expect(timed[0].start).toBe(25);
  expect(timed[1].end).toBe(45);

  const modelPath = path.join(tmpDir, "models", "Qwen3-ASR-0.6B-Q8_0.gguf");
  const mmprojPath = path.join(tmpDir, "models", "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf");
  fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  fs.writeFileSync(modelPath, Buffer.from("GGUF-MODEL"));
  fs.writeFileSync(mmprojPath, Buffer.from("GGUF-MMPROJ"));

  const fakeWav = path.join(tmpDir, "chunk.wav");
  const dataBytes = 32000 * 2;
  const wavHeader = Buffer.alloc(44);
  wavHeader.write("RIFF", 0);
  wavHeader.writeUInt32LE(36 + dataBytes, 4);
  wavHeader.write("WAVE", 8);
  wavHeader.write("fmt ", 12);
  wavHeader.writeUInt32LE(16, 16);
  wavHeader.writeUInt16LE(1, 20);
  wavHeader.writeUInt16LE(1, 22);
  wavHeader.writeUInt32LE(16000, 24);
  wavHeader.writeUInt32LE(32000, 28);
  wavHeader.writeUInt16LE(2, 32);
  wavHeader.writeUInt16LE(16, 34);
  wavHeader.write("data", 36);
  wavHeader.writeUInt32LE(dataBytes, 40);
  fs.writeFileSync(fakeWav, Buffer.concat([wavHeader, Buffer.alloc(dataBytes)]));

  const fakeMtmd = path.join(tmpDir, "fake-llama-mtmd-cli.mjs");
  fs.writeFileSync(
    fakeMtmd,
    `#!${process.execPath}\nconsole.log("language Chinese<asr_text>这是第一句足够长的本地离线语音识别测试结果。这是第二句同样带有中文标点的字幕验证。");\n`,
    { mode: 0o755 }
  );

  const saved = await runLocalQwen3AsrJob("ep-bili-2", fakeWav, {
    modelPath,
    mmprojPath,
    binaryOverride: fakeMtmd,
    ignoreCheckpoint: true,
  });

  expect(saved.length).toBeGreaterThanOrEqual(2);
  expect(saved[0].orig).toContain("这是第一句足够长的本地离线语音识别测试结果");
  const job = getAsrJob("ep-bili-2");
  expect(job?.status).toBe("completed");
  expect(job?.message).toContain("Qwen3-ASR 0.6B");
});

test("cloud ASR endpoint resolution, protocol handling (DeepSeek/Doubao/OpenAI/Zhipu/StepFun), and legacy settings migration", async () => {
  expect(resolveCloudAsrTranscriptionUrl("https://api.deepseek.com", "deepseek-asr")).toBe(
    "https://api.deepseek.com/v1/tools/asr"
  );
  expect(resolveCloudAsrTranscriptionUrl("https://openspeech.bytedance.com/api/v3", "doubao")).toBe(
    "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash"
  );
  expect(
    resolveCloudAsrTranscriptionUrl(
      "https://openspeech.bytedance.com/api/v3",
      "doubao",
      "volc.seedasr.auc"
    )
  ).toBe("https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit");
  expect(resolveCloudAsrTranscriptionUrl("https://api.siliconflow.cn/v1", "siliconflow")).toBe(
    "https://api.siliconflow.cn/v1/audio/transcriptions"
  );
  expect(resolveCloudAsrTranscriptionUrl("https://open.bigmodel.cn/api/paas/v4", "zhipu-asr")).toBe(
    "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions"
  );
  expect(resolveCloudAsrTranscriptionUrl("https://api.stepfun.com/v1", "stepfun-asr", "stepaudio-2.5-asr")).toBe(
    "https://api.stepfun.com/v1/audio/asr/sse"
  );
  expect(resolveCloudAsrTranscriptionUrl("http://127.0.0.1:8765/v1", "local-asr-service")).toBe(
    "http://127.0.0.1:8765/v1/audio/transcriptions"
  );

  expect(getCloudAsrChunkPlan("deepseek-asr")).toMatchObject({
    format: "wav",
    chunkDurationSec: 90,
    forceTranscode: true,
  });
  expect(getCloudAsrChunkPlan("zhipu-asr")).toMatchObject({
    chunkDurationSec: 28,
    forceTranscode: true,
  });

  const wavChunk = path.join(tmpDir, "clip.wav");
  fs.writeFileSync(wavChunk, Buffer.from("RIFFfakewavdata"));

  // 1. DeepSeek native /v1/tools/asr sends multipart file only and splits text across duration_ms
  let dsUrl = "";
  let dsHasModelField = false;
  const dsSegs = await transcribeChunkWithCloudApi(wavChunk, {
    provider: "deepseek-asr",
    baseUrl: "https://api.deepseek.com",
    apiKey: "sk-ds-test",
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      dsUrl = String(input);
      const fd = init?.body as FormData;
      dsHasModelField = fd.has("model");
      return new Response(
        JSON.stringify({
          request_id: "req-1",
          text: "这是第一句足够长的深度求索语音转写测试内容。这是第二句同样带有中文标点的字幕验证结果！",
          duration_ms: 12000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch,
  });
  expect(dsUrl).toBe("https://api.deepseek.com/v1/tools/asr");
  expect(dsHasModelField).toBe(false);
  expect(dsSegs.length).toBeGreaterThanOrEqual(2);
  expect(dsSegs[dsSegs.length - 1].end).toBe(12);

  // 2. Doubao V3 Flash ASR sends JSON + base64 audio with X-Api-Key (no Bearer) and parses ms utterances
  let dbHeaders: Headers | null = null;
  const dbSegs = await transcribeChunkWithCloudApi(wavChunk, {
    provider: "doubao",
    baseUrl: "https://openspeech.bytedance.com/api/v3",
    apiKey: "volc-key-123",
    fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
      dbHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({
          result: {
            utterances: [
              { start_time: 500, end_time: 3200, text: "豆包极速版转写成功" },
            ],
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-api-status-code": "20000000",
          },
        }
      );
    }) as typeof fetch,
  });
  expect(dbHeaders!.get("X-Api-Key")).toBe("volc-key-123");
  expect(dbHeaders!.get("Authorization")).toBeNull();
  expect(dbHeaders!.get("X-Api-Resource-Id")).toBe("volc.bigasr.auc_turbo");
  expect(dbSegs).toEqual([{ start: 0.5, end: 3.2, orig: "豆包极速版转写成功" }]);

  // 2b. Doubao ASR auto-fallback: 45000030 on volc.bigasr.auc_turbo falls back to volc.seedasr.auc submit+query
  const seenDoubaoSteps: Array<{ url: string; resourceId: string }> = [];
  let queryCalls = 0;
  const dbFallbackSegs = await transcribeChunkWithCloudApi(wavChunk, {
    provider: "doubao",
    baseUrl: "https://openspeech.bytedance.com/api/v3",
    model: "bigmodel",
    apiKey: "ce74-volc-seedasr-key",
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const u = String(input);
      const h = new Headers(init?.headers);
      const rid = h.get("X-Api-Resource-Id") ?? "";
      seenDoubaoSteps.push({ url: u, resourceId: rid });
      if (u.endsWith("/recognize/flash")) {
        return new Response(
          JSON.stringify({
            message: "[resource_id=volc.bigasr.auc_turbo] requested resource not granted",
          }),
          {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "x-api-status-code": "45000030",
              "x-api-message":
                "[resource_id=volc.bigasr.auc_turbo] requested resource not granted",
            },
          }
        );
      }
      if (u.endsWith("/submit")) {
        return new Response("{}", {
          status: 200,
          headers: {
            "x-api-status-code": "20000000",
            "x-tt-logid": "log-seedasr-001",
          },
        });
      }
      if (u.endsWith("/query")) {
        queryCalls += 1;
        if (queryCalls === 1) {
          return new Response("{}", {
            status: 200,
            headers: { "x-api-status-code": "20000001" },
          });
        }
        return new Response(
          JSON.stringify({
            result: {
              utterances: [
                { start_time: 1000, end_time: 4500, text: "豆包 2.0 异步回退识别成功" },
              ],
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "x-api-status-code": "20000000",
            },
          }
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch,
  });
  expect(seenDoubaoSteps.map((s) => s.resourceId)).toEqual([
    "volc.bigasr.auc_turbo",
    "volc.seedasr.auc",
    "volc.seedasr.auc",
    "volc.seedasr.auc",
  ]);
  expect(dbFallbackSegs).toEqual([
    { start: 1, end: 4.5, orig: "豆包 2.0 异步回退识别成功" },
  ]);

  // 3. OpenAI gpt-4o-mini-transcribe uses response_format=json instead of verbose_json
  let seenOpenAiFormat = "";
  await transcribeChunkWithCloudApi(wavChunk, {
    provider: "openai",
    model: "gpt-4o-mini-transcribe",
    apiKey: "sk-oa",
    fetchImpl: (async (_input: string | URL | Request, init?: RequestInit) => {
      const fd = init?.body as FormData;
      seenOpenAiFormat = String(fd.get("response_format"));
      return new Response(JSON.stringify({ text: "OpenAI transcribe works." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  expect(seenOpenAiFormat).toBe("json");

  // 4. Network error includes readable endpoint context instead of bare "fetch failed"
  await expect(
    transcribeChunkWithCloudApi(wavChunk, {
      provider: "deepseek-asr",
      apiKey: "sk-ds",
      fetchImpl: (async () => {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: { code: "ECONNRESET", message: "socket hang up" },
        });
      }) as typeof fetch,
    })
  ).rejects.toThrow(/ECONNRESET.*https:\/\/api\.deepseek\.com\/v1\/tools\/asr/);

  const migratedSf = migrateLegacyCloudAsrSettings({
    cloudAsrProvider: "siliconflow",
    cloudAsrBaseUrl: "https://api.siliconflow.cn/v1/audio/transcriptions",
    cloudAsrModel: "FunAudioLLM/SenseVoiceSmall",
  });
  expect(migratedSf.cloudAsrBaseUrl).toBe("https://api.siliconflow.cn/v1");
  expect(migratedSf.cloudAsrModel).toBe("Qwen/Qwen3-ASR-1.7B");

  const migratedDs = migrateLegacyCloudAsrSettings({
    cloudAsrProvider: "deepseek-asr",
    cloudAsrBaseUrl: "https://api.deepseek.com/v1/audio/transcriptions",
    cloudAsrModel: "whisper-1",
  });
  expect(migratedDs.cloudAsrBaseUrl).toBe("https://api.deepseek.com");
  expect(migratedDs.cloudAsrModel).toBe("asr");
});

test("channel refresh paginates Bilibili medialist and updates existing subscribed video metadata", async () => {
  upsertSubscription({
    id: "sub-bili-946974",
    name: "影视飓风",
    platform: "bilibili",
    sourceUrl: "https://space.bilibili.com/946974",
    externalId: "946974",
    gradient: "linear-gradient(135deg, #9d174d, #4c1d95)",
    shortLabel: "影视飓",
  });

  // Pre-seed an existing subscribed video with outdated title & missing subId
  upsertEpisodeByExternalId({
    id: "ep-bili-BV1OLD0001",
    subId: null,
    externalId: "BV1OLD0001",
    platform: "bilibili",
    channel: "影视飓风",
    title: "旧标题待更新",
    date: "3 天前",
    durationSec: 600,
    positionSec: 0,
    mediaType: "video",
    language: "zh",
    hasOfficialSub: false,
    isBilingual: false,
    hasAiGuide: false,
    isOffline: false,
    gradient: "linear-gradient(135deg, #9d174d, #4c1d95)",
    coverLabel: "影视飓风",
    pageUrl: "https://www.bilibili.com/video/BV1OLD0001",
    transcript: [],
    guide: null,
    chat: [],
  });

  const mockFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes("medialist/resource/list") && !u.includes("oid=")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            has_more: true,
            media_list: [
              {
                id: 1001,
                bv_id: "BV1NEW0002",
                title: "最新一期更新视频",
                intro: "新简介",
                cover: "https://i0.hdslb.com/new.jpg",
                duration: 1235,
                pubtime: Math.floor(Date.now() / 1000) - 3600,
                upper: { name: "影视飓风", face: "https://i0.hdslb.com/avatar.jpg" },
              },
              {
                id: 1000,
                bv_id: "BV1OLD0001",
                title: "已更新的完整视频标题",
                intro: "补充了详细简介",
                cover: "https://i0.hdslb.com/old.jpg",
                duration: 900,
                pubtime: Math.floor(Date.now() / 1000) - 86400,
                upper: { name: "影视飓风", face: "https://i0.hdslb.com/avatar.jpg" },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.includes("medialist/resource/list") && u.includes("oid=1000")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            has_more: false,
            media_list: [
              {
                id: 999,
                bv_id: "BV1PAGE2003",
                title: "第二页历史订阅视频",
                intro: "分页拉取",
                cover: "https://i0.hdslb.com/p2.jpg",
                duration: 720,
                pubtime: Math.floor(Date.now() / 1000) - 172800,
                upper: { name: "影视飓风", face: "https://i0.hdslb.com/avatar.jpg" },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (u.includes("web-interface/card")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: { card: { name: "影视飓风", sign: "无限进步！最新签名" } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ code: -404 }), { status: 404 });
  }) as typeof fetch;

  const res = await refreshSubscriptions("sub-bili-946974", mockFetch);
  expect(res.refreshedSources).toBe(1);
  expect(res.newEpisodes).toBe(2);
  expect(res.updatedEpisodes).toBe(1);

  const updated = getEpisodeById("ep-bili-BV1OLD0001");
  expect(updated?.title).toBe("已更新的完整视频标题");
  expect(updated?.subId).toBe("sub-bili-946974");
  expect(updated?.description).toBe("补充了详细简介");
  expect(listEpisodes().some((e) => e.externalId === "BV1PAGE2003")).toBe(true);
});

test("resolveBinary prioritizes bundled binaries over system paths and honors clean-machine isolation", () => {
  const fakeBundledDir = path.join(tmpDir, "bundled-bin");
  fs.mkdirSync(fakeBundledDir, { recursive: true });
  const fakeWhisper = path.join(fakeBundledDir, "whisper-cli");
  const fakeFfmpeg = path.join(fakeBundledDir, "ffmpeg");
  fs.writeFileSync(fakeWhisper, "#!/bin/sh\necho ok\n");
  fs.writeFileSync(fakeFfmpeg, "#!/bin/sh\necho ok\n");
  fs.chmodSync(fakeWhisper, 0o755);
  fs.chmodSync(fakeFfmpeg, 0o755);

  const prevBundled = process.env.ARBOK_BUNDLED_BIN_DIR;
  const prevIgnore = process.env.ARBOK_IGNORE_SYSTEM_BINS;
  try {
    process.env.ARBOK_BUNDLED_BIN_DIR = fakeBundledDir;
    process.env.ARBOK_IGNORE_SYSTEM_BINS = "1";

    expect(
      resolveBinary(["/opt/homebrew/bin/whisper-cli", "whisper-cli"])
    ).toBe(fakeWhisper);
    expect(resolveBinary(["/opt/homebrew/bin/ffmpeg", "ffmpeg"])).toBe(
      fakeFfmpeg
    );
    expect(resolveBinary(["/opt/homebrew/bin/yt-dlp", "yt-dlp"])).toBeNull();
  } finally {
    if (prevBundled === undefined) delete process.env.ARBOK_BUNDLED_BIN_DIR;
    else process.env.ARBOK_BUNDLED_BIN_DIR = prevBundled;
    if (prevIgnore === undefined) delete process.env.ARBOK_IGNORE_SYSTEM_BINS;
    else process.env.ARBOK_IGNORE_SYSTEM_BINS = prevIgnore;
  }
});

test("validateAsrReadiness and startAsrJob fail fast with accurate messages before launching background job", () => {
  const fakeBundledDir = path.join(tmpDir, "bundled-asr-bin");
  fs.mkdirSync(fakeBundledDir, { recursive: true });
  const fakeLlama = path.join(fakeBundledDir, "llama-mtmd-cli");
  const fakeWhisper = path.join(fakeBundledDir, "whisper-cli");
  fs.writeFileSync(fakeLlama, "#!/bin/sh\necho ok\n");
  fs.writeFileSync(fakeWhisper, "#!/bin/sh\necho ok\n");
  fs.chmodSync(fakeLlama, 0o755);
  fs.chmodSync(fakeWhisper, 0o755);

  const prevBundled = process.env.ARBOK_BUNDLED_BIN_DIR;
  const prevIgnore = process.env.ARBOK_IGNORE_SYSTEM_BINS;
  try {
    process.env.ARBOK_BUNDLED_BIN_DIR = fakeBundledDir;
    process.env.ARBOK_IGNORE_SYSTEM_BINS = "1";

    // Default local model is Qwen3-ASR 0.6B: with bundled llama-mtmd-cli present
    // but model not downloaded yet, error should clearly guide model download (not whisper-cli missing).
    expect(() =>
      validateAsrReadiness("local", {
        ...DEFAULT_APP_SETTINGS,
        asrEngine: "local",
        localAsrModelId: "qwen3-asr-0.6b",
      })
    ).toThrow(/尚未下载本地语音模型/);

    // Cloud ASR without API key should fail fast synchronously in startAsrJob
    expect(() =>
      startAsrJob("ep-bili-2", {
        engine: "cloud",
      })
    ).toThrow(/API Key/);
    expect(getAsrJob("ep-bili-2")).toBeNull();

    // Once Qwen3 model file exists, local readiness passes cleanly
    fs.mkdirSync(process.env.ARBOK_MODELS_DIR!, { recursive: true });
    fs.writeFileSync(
      path.join(process.env.ARBOK_MODELS_DIR!, "Qwen3-ASR-0.6B-Q8_0.gguf"),
      Buffer.from("gguf-stub")
    );
    expect(() =>
      validateAsrReadiness("local", {
        ...DEFAULT_APP_SETTINGS,
        asrEngine: "local",
        localAsrModelId: "qwen3-asr-0.6b",
      })
    ).not.toThrow();
  } finally {
    if (prevBundled === undefined) delete process.env.ARBOK_BUNDLED_BIN_DIR;
    else process.env.ARBOK_BUNDLED_BIN_DIR = prevBundled;
    if (prevIgnore === undefined) delete process.env.ARBOK_IGNORE_SYSTEM_BINS;
    else process.env.ARBOK_IGNORE_SYSTEM_BINS = prevIgnore;
  }
});

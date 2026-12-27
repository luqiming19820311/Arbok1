// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { ingestUrl } from "./adapters";
import { startAsrJob } from "./asr";
import { closeDbForTests, getAsrJob, getEpisodeById, saveAsrJob } from "./db";
import { listLocalAsrModels } from "./env";

test.each([false, true])("retry keeps the completed Qwen chunk (GPU failure: %s)", async (failGpu) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arbok-resume-"));
  const id = "ep-yt-abc12345678";
  const cache = path.join(dir, id);
  const chunks = path.join(cache, "qwen3_chunks");
  try {
    vi.stubEnv("ARBOK_DB_PATH", ":memory:");
    vi.stubEnv("ARBOK_CACHE_DIR", dir);
    vi.stubEnv("ARBOK_BUNDLED_BIN_DIR", dir);
    vi.stubEnv("ARBOK_MODELS_DIR", dir);
    vi.stubEnv("ARBOK_KEYCHAIN_MODE", "memory");
    vi.stubEnv("ARBOK_IGNORE_SYSTEM_BINS", "1");
    closeDbForTests();
    fs.mkdirSync(chunks, { recursive: true });
    for (const name of ["ffmpeg", "llama-mtmd-cli"]) {
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh
case "$*" in
  *chunk_000*) exit 1 ;;
  *--no-mmproj-offload*"--gpu-layers 0"*) echo '<asr_text>The second chunk was transcribed.' ;;
  *chunk_001*) ${failGpu ? "echo 'backend is in error state from a previous command buffer failure' >&2; exit 1" : "echo '<asr_text>The second chunk was transcribed.'"} ;;
  *) echo '<asr_text>The second chunk was transcribed.' ;;
esac\n`, { mode: 0o700 });
    }
    for (const name of ["Qwen3-ASR-0.6B-Q8_0.gguf", "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf"]) {
      fs.writeFileSync(path.join(dir, name), "fixture");
    }
    fs.writeFileSync(path.join(cache, "source.webm"), Buffer.alloc(2000));
    const files = ["chunk_000.wav", "chunk_001.wav"].map(name => path.join(chunks, name));
    for (const file of files) fs.writeFileSync(file, Buffer.alloc(32044));
    await ingestUrl("https://www.youtube.com/watch?v=abc12345678", {
      fetchImpl: async () => Response.json({ videoDetails: { title: "Demo" } }),
    });
    const provider = listLocalAsrModels().find(m => m.id === "qwen3-asr-0.6b")!.name;
    saveAsrJob({
      episodeId: id, status: "failed", engine: "local", provider, progress: 50,
      completedChunks: 1, totalChunks: 2, updatedAt: Date.now(), message: "retry",
      checkpoint: {
        chunkDurationSec: 25, chunkFiles: files,
        completedSegments: [{ chunkIndex: 0, segments: [{ start: 0, end: 1, orig: "The first chunk was saved." }] }],
      },
    });
    const job = startAsrJob(id, { engine: "local" });
    expect(job.completedChunks).toBe(1);
    expect(job).not.toHaveProperty("checkpoint");
    await vi.waitFor(() => expect(getAsrJob(id)?.status).toBe("completed"));
    expect(getEpisodeById(id)?.transcript.map(segment => segment.orig)).toEqual([
      "The first chunk was saved.", "The second chunk was transcribed.",
    ]);
  } finally {
    closeDbForTests();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

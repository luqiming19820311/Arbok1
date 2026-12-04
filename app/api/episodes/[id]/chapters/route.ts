import type { NextRequest } from "next/server";
import { resolveEpisodeChapters } from "@/lib/arbok/chapters";
import { getEpisodeById } from "@/lib/server/db";
import { MissingApiKeyError, generateEpisodeChapters } from "@/lib/server/llm";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const ep = getEpisodeById(id);
  if (!ep) {
    return Response.json({ error: "未找到单集" }, { status: 404 });
  }
  return Response.json({ chapters: resolveEpisodeChapters(ep) });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  try {
    const chapters = await generateEpisodeChapters(id, {
      signal: request.signal,
    });
    return Response.json({ ok: true, chapters });
  } catch (err) {
    return Response.json(
      {
        ok: false,
        code: err instanceof MissingApiKeyError ? err.code : "CHAPTERS_ERROR",
        error: err instanceof Error ? err.message : "AI 章节划分失败",
      },
      { status: err instanceof MissingApiKeyError ? 400 : 500 }
    );
  }
}

import type { NextRequest } from "next/server";
import { getEpisodeById } from "@/lib/server/db";
import {
  cancelRefineJob,
  getRefineJobState,
  pauseRefineJob,
  resumeRefineJob,
  startRefineJob,
} from "@/lib/server/refine";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const job = getRefineJobState(id);
  const ep = getEpisodeById(id);
  return Response.json({
    job,
    transcript: ep?.transcript ?? [],
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    playheadSec?: number;
  };
  try {
    const job = startRefineJob(id, { playheadSec: body.playheadSec });
    return Response.json({ ok: true, job });
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "启动精修任务失败",
      },
      { status: 400 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    action?: "pause" | "resume";
  };
  const job =
    body.action === "pause" ? pauseRefineJob(id) : resumeRefineJob(id);
  return Response.json({ ok: true, job });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  cancelRefineJob(id);
  return Response.json({ ok: true });
}

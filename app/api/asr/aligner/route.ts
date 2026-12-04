import { connection } from "next/server";
import {
  getForcedAlignerStatus,
  startForcedAlignerBackgroundDownload,
} from "@/lib/server/aligner";

export async function GET() {
  await connection();
  return Response.json({ aligner: getForcedAlignerStatus() });
}

export async function POST() {
  const aligner = startForcedAlignerBackgroundDownload();
  return Response.json({ ok: true, aligner });
}

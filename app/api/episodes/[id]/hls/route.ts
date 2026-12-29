import { connection } from "next/server";
import { proxyEpisodeHls } from "@/lib/server/hls-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await connection();
  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get("u");
  const rangeHeader = request.headers.get("range");
  return proxyEpisodeHls(id, targetUrl, rangeHeader);
}

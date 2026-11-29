import type { CloudTtsProviderId } from "@/components/arbok/types";
import { discoverCloudTtsModels } from "@/lib/server/tts";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      provider?: CloudTtsProviderId;
      baseUrl?: string;
      apiKey?: string;
    };
    const result = await discoverCloudTtsModels({
      provider: body.provider ?? "doubao-tts",
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
    });
    return Response.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "自动识别 TTS 模型失败";
    return Response.json({ error: message }, { status: 400 });
  }
}
